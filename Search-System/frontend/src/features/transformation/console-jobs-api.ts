import {ConsoleAuthError,consoleApiPrefix} from "../auth/console-auth-api.ts";
import {count,oneOf,readMonitoring,record,timestamp} from "../monitoring/console-monitoring-client.ts";

export const jobIdPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const jobCursorPattern=/^[1-9][0-9]{0,18}$/;
export const jobScopes=["products","categories"] as const;
export const jobStates=["queued","running","cancel_requested","cancelled","interrupted","failed","completed"] as const;
export const jobModes=["dry_run","write"] as const;
export const attemptStates=["running","completed","interrupted","failed","cancelled"] as const;
export const eventKinds=["queued","claimed","checkpoint","cancel_requested","cancelled","completed","interrupted","failed","resumed","retried"] as const;
export const jobErrors=["lease_expired","handler_failed","worker_shutdown"] as const;
export const modelIdPattern=/^EM[0-9]{4}$/;
export const shaPattern=/^[a-f0-9]{64}$/;
export const budgets={max_documents:1000,max_tokens:1_000_000,max_seconds:3600} as const;
export const progressKeys=["scanned","eligible","total_tokens","ready","failed","invalid_source","invalid_input","over_context",
  "claim_skipped","lost_lease","unconfirmed"] as const;

export type JobScope=typeof jobScopes[number];
export type JobAction="cancel"|"resume"|"retry";
export type EmbeddingOptions={
  mode:typeof jobModes[number];model_id:string;configuration_hash:string;artifact_sha256:string;
} & Record<keyof typeof budgets,number>;
export type EmbeddingSubmission={kind:"embedding";scope:JobScope;options:EmbeddingOptions};
const selectedEmbeddingKind="product_embedding_selection";
const documentBatchKind="product_document_batch";
const embeddingBatchKind="product_embedding_batch";
export type BatchKind="transform"|"embeddings";
const batchKinds={transform:documentBatchKind,embeddings:embeddingBatchKind};

const matches=(value:unknown,pattern:RegExp):value is string=>typeof value==="string" && pattern.test(value);
const cursor=(value:unknown):value is string|null=>value===null ||
  matches(value,jobCursorPattern) && BigInt(value)<=9_223_372_036_854_775_807n;
export const jobPageCursor=(value:string|null)=>cursor(value)?value:null;
const dateOrNull=(value:unknown):value is string|null=>value===null || timestamp(value);
const within=(value:unknown,max:number):value is number=>count(value) && value>=1 && value<=max;
const documentId=/^(?:[A-Z]{2}[0-9]{4}|1[0-9]{5})$/;

function options(value:unknown):EmbeddingOptions {
  if(!record(value) || !oneOf(value.mode,jobModes) || !matches(value.model_id,modelIdPattern) ||
    !matches(value.configuration_hash,shaPattern) || !matches(value.artifact_sha256,shaPattern) ||
    !within(value.max_documents,budgets.max_documents) || !within(value.max_tokens,budgets.max_tokens) ||
    !within(value.max_seconds,budgets.max_seconds))throw new Error("Invalid embedding options");
  return {mode:value.mode,model_id:value.model_id,configuration_hash:value.configuration_hash,artifact_sha256:value.artifact_sha256,
    max_documents:value.max_documents,max_tokens:value.max_tokens,max_seconds:value.max_seconds};
}

function checkpoint(value:unknown){
  if(!record(value))return null;
  const progress=value.progress;
  return {
    after:matches(value.after,documentId)?value.after:null,
    pending:record(value.pending) && matches(value.pending.id,documentId)?value.pending.id:null,
    step:oneOf(value.step,["started","verified"] as const)?value.step:null,
    stopped:oneOf(value.stopped,["source_exhausted","token_budget","time_budget","document_limit","model_mismatch",
      "invalid_configuration","invalid_response","cancelled"] as const)?value.stopped:null,
    progress:record(progress)?progressKeys.flatMap(key=>{
      const n=progress[key];
      return count(n)?[{key,n}]:[];
    }):[],
  };
}

function job(value:unknown) {
  if(!record(value) || !matches(value.id,jobIdPattern) || !cursor(value.number) || value.number===null ||
    typeof value.kind!=="string" || !oneOf(value.scope,jobScopes) || !oneOf(value.state,jobStates) || !count(value.attempt) ||
    !dateOrNull(value.lease_until) || !timestamp(value.created_at) || !timestamp(value.updated_at))
    throw new Error("Invalid job");
  const selected=record(value.options)?value.options.products:undefined;
  if(value.kind===selectedEmbeddingKind && (!Array.isArray(selected) || selected.length<1 || selected.length>10))
    throw new Error("Invalid reviewed product selection");
  const kind=value.kind===documentBatchKind?"transform":value.kind===embeddingBatchKind?"embeddings":null;
  let batch:{kind:BatchKind;total:number;size:number;written:number;skipped:number;exhausted:boolean}|null=null;
  if(kind){
    const progress=record(value.checkpoint)?value.checkpoint[kind==="transform"?"documents":"embeddings"]:null;
    if(!record(progress) || !within(progress.total,100_000) || !within(progress.size,10) ||
      !count(progress.written) || typeof progress.exhausted!=="boolean")throw new Error("Invalid batch progress");
    const skipped=kind==="transform"?0:progress.skipped;
    if(!count(skipped) || progress.written+skipped>progress.total)throw new Error("Invalid batch result");
    batch={kind,total:progress.total,size:progress.size,written:progress.written,skipped,exhausted:progress.exhausted};
  }
  return {id:value.id,number:value.number,kind:value.kind,scope:value.scope,state:value.state,attempt:value.attempt,
    leaseUntil:value.lease_until,createdAt:value.created_at,updatedAt:value.updated_at,
    options:value.options===null?null:options(value.options),checkpoint:checkpoint(value.checkpoint),
    batch,
    products:Array.isArray(selected)?selected.map((item:unknown)=>{
      if(!record(item) || !count(item.article_id) || !/^1[0-9]{5}$/.test(String(item.article_id)))throw new Error("Invalid reviewed product");
      return item.article_id;
    }):null};
}

function attempt(value:unknown) {
  if(!record(value) || !count(value.attempt) || !oneOf(value.state,attemptStates) ||
    !timestamp(value.started_at) || !dateOrNull(value.ended_at) ||
    !(value.error_code===null || oneOf(value.error_code,jobErrors)))throw new Error("Invalid job attempt");
  return {number:value.attempt,state:value.state,startedAt:value.started_at,endedAt:value.ended_at,error:value.error_code};
}

function event(value:unknown) {
  if(!record(value) || !cursor(value.id) || value.id===null || !count(value.attempt) ||
    !oneOf(value.kind,eventKinds) || !timestamp(value.created_at) ||
    !(value.request_id===null || matches(value.request_id,jobIdPattern)))throw new Error("Invalid job event");
  return {id:value.id,kind:value.kind,attempt:value.attempt,createdAt:value.created_at,requestId:value.request_id};
}

export type ConsoleJob=ReturnType<typeof job>;
export function availableJobAction(state:ConsoleJob["state"]):JobAction|null {
  if(state==="queued" || state==="running")return "cancel";
  if(state==="interrupted")return "resume";
  if(state==="failed")return "retry";
  return null;
}

export function reviewedWrite(job:ConsoleJob):EmbeddingSubmission|null {
  if(job.kind!=="embedding" || job.state!=="completed" || job.options?.mode!=="dry_run" ||
    !job.checkpoint?.progress.some(entry=>entry.key==="eligible" && entry.n>0))return null;
  return {kind:"embedding",scope:job.scope,options:{...job.options,mode:"write"}};
}

export function canWriteReviewedProducts(job:ConsoleJob):boolean {
  return job.kind===selectedEmbeddingKind && job.state==="completed" && job.options?.mode==="dry_run" &&
    !!job.products?.length && !!job.checkpoint?.progress.some(entry=>entry.key==="eligible" && entry.n===job.products?.length);
}

export class JobActionError extends Error {
  readonly reason:"conflict"|"forbidden"|"rejected";
  constructor(reason:JobActionError["reason"]){
    super(reason);
    this.reason=reason;
  }
}

export function createConsoleJobsApi(fetcher:typeof fetch=fetch) {
  async function post(path:string,csrf:string,data:unknown,signal:AbortSignal,key?:string) {
    const headers=new Headers({accept:"application/json","content-type":"application/json","x-csrf-token":csrf});
    if(key)headers.set("idempotency-key",key);
    const response=await fetcher(`${consoleApiPrefix}/jobs${path}`,{
      method:"POST",headers,body:JSON.stringify(data),credentials:"same-origin",cache:"no-store",redirect:"error",
      signal:AbortSignal.any([signal,AbortSignal.timeout(10_000)]),
    });
    if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))throw new Error("Unexpected job response");
    const body:unknown=await response.json();
    const requestId=response.headers.get("x-request-id");
    if(!record(body) || body.version!=="1" || !requestId || requestId!==body.request_id)throw new Error("Uncorrelated job response");
    if(response.status===401 && body.status==="unauthorized")throw new ConsoleAuthError("unauthorized");
    if(response.status===403 && body.status==="forbidden")throw new JobActionError("forbidden");
    if(response.status===409 && body.status==="job_conflict")throw new JobActionError("conflict");
    if(response.status===400 && body.status==="invalid_request")throw new JobActionError("rejected");
    if(![200,201].includes(response.status) || body.status!=="ok")throw new Error("Jobs unavailable");
    return {body,created:response.status===201};
  }
  return {
    async list(signal:AbortSignal,after:string|null,view?:"embedding_writes"|"document_batches") {
      if(!cursor(after))throw new Error("Invalid jobs cursor");
      const query=new URLSearchParams();
      if(after)query.set("after",after);
      if(view)query.set("view",view);
      const body=await readMonitoring(fetcher,`jobs${query.size?`?${query}`:""}`,signal);
      if(!Array.isArray(body.items) || body.items.length>50 || !cursor(body.next_after))throw new Error("Invalid jobs page");
      const items=body.items.map(job);
      if(view==="embedding_writes" && items.some(item=>item.options?.mode!=="write" || !["embedding",selectedEmbeddingKind,embeddingBatchKind].includes(item.kind)))
        throw new Error("Unexpected row in embedding history");
      if(view==="document_batches" && items.some(item=>item.kind!==documentBatchKind))throw new Error("Unexpected row in document jobs");
      return {items,next:body.next_after};
    },
    async batchActivity(signal:AbortSignal) {
      const body=await readMonitoring(fetcher,"jobs/batch-activity",signal);
      if(!Array.isArray(body.items) || body.items.length>2)throw new Error("Invalid batch activity");
      const rounds:Record<BatchKind,ConsoleJob|null>={transform:null,embeddings:null};
      for(const item of body.items.map(job)){
        if(!item.batch || rounds[item.batch.kind])throw new Error("Invalid batch activity row");
        rounds[item.batch.kind]=item;
      }
      return rounds;
    },
    async submitBatch(kind:BatchKind,total:number,size:number,key:string,csrf:string,signal:AbortSignal) {
      if(!within(total,100_000) || !within(size,10) || !matches(key,/^[A-Za-z0-9_-]{1,80}$/))
        throw new Error("Invalid document batch settings");
      const {body}=await post(kind==="transform"?"/document-batch":"/embedding-batch",csrf,{total,size},signal,key);
      const item=job(body.job);
      if(item.kind!==batchKinds[kind] || item.batch?.total!==total || item.batch.size!==size)
        throw new Error("Mismatched batch submission");
      return item;
    },
    async detail(signal:AbortSignal,id:string,before:string|null) {
      if(!jobIdPattern.test(id) || !cursor(before))throw new Error("Invalid job detail selector");
      const body=await readMonitoring(fetcher,`jobs/${id}${before?`?before=${before}`:""}`,signal,true);
      if(!body)return null;
      const item=job(body.job);
      if(item.id!==id || !Array.isArray(body.attempts) || body.attempts.length>50 ||
        !Array.isArray(body.events) || body.events.length>50 || !cursor(body.next_event_before))throw new Error("Invalid job details");
      return {job:item,attempts:body.attempts.map(attempt),events:body.events.map(event),next:body.next_event_before};
    },
    async submit(input:EmbeddingSubmission,key:string,csrf:string,signal:AbortSignal) {
      if(!oneOf(input.scope,jobScopes) || !matches(key,/^[A-Za-z0-9_-]{1,80}$/))throw new Error("Invalid job submission");
      const payload={kind:input.kind,scope:input.scope,options:options(input.options)};
      const {body,created}=await post("",csrf,payload,signal,key);
      const item=job(body.job);
      if(created!==body.created || item.kind!==input.kind || item.scope!==input.scope ||
        JSON.stringify(item.options)!==JSON.stringify(payload.options))throw new Error("Mismatched job submission");
      return item;
    },
    async writeReviewedProducts(preview:ConsoleJob,csrf:string,signal:AbortSignal) {
      if(!canWriteReviewedProducts(preview))throw new Error("Invalid reviewed job");
      const {body}=await post(`/${preview.id}/write-reviewed-products`,csrf,{},signal);
      const item=job(body.job);
      if(item.kind!==selectedEmbeddingKind || item.options?.mode!=="write" ||
        JSON.stringify(item.products)!==JSON.stringify(preview.products))throw new Error("Mismatched reviewed write job");
      return item;
    },
    async control(current:ConsoleJob,action:JobAction,csrf:string,signal:AbortSignal) {
      if(!jobIdPattern.test(current.id) || availableJobAction(current.state)!==action)throw new Error("Invalid job control");
      const {body,created}=await post(`/${current.id}/${action}`,csrf,{attempt:current.attempt},signal);
      const item=job(body.job);
      if(created || item.id!==current.id || (item.attempt!==current.attempt &&
        !(current.batch && action==="cancel" && item.attempt>current.attempt)))throw new Error("Mismatched job control");
      return item;
    },
  };
}
