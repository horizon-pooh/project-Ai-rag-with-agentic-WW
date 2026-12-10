import type {FastifyPluginAsync,FastifyReply,FastifyRequest} from "fastify";
import {objectSchema,nullable} from "../schemas/contract-schema.helpers.js";
import {consoleEnvelope} from "../schemas/console-telemetry.schema.js";
import {JobConflict,jobStates,type ConsoleJobs,type EmbeddingJobOptions,type JobScope} from "../repositories/console-jobs.repository.js";
import {validCsrf} from "../services/console-credentials.js";

type Auth={token:string;session:{admin:{id:string}}};
const uuid={type:"string",pattern:"^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$"};
const text={type:"string"},count={type:"integer",minimum:0},timestamp={type:"string",format:"date-time"};
const cursor={type:"string",pattern:"^[1-9][0-9]{0,18}$"};
const pageLimit={type:"string",pattern:"^(?:[1-9]|[1-4][0-9]|50)$"};
const scope={enum:["products","categories"]};
const keyPattern=/^[A-Za-z0-9_-]{1,80}$/;
const sha={type:"string",pattern:"^[0-9a-f]{64}$"};
const budget=(maximum:number)=>({type:"integer",minimum:1,maximum});
const embeddingOptions=objectSchema({mode:{enum:["dry_run","write"]},model_id:{type:"string",pattern:"^EM[0-9]{4}$"},
  configuration_hash:sha,artifact_sha256:sha,max_documents:budget(1000),max_tokens:budget(1_000_000),max_seconds:budget(3600)});
type Submission={kind:"verification";scope:JobScope}|{kind:"embedding";scope:JobScope;options:EmbeddingJobOptions};
const ok={...consoleEnvelope,status:{const:"ok"}};
const job=objectSchema({
  id:uuid,number:cursor,kind:text,scope,state:{enum:jobStates},attempt:count,
  checkpoint:nullable({type:"object",additionalProperties:true}),
  options:nullable(embeddingOptions),configuration_version:nullable(uuid),
  lease_until:nullable(timestamp),created_at:timestamp,updated_at:timestamp,
});
const detail=objectSchema({...ok,job,attempts:{type:"array",items:objectSchema({
  attempt:count,state:{enum:["running","completed","interrupted","cancelled","failed"]},
  started_at:timestamp,ended_at:nullable(timestamp),error_code:nullable(text),
})},events:{type:"array",items:objectSchema({
  id:cursor,attempt:count,kind:text,request_id:nullable(uuid),created_at:timestamp,
})},next_event_before:nullable(cursor)});
const errors=Object.fromEntries([400,401,403,404,409,413,415,503].map(code=>[code,objectSchema({
  ...consoleEnvelope,status:{enum:["invalid_request","unauthorized","forbidden","not_found","job_conflict","console_unavailable"]},
})]));
const submitResponse=objectSchema({...ok,job,created:{type:"boolean"}});
const validCursor=(value:string|undefined)=>value===undefined || BigInt(value)<=9_223_372_036_854_775_807n;

export const consoleJobsPlugin:FastifyPluginAsync<{
  jobs?:ConsoleJobs;authorize:(request:FastifyRequest)=>Promise<Auth|null>;origin:string;
}>=async(app,{jobs,authorize,origin})=>{
  const actors=new WeakMap<FastifyRequest,{id:string;requestId:string}>();
  const replyStatus=(request:FastifyRequest,reply:FastifyReply,code:number,status:string)=>
    reply.code(code).send({version:"1",request_id:request.id,status});
  app.addHook("onRequest",async(request,reply)=>{
    if(request.method==="POST" && request.headers.origin!==origin)return replyStatus(request,reply,403,"forbidden");
    const auth=await authorize(request);
    if(!auth)return replyStatus(request,reply,401,"unauthorized");
    if(request.method==="POST" && !validCsrf(request.headers["x-csrf-token"],auth.token))
      return replyStatus(request,reply,403,"forbidden");
    actors.set(request,{id:auth.session.admin.id,requestId:request.id});
    if(!jobs)return replyStatus(request,reply,503,"console_unavailable");
  });
  const bodyLimit=4096;
  const empty=objectSchema({});

  app.post<{Body:Submission}>("/",{bodyLimit,schema:{
    querystring:empty,body:{oneOf:[objectSchema({kind:{const:"verification"},scope}),
      objectSchema({kind:{const:"embedding"},scope,options:embeddingOptions})]},response:{200:submitResponse,201:submitResponse,...errors},
  }},async(request,reply)=>{
    const key=request.headers["idempotency-key"];
    if(typeof key!=="string" || !keyPattern.test(key))return replyStatus(request,reply,400,"invalid_request");
    try {
      const {kind,scope}=request.body;
      const result=await jobs!.submit(kind,scope,key,actors.get(request)!,request.body.kind==="embedding"?request.body.options:null);
      return reply.code(result.created?201:200).send({version:"1",request_id:request.id,status:"ok",...result});
    } catch(error){
      if(error instanceof JobConflict)return replyStatus(request,reply,409,"job_conflict");
      throw error;
    }
  });

  app.get<{Querystring:{after?:string;limit?:string}}>("/",{schema:{
    querystring:objectSchema({after:cursor,limit:pageLimit},[]),
    response:{200:objectSchema({...ok,items:{type:"array",items:job},next_after:nullable(cursor)}),...errors},
  }},async(request,reply)=>{
    const {after,limit}=request.query;
    if(!validCursor(after))return replyStatus(request,reply,400,"invalid_request");
    const page=await jobs!.list(after??null,Number(limit??25));
    return reply.send({version:"1",request_id:request.id,status:"ok",...page});
  });

  app.get<{Params:{id:string};Querystring:{before?:string;limit?:string}}>("/:id",{schema:{
    params:objectSchema({id:uuid}),querystring:objectSchema({before:cursor,limit:pageLimit},[]),response:{200:detail,...errors},
  }},async(request,reply)=>{
    const {before,limit}=request.query;
    if(!validCursor(before))return replyStatus(request,reply,400,"invalid_request");
    const result=await jobs!.detail(request.params.id,before??null,Number(limit??25));
    if(!result)return replyStatus(request,reply,404,"not_found");
    return reply.send({version:"1",request_id:request.id,status:"ok",...result});
  });

  for(const action of ["cancel","resume","retry"] as const)
    app.post<{Params:{id:string};Body:{attempt:number}}>(`/:id/${action}`,{bodyLimit,schema:{
      params:objectSchema({id:uuid}),querystring:empty,body:objectSchema({attempt:{...count,maximum:2147483647}}),
      response:{200:objectSchema({...ok,job}),...errors},
    }},async(request,reply)=>{
      try {
        const job=await jobs!.control(request.params.id,action,request.body.attempt,actors.get(request)!);
        if(!job)return replyStatus(request,reply,404,"not_found");
        return reply.send({version:"1",request_id:request.id,status:"ok",job});
      } catch(error){
        if(error instanceof JobConflict)return replyStatus(request,reply,409,"job_conflict");
        throw error;
      }
    });
};
