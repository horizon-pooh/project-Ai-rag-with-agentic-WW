import type {FastifyError,FastifyPluginAsync,FastifyReply,FastifyRequest} from "fastify";
import type {ConsoleAuthConfig} from "../config/console-auth.config.js";
import {databaseErrorCode} from "../database/postgres.js";
import type {ConsoleAuthStore,ConsoleSession} from "../repositories/console-auth.repository.js";
import {objectSchema} from "../schemas/contract-schema.helpers.js";
import {ADMIN_SECRET,ADMIN_USERNAME,csrfToken,newSessionToken,sessionHash,validCsrf,verifyAdminPassword} from "../services/console-credentials.js";
import {routeNotFound} from "./not-found.js";
import type {DependencyState} from "../runtime/dependency-readiness.js";

export interface ConsoleAuthOptions {
  config:ConsoleAuthConfig;
  store:ConsoleAuthStore;
}

const emptyQuery=objectSchema({});
const envelope={version:{const:"1"},request_id:{type:"string",maxLength:100}};
const errorSchema=objectSchema({...envelope,status:{enum:[
  "invalid_request","invalid_credentials","unauthorized","forbidden","rate_limited","console_unavailable",
]}});
const errors={400:errorSchema,401:errorSchema,403:errorSchema,413:errorSchema,415:errorSchema,429:errorSchema,503:errorSchema};
const sessionSchema=objectSchema({...envelope,status:{const:"ok"},
  admin:objectSchema({id:{type:"string",maxLength:36},username:{type:"string",pattern:ADMIN_USERNAME.source}}),
  expires_at:{type:"string",maxLength:32},csrf_token:{type:"string",pattern:ADMIN_SECRET.source}});
const okSchema=objectSchema({...envelope,status:{const:"ok"}});
const dependencySchema=objectSchema({
  status:{enum:["disabled","checking","ready","unavailable"]},
  checked_at:{anyOf:[{type:"string",maxLength:32},{type:"null"}]},
  reason:{enum:["identity_invalid","schema_unavailable","check_failed"]},
},["status","checked_at"]);
const readinessSchema=objectSchema({...envelope,status:{enum:["ready","degraded","checking"]},
  dependencies:objectSchema({catalog:dependencySchema,console:dependencySchema,embedding:dependencySchema})});

function errorResponse(request:FastifyRequest,reply:FastifyReply,statusCode:number,status:string) {
  return reply.code(statusCode).send({version:"1",request_id:request.id,status});
}

function getToken(request:FastifyRequest,name:string) {
  const tokens=(request.headers.cookie??"").split(";").map(piece=>piece.trim()).filter(piece=>piece.startsWith(name+"="));
  if(tokens.length!==1)return null;
  const token=tokens[0]!.slice(name.length+1);
  return ADMIN_SECRET.test(token)?token:null;
}

function sessionResponse(request:FastifyRequest,session:ConsoleSession,token:string) {
  return {version:"1",request_id:request.id,status:"ok",admin:{id:session.admin.id,username:session.admin.username},
    expires_at:session.expiresAt,csrf_token:csrfToken(token)};
}

/** Process-local and bounded; use the socket IP, not client-supplied forwarding headers. */
function loginThrottle() {
  const addresses=new Map<string,number>();
  let attempts=0,active=0,until=0;
  return (ip:string)=>{
    const now=performance.now();
    if(now>=until){addresses.clear();attempts=0;until=now+60_000;}
    const count=addresses.get(ip)??0;
    if(count>=8 || attempts>=60)return {retry:Math.max(1,Math.ceil((until-now)/1000))} as const;
    if(active>=2)return {retry:1} as const;
    addresses.set(ip,count+1);attempts++;active++;
    return {release:()=>{active--;}} as const;
  };
}

type ReadinessSnapshot=Record<"catalog"|"console"|"embedding",DependencyState>;
export const consoleAuthPlugin:FastifyPluginAsync<ConsoleAuthOptions & {readiness:()=>ReadinessSnapshot}>=async(app,{config,store,readiness})=>{
  const cookieName=config.secureCookies?"__Host-search_console":"search_console_dev",claimLogin=loginThrottle();
  const cookie=(value:string,maxAge:number)=>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${config.secureCookies?"; Secure":""}`;
  const sameOrigin=async(request:FastifyRequest,reply:FastifyReply)=>{
    if(request.headers.origin!==config.origin)return errorResponse(request,reply,403,"forbidden");
  };
  const authenticated=async(request:FastifyRequest)=>{
    const token=getToken(request,cookieName);
    if(!token)return null;
    const hash=sessionHash(token),session=await store.findSession(hash);
    return session?{token,hash,session}:null;
  };
  app.addHook("onRequest",async(_request,reply)=>{reply.header("cache-control","no-store");});
  app.setNotFoundHandler(routeNotFound);
  app.setErrorHandler((error:FastifyError,request,reply)=>{
    if(error.validation || error.code==="FST_ERR_CTP_INVALID_JSON_BODY" || error.code==="FST_ERR_CTP_EMPTY_JSON_BODY")
      return errorResponse(request,reply,400,"invalid_request");
    if(error.code==="FST_ERR_CTP_BODY_TOO_LARGE")return errorResponse(request,reply,413,"invalid_request");
    if(error.code==="FST_ERR_CTP_INVALID_MEDIA_TYPE")return errorResponse(request,reply,415,"invalid_request");
    app.log.error({request_id:request.id,code:databaseErrorCode(error)},"Console authentication unavailable");
    return errorResponse(request,reply,503,"console_unavailable");
  });

  app.post<{Body:{username:string;password:string}}>("/login",{onRequest:sameOrigin,bodyLimit:4096,schema:{
    querystring:emptyQuery,body:objectSchema({username:{type:"string",pattern:ADMIN_USERNAME.source},
      password:{type:"string",minLength:1,maxLength:128}}),response:{200:sessionSchema,...errors},
  }},async(request,reply)=>{
    const permit=claimLogin(request.ip);
    if("retry" in permit)return errorResponse(request,reply.header("retry-after",permit.retry),429,"rate_limited");
    try {
      const {username,password}=request.body;
      const admin=await store.findAdmin(username);
      const valid=await verifyAdminPassword(password,admin?.passwordHash);
      if(admin && valid){
        const token=newSessionToken(),previous=getToken(request,cookieName);
        const session=await store.beginSession(admin.id,sessionHash(token),previous?sessionHash(previous):null,request.id);
        if(session)return reply.header("set-cookie",cookie(token,8*3600)).send(sessionResponse(request,session,token));
      }
      await store.recordFailure(request.id);
      return errorResponse(request,reply,401,"invalid_credentials");
    } finally {permit.release();}
  });

  app.get("/session",{schema:{querystring:emptyQuery,response:{200:sessionSchema,...errors}}},async(request,reply)=>{
    const auth=await authenticated(request);
    if(!auth)return errorResponse(request,reply,401,"unauthorized");
    return reply.send(sessionResponse(request,auth.session,auth.token));
  });

  app.get("/readiness",{schema:{querystring:emptyQuery,response:{200:readinessSchema,...errors}}},async(request,reply)=>{
    if(!await authenticated(request))return errorResponse(request,reply,401,"unauthorized");
    const dependencies=readiness();
    const states=Object.values(dependencies);
    const status=states.some(state=>state.status==="unavailable")?"degraded":
      states.some(state=>state.status==="checking")?"checking":"ready";
    return reply.send({version:"1",request_id:request.id,status,dependencies});
  });

  app.post("/logout",{onRequest:sameOrigin,schema:{querystring:emptyQuery,response:{200:okSchema,...errors}}},async(request,reply)=>{
    const auth=await authenticated(request);
    if(!auth)return errorResponse(request,reply,401,"unauthorized");
    if(!validCsrf(request.headers["x-csrf-token"],auth.token))return errorResponse(request,reply,403,"forbidden");
    await store.endSession(auth.hash,request.id);
    return reply.header("set-cookie",cookie("",0)).send({version:"1",request_id:request.id,status:"ok"});
  });
};
