import type {FastifyError,FastifyPluginAsync,FastifyReply,FastifyRequest} from "fastify";
import type {ConsoleAuthConfig} from "../config/console-auth.config.js";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";
import type {ConsoleAuthStore,ConsoleSession} from "../repositories/console-auth.repository.js";
import {objectSchema} from "../../../shared/src/schemas/contract-schema.helpers.js";
import {ADMIN_SECRET,ADMIN_USERNAME,csrfToken,newSessionToken,sessionHash,validCsrf,verifyAdminPassword} from "../services/console-credentials.js";
import {routeNotFound} from "../../../shared/src/http/not-found.js";
import type {DependencyState} from "../../../shared/src/runtime/dependency-readiness.js";
import {MAX_LOG_PAGE,MAX_METRIC_MINUTES,type ConsoleTelemetryReader,type LogQuery} from "../repositories/console-telemetry.repository.js";
import {STREAM_CURSOR_PATTERN,STREAM_REPLAY_LIMIT,type TelemetryStream} from "../../../shared/src/runtime/telemetry-stream.js";
import {createConsoleStreamTransport} from "./console-telemetry-stream.js";
import {PLAYGROUND_REFERENCE_PATH,PLAYGROUND_SEARCH_PATH,playgroundAccessError,playgroundOpenApiDocument} from "../../../shared/src/deployment/playground-openapi.js";
import {searchHttpError,searchPostHandler,searchPostSchema} from "../../../search-api/src/http/search-post.js";
import {registerSearchTelemetry} from "../../../search-api/src/http/search-telemetry.hooks.js";
import type {SearchTelemetry} from "../../../shared/src/runtime/search-telemetry.js";
import type {ToolApiService} from "../../../shared/src/services/tool-api.service.js";
import {searchTraceResponseSchema} from "../../../shared/src/schemas/search-trace.schema.js";
import {consoleCatalogPlugin} from "./console-catalog.routes.js";
import type {ConsoleCatalogReader} from "../repositories/console-catalog.repository.js";
import {consoleJobsPlugin} from "./console-jobs.routes.js";
import type {ConsoleJobs} from "../repositories/console-jobs.repository.js";
import type {PriceSyncRepository} from "../repositories/console-price-sync.repository.js";
import {consolePriceSyncPlugin} from "./console-price-sync.routes.js";
import {consoleDocumentTransformPlugin} from "./console-document-transform.routes.js";
import type {DocumentTransformRepository} from "../repositories/console-document-transform.repository.js";
import {consoleAliasesPlugin} from "./console-aliases.routes.js";
import type {ConsoleAliasRepository} from "../repositories/console-aliases.repository.js";
import {consoleConfigurationPlugin,type ConsoleConfigurationOptions} from "./console-configuration.routes.js";
import {consoleEnvelope as envelope,logDetailSchema,logParamsSchema,logQuerySchema,logsSchema,
  metricQuerySchema,metricsSchema} from "../schemas/console-telemetry.schema.js";

export interface ConsoleAuthOptions {
  config:ConsoleAuthConfig;
  store:ConsoleAuthStore;
}

const emptyQuery=objectSchema({});
const errorSchema=objectSchema({...envelope,status:{enum:[
  "invalid_request","invalid_credentials","unauthorized","forbidden","rate_limited","console_unavailable","not_found",
]}});
const errors={400:errorSchema,401:errorSchema,403:errorSchema,413:errorSchema,415:errorSchema,429:errorSchema,503:errorSchema};
const sessionSchema=objectSchema({...envelope,status:{const:"ok"},
  admin:objectSchema({id:{type:"string",maxLength:36},username:{type:"string",pattern:ADMIN_USERNAME.source}}),
  expires_at:{type:"string",maxLength:32},csrf_token:{type:"string",pattern:ADMIN_SECRET.source}});
const okSchema=objectSchema({...envelope,status:{const:"ok"}});
const dependencySchema=objectSchema({
  status:{enum:["disabled","checking","ready","unavailable"]},
  checked_at:{anyOf:[{type:"string",maxLength:32},{type:"null"}]},
  reason:{enum:["identity_invalid","schema_unavailable","check_failed","heartbeat_missing"]},
},["status","checked_at"]);
const readinessFields={status:{enum:["ready","degraded","checking"]},
  dependencies:objectSchema({catalog:dependencySchema,console:dependencySchema,embedding:dependencySchema,
    worker:dependencySchema,search:dependencySchema},["catalog","console","embedding"])};
const readinessSchema=objectSchema({...envelope,...readinessFields});
const statusSchema=objectSchema({...envelope,status:{const:"ok"},readiness:objectSchema(readinessFields),stream:objectSchema({
  status:{enum:["disabled","available","busy"]},scope:{const:"process"},replay_limit:{const:STREAM_REPLAY_LIMIT},
})});

function errorResponse(request:FastifyRequest,reply:FastifyReply,statusCode:number,status:string) {
  return reply.code(statusCode).send({version:"1",request_id:request.id,status});
}

function validUtc(instant:string) {
  const time=new Date(instant);
  return !instant.startsWith("0000") && Number.isFinite(time.getTime()) && time.toISOString()===instant;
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

type ReadinessSnapshot=Record<"catalog"|"console"|"embedding",DependencyState> &
  Partial<Record<"worker"|"search",DependencyState>>;
type ConsoleOptions=ConsoleAuthOptions & {
  readiness:()=>ReadinessSnapshot;
  telemetryReader?:ConsoleTelemetryReader;
  telemetryStream?:TelemetryStream;
  jobs?:ConsoleJobs;
  priceSync?:PriceSyncRepository;
  documentTransform?:DocumentTransformRepository;
  documentBatches?:boolean;
  aliases?:ConsoleAliasRepository;
  configuration?:ConsoleConfigurationOptions;
  catalogInspection:{reader?:ConsoleCatalogReader;deadlineMs:number;selectedEmbeddingEnabled?:boolean};
  playground:{service:ToolApiService|null;deadlineMs:number;telemetry?:SearchTelemetry};
};
export const consoleAuthPlugin:FastifyPluginAsync<ConsoleOptions>=async(app,{
   config,store,readiness,telemetryReader,telemetryStream,playground,catalogInspection,jobs,priceSync,documentTransform,documentBatches,aliases,configuration,
})=>{
  const cookieName=config.secureCookies?"__Host-search_console":"search_console_dev",claimLogin=loginThrottle();
  const transport=telemetryStream && createConsoleStreamTransport(app,telemetryStream);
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
    app.log.error({request_id:request.id,code:databaseErrorCode(error)},"Console request failed");
    return errorResponse(request,reply,503,"console_unavailable");
  });
  const productSelection=jobs && catalogInspection.selectedEmbeddingEnabled && catalogInspection.reader ?
    {reader:catalogInspection.reader,deadlineMs:catalogInspection.deadlineMs,projectOnly:documentTransform?.template==="project"}:undefined;
  app.register(consoleCatalogPlugin,{prefix:"/catalog",reader:catalogInspection.reader,deadlineMs:catalogInspection.deadlineMs,authorize:authenticated,
    actions:{documents:!!documentTransform,embeddings:!!productSelection},
    projectDocuments:documentTransform?.template==="project"});
  const documentBatchEnabled=Boolean(documentBatches && jobs && documentTransform?.template==="project");
  app.register(consoleJobsPlugin,{prefix:"/jobs",jobs,origin:config.origin,authorize:authenticated,productSelection,documentBatchEnabled});
  app.register(consolePriceSyncPlugin,{prefix:"/sync/prices",priceSync,origin:config.origin,authorize:authenticated});
  app.register(consoleDocumentTransformPlugin,{prefix:"/transform/documents",documentTransform,origin:config.origin,authorize:authenticated,
    documentBatchEnabled});
  app.register(consoleAliasesPlugin,{prefix:"/aliases",aliases,origin:config.origin,authorize:authenticated});
  app.register(consoleConfigurationPlugin,{prefix:"/configuration",configuration,origin:config.origin,authorize:authenticated});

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

  const reference=playgroundOpenApiDocument(cookieName);
  app.get(PLAYGROUND_REFERENCE_PATH,{schema:{querystring:emptyQuery,response:errors}},async(request,reply)=>{
    if(!await authenticated(request))return errorResponse(request,reply,401,"unauthorized");
    return reply.send(reference);
  });

  app.register(async child=>{
    child.setErrorHandler(searchHttpError);
    child.addHook("onRequest",async(request,reply)=>{
      if(request.headers.origin!==config.origin)return errorResponse(request,reply,403,"forbidden");
      let auth:Awaited<ReturnType<typeof authenticated>>;
      try {auth=await authenticated(request);}
      catch(error){
        request.log.error({code:databaseErrorCode(error)},"Playground session check failed");
        return reply.code(503).send({version:"1",request_id:request.id,status:"search_unavailable",
          issues:[{path:"/",code:"console_unavailable",message:"Console session could not be checked"}]});
      }
      if(!auth)return errorResponse(request,reply,401,"unauthorized");
      if(!validCsrf(request.headers["x-csrf-token"],auth.token))return errorResponse(request,reply,403,"forbidden");
    });
    const capture=playground.telemetry?registerSearchTelemetry(child,playground.telemetry,"playground"):undefined;
    child.post(PLAYGROUND_SEARCH_PATH,{
      onRequest:async(request)=>{
        if(!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"]??""))
          throw Object.assign(new Error("Playground accepts JSON only"),{code:"FST_ERR_CTP_INVALID_MEDIA_TYPE"});
      },
      config:{telemetryRoute:"search"},
      schema:{...searchPostSchema,response:{...searchPostSchema.response,401:playgroundAccessError,403:playgroundAccessError}},
    },searchPostHandler(playground.service,playground.deadlineMs,capture));
  });

  function readinessSnapshot() {
    const dependencies=readiness();
    const states=Object.values(dependencies);
    const status=states.some(state=>state.status==="unavailable")?"degraded":
      states.some(state=>state.status==="checking")?"checking":"ready";
    return {status,dependencies};
  }

  app.get("/readiness",{schema:{querystring:emptyQuery,response:{200:readinessSchema,...errors}}},async(request,reply)=>{
    if(!await authenticated(request))return errorResponse(request,reply,401,"unauthorized");
    return reply.send({version:"1",request_id:request.id,...readinessSnapshot()});
  });

  app.get("/status",{schema:{querystring:emptyQuery,response:{200:statusSchema,...errors}}},async(request,reply)=>{
    if(!await authenticated(request))return errorResponse(request,reply,401,"unauthorized");
    return reply.send({version:"1",request_id:request.id,status:"ok",readiness:readinessSnapshot(),
      stream:{status:!transport?"disabled":transport.accepting()?"available":"busy",scope:"process",replay_limit:STREAM_REPLAY_LIMIT}});
  });

  app.get<{Querystring:{minutes?:string}}>("/metrics",{schema:{querystring:metricQuerySchema,response:{200:metricsSchema,...errors}}},
    async(request,reply)=>{
      if(!await authenticated(request))return errorResponse(request,reply,401,"unauthorized");
      const minutes=Number(request.query.minutes??60);
      if(minutes>MAX_METRIC_MINUTES)return errorResponse(request,reply,400,"invalid_request");
      if(!telemetryReader)return errorResponse(request,reply,503,"console_unavailable");
      const metrics=await telemetryReader.metrics(minutes);
      return reply.send({version:"1",request_id:request.id,status:"ok",...metrics});
    });

  app.get<{Querystring:Omit<LogQuery,"limit"|"http_status"> & {limit?:string;http_status?:string}}>
    ("/logs",{schema:{querystring:logQuerySchema,response:{200:logsSchema,...errors}}},
    async(request,reply)=>{
      if(!await authenticated(request))return errorResponse(request,reply,401,"unauthorized");
      const {cursor,from,to,limit:rawLimit,http_status,...filters}=request.query;
      const limit=Number(rawLimit??50);
      if(limit>MAX_LOG_PAGE)return errorResponse(request,reply,400,"invalid_request");
      if((from && !validUtc(from)) || (to && !validUtc(to)) || (from && to && from>=to))
        return errorResponse(request,reply,400,"invalid_request");
      // Validate the calendar portion without rounding away the cursor's microseconds.
      if(cursor && !validUtc(cursor.slice(0,23)+"Z"))return errorResponse(request,reply,400,"invalid_request");
      if(!telemetryReader)return errorResponse(request,reply,503,"console_unavailable");
      const page=await telemetryReader.logs({...filters,from,to,cursor,limit,
        http_status:http_status===undefined?undefined:Number(http_status)});
      return reply.send({version:"1",request_id:request.id,status:"ok",...page});
    });

  app.get<{Params:{request_id:string}}>("/logs/:request_id",{schema:{
    params:logParamsSchema,querystring:emptyQuery,response:{200:logDetailSchema,404:errorSchema,...errors},
  }},async(request,reply)=>{
    if(!await authenticated(request))return errorResponse(request,reply,401,"unauthorized");
    if(!telemetryReader)return errorResponse(request,reply,503,"console_unavailable");
    const {items:[item]}=await telemetryReader.logs({request_id:request.params.request_id,limit:1});
    if(!item)return errorResponse(request,reply,404,"not_found");
    return reply.send({version:"1",request_id:request.id,status:"ok",item});
  });

  app.get<{Params:{request_id:string}}>("/logs/:request_id/trace",{schema:{
    params:logParamsSchema,querystring:emptyQuery,response:{200:searchTraceResponseSchema,404:errorSchema,...errors},
  }},async(request,reply)=>{
    if(!await authenticated(request))return errorResponse(request,reply,401,"unauthorized");
    if(!telemetryReader)return errorResponse(request,reply,503,"console_unavailable");
    const search_request_id=request.params.request_id;
    const row=await telemetryReader.trace(search_request_id);
    if(!row)return errorResponse(request,reply,404,"not_found");
    const capture=row.trace?"captured":row.route==="search"?"not_captured":"not_applicable";
    return reply.send({version:"1",request_id:request.id,status:"ok",search_request_id,capture,trace:row.trace});
  });

  app.get<{Querystring:{after?:string}}>("/events",{schema:{
    querystring:objectSchema({after:{type:"string",pattern:STREAM_CURSOR_PATTERN.source}},[]),response:errors,
  }},async(request,reply)=>{
    if(request.headers.origin!==undefined && request.headers.origin!==config.origin)
      return errorResponse(request,reply,403,"forbidden");
    const auth=await authenticated(request);
    if(!auth)return errorResponse(request,reply,401,"unauthorized");
    const resume=request.headers["last-event-id"]??request.query.after;
    if(resume!==undefined && (typeof resume!=="string" || !STREAM_CURSOR_PATTERN.test(resume)))
      return errorResponse(request,reply,400,"invalid_request");
    if(!transport)return errorResponse(request,reply,503,"console_unavailable");
    if(!transport.accepting())return errorResponse(request,reply.header("retry-after",2),429,"rate_limited");
    await transport.send(reply,auth.session,()=>store.findSession(auth.hash),resume);
    return reply;
  });

  app.post("/logout",{onRequest:sameOrigin,schema:{querystring:emptyQuery,response:{200:okSchema,...errors}}},async(request,reply)=>{
    const auth=await authenticated(request);
    if(!auth)return errorResponse(request,reply,401,"unauthorized");
    if(!validCsrf(request.headers["x-csrf-token"],auth.token))return errorResponse(request,reply,403,"forbidden");
    await store.endSession(auth.hash,request.id);
    return reply.header("set-cookie",cookie("",0)).send({version:"1",request_id:request.id,status:"ok"});
  });
};
