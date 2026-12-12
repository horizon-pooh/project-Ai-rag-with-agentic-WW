import type {FastifyPluginAsync,FastifyReply,FastifyRequest} from "fastify";
import {articleId,objectSchema,nullable} from "../../../shared/src/schemas/contract-schema.helpers.js";
import {consoleEnvelope} from "../schemas/console-telemetry.schema.js";
import {documentBatchKind,documentBatchMax,documentBatchSizeMax,embeddingBatchKind,JobConflict,jobStates,selectedEmbeddingKind,type Checkpoint,
  type ConsoleJobs,type DocumentBatchSettings,type EmbeddingJobOptions,type JobListView,type JobScope} from "../repositories/console-jobs.repository.js";
import type {ConsoleCatalogReader} from "../repositories/console-catalog.repository.js";
import {reviewedProductLimit} from "../../../shared/src/embeddings/backfill.types.js";
import {executeSearchRequest} from "../../../search-api/src/http/search-execution.js";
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
const embeddingFields={mode:{enum:["dry_run","write"]},model_id:{type:"string",pattern:"^EM[0-9]{4}$"},
  configuration_hash:sha,artifact_sha256:sha,max_documents:budget(1000),max_tokens:budget(1_000_000),max_seconds:budget(3600)};
const embeddingOptions=objectSchema(embeddingFields);
const productOptions=objectSchema({...embeddingFields,products:{type:"array",items:objectSchema({article_id:articleId})}},
  Object.keys(embeddingFields));
type Submission={kind:"verification";scope:JobScope}|{kind:"embedding";scope:JobScope;options:EmbeddingJobOptions};
const ok={...consoleEnvelope,status:{const:"ok"}};
const job=objectSchema({
  id:uuid,number:cursor,kind:text,scope,state:{enum:jobStates},attempt:count,
  checkpoint:nullable({type:"object",additionalProperties:true}),
  options:nullable(productOptions),configuration_version:nullable(uuid),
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
function presentJob<T extends {kind:string;options:EmbeddingJobOptions|null;checkpoint:Checkpoint|null}>(row:T){
  if(row.kind===documentBatchKind || row.kind===embeddingBatchKind){
    const field=row.kind===documentBatchKind?"documents":"embeddings";
    const state=row.checkpoint?.[field] as (DocumentBatchSettings & {written:number;skipped?:number;exhausted?:boolean})|undefined;
    if(!state)return {...row,checkpoint:null};
    const {total,size,written,exhausted,skipped}=state;
    return {...row,checkpoint:{[field]:{total,size,written,exhausted:!!exhausted,...(field==="embeddings"?{skipped:skipped??0}:{})}}};
  }
  const options=row.options;
  return options?.products?{...row,options:{...options,products:options.products.map(({article_id})=>({article_id}))}}:row;
}

export const consoleJobsPlugin:FastifyPluginAsync<{
  jobs?:ConsoleJobs;authorize:(request:FastifyRequest)=>Promise<Auth|null>;origin:string;
  productSelection?:{reader:ConsoleCatalogReader;deadlineMs:number;projectOnly?:boolean};
  documentBatchEnabled?:boolean;
}>=async(app,{jobs,authorize,origin,productSelection,documentBatchEnabled})=>{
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
      if(kind==="embedding" && productSelection?.projectOnly)return replyStatus(request,reply,403,"forbidden");
      const result=await jobs!.submit(kind,scope,key,actors.get(request)!,request.body.kind==="embedding"?request.body.options:null);
      return reply.code(result.created?201:200).send({version:"1",request_id:request.id,status:"ok",...result,job:presentJob(result.job)});
    } catch(error){
      if(error instanceof JobConflict)return replyStatus(request,reply,409,"job_conflict");
      throw error;
    }
  });

  for(const kind of ["document","embedding"] as const)app.post<{Body:DocumentBatchSettings}>(`/${kind}-batch`,{bodyLimit,
    schema:{querystring:empty,body:objectSchema({total:budget(documentBatchMax),size:budget(documentBatchSizeMax)}),
      response:{200:submitResponse,201:submitResponse,...errors}},
  },async(request,reply)=>{
    if(kind==="document"?!documentBatchEnabled:!productSelection?.projectOnly)
      return replyStatus(request,reply,503,"console_unavailable");
    const key=request.headers["idempotency-key"];
    if(typeof key!=="string" || !keyPattern.test(key))return replyStatus(request,reply,400,"invalid_request");
    try {
      const actor=actors.get(request)!;
      const options=kind==="embedding"?await productSelection!.reader.embeddingBatchOptions():null;
      if(kind==="embedding" && !options)return replyStatus(request,reply,503,"console_unavailable");
      const result=options?await jobs!.submitEmbeddingBatch(key,actor,request.body,options):
        await jobs!.submitDocumentBatch(key,actor,request.body);
      return reply.code(result.created?201:200).send({version:"1",request_id:request.id,status:"ok",...result,job:presentJob(result.job)});
    } catch(error){
      if(error instanceof JobConflict)return replyStatus(request,reply,409,"job_conflict");
      throw error;
    }
  });

  app.post<{Body:{article_ids:number[]}}>("/product-preview",{bodyLimit,schema:{
    querystring:empty,body:objectSchema({article_ids:{type:"array",minItems:1,maxItems:reviewedProductLimit,uniqueItems:true,items:articleId}}),
    response:{200:submitResponse,201:submitResponse,...errors},
  }},async(request,reply)=>{
    if(!productSelection)return replyStatus(request,reply,503,"console_unavailable");
    const key=request.headers["idempotency-key"];
    if(typeof key!=="string" || !keyPattern.test(key))return replyStatus(request,reply,400,"invalid_request");
    try {
      const options=await executeSearchRequest(reply,productSelection.deadlineMs,execution=>
        productSelection.reader.reviewProductEmbeddings(request.body.article_ids,execution,productSelection.projectOnly));
      if(options===undefined)return;
      if(!options)return replyStatus(request,reply,409,"job_conflict");
      const result=await jobs!.submit(selectedEmbeddingKind,"products",key,actors.get(request)!,options);
      return reply.code(result.created?201:200).send({version:"1",request_id:request.id,status:"ok",...result,job:presentJob(result.job)});
    } catch(error){
      if(error instanceof JobConflict)return replyStatus(request,reply,409,"job_conflict");
      throw error;
    }
  });

  app.post<{Params:{id:string}}>("/:id/write-reviewed-products",{bodyLimit,schema:{
    params:objectSchema({id:uuid}),querystring:empty,body:empty,response:{200:submitResponse,201:submitResponse,...errors},
  }},async(request,reply)=>{
    if(!productSelection)return replyStatus(request,reply,503,"console_unavailable");
    try {
      const result=await jobs!.writeReviewedProducts(request.params.id,actors.get(request)!);
      if(!result)return replyStatus(request,reply,404,"not_found");
      return reply.code(result.created?201:200).send({version:"1",request_id:request.id,status:"ok",...result,job:presentJob(result.job)});
    } catch(error){
      if(error instanceof JobConflict)return replyStatus(request,reply,409,"job_conflict");
      throw error;
    }
  });

  app.get<{Querystring:{after?:string;limit?:string;view?:JobListView}}>("/",{schema:{
    querystring:objectSchema({after:cursor,limit:pageLimit,view:{enum:["embedding_writes","document_batches"]}},[]),
    response:{200:objectSchema({...ok,items:{type:"array",items:job},next_after:nullable(cursor)}),...errors},
  }},async(request,reply)=>{
    const {after,limit,view}=request.query;
    if(!validCursor(after))return replyStatus(request,reply,400,"invalid_request");
    const page=await jobs!.list(after??null,Number(limit??25),view);
    return reply.send({version:"1",request_id:request.id,status:"ok",...page,items:page.items.map(presentJob)});
  });

  app.get("/batch-activity",{schema:{
    querystring:empty,response:{200:objectSchema({...ok,items:{type:"array",items:job}}),...errors},
  }},async(request,reply)=>{
    const items=await jobs!.batchActivity();
    return reply.send({version:"1",request_id:request.id,status:"ok",items:items.map(presentJob)});
  });

  app.get<{Params:{id:string};Querystring:{before?:string;limit?:string}}>("/:id",{schema:{
    params:objectSchema({id:uuid}),querystring:objectSchema({before:cursor,limit:pageLimit},[]),response:{200:detail,...errors},
  }},async(request,reply)=>{
    const {before,limit}=request.query;
    if(!validCursor(before))return replyStatus(request,reply,400,"invalid_request");
    const result=await jobs!.detail(request.params.id,before??null,Number(limit??25));
    if(!result)return replyStatus(request,reply,404,"not_found");
    return reply.send({version:"1",request_id:request.id,status:"ok",...result,job:presentJob(result.job)});
  });

  for(const action of ["cancel","resume","retry"] as const)
    app.post<{Params:{id:string};Body:{attempt:number}}>(`/:id/${action}`,{bodyLimit,schema:{
      params:objectSchema({id:uuid}),querystring:empty,body:objectSchema({attempt:{...count,maximum:2147483647}}),
      response:{200:objectSchema({...ok,job}),...errors},
    }},async(request,reply)=>{
      try {
        const job=await jobs!.control(request.params.id,action,request.body.attempt,actors.get(request)!);
        if(!job)return replyStatus(request,reply,404,"not_found");
        return reply.send({version:"1",request_id:request.id,status:"ok",job:presentJob(job)});
      } catch(error){
        if(error instanceof JobConflict)return replyStatus(request,reply,409,"job_conflict");
        throw error;
      }
    });
};
