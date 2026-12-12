import {randomUUID} from "node:crypto";
import type {Pool,PoolClient} from "pg";
import type {ReviewedProduct} from "../../../shared/src/embeddings/backfill.types.js";

export const jobStates=["queued","running","cancel_requested","cancelled","interrupted","failed","completed"] as const;
export type JobState=typeof jobStates[number];
export type JobScope="products"|"categories";
export type Checkpoint=Record<string,unknown>;
export interface EmbeddingJobOptions {
  mode:"dry_run"|"write";model_id:string;configuration_hash:string;artifact_sha256:string;
  max_documents:number;max_tokens:number;max_seconds:number;
  products?:ReviewedProduct[];
}
export const selectedEmbeddingKind="product_embedding_selection";
export const documentBatchKind="product_document_batch";
export const embeddingBatchKind="product_embedding_batch";
export const isProductBatch=(kind:string)=>kind===documentBatchKind || kind===embeddingBatchKind;
export const documentBatchMax=100_000;
export const documentBatchSizeMax=10;
export type DocumentBatchSettings={total:number;size:number};
export type JobListView="embedding_writes"|"document_batches";
type Control="cancel"|"resume"|"retry";
type EndState="completed"|"failed"|"interrupted"|"cancelled";
type ErrorCode="lease_expired"|"handler_failed"|"worker_shutdown";
type Database=Pick<Pool,"connect">;
type JobRow={
  id:string;number:string;kind:string;scope:JobScope;state:JobState;attempt:number;checkpoint:Checkpoint|null;
  lease_until:Date|null;created_at:Date;updated_at:Date;
  options:EmbeddingJobOptions|null;configuration_version:string|null;
};
const columns="id,number,kind,scope,state,attempt,checkpoint,lease_until,created_at,updated_at,options,configuration_version";

export class JobConflict extends Error {}

async function transaction<T>(database:Database,work:(client:PoolClient)=>Promise<T>,readOnly=false) {
  const client=await database.connect();
  let committed=false;
  try {
    await client.query(readOnly?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN");
    const result=await work(client);
    await client.query("COMMIT");
    committed=true;
    return result;
  } finally {
    // Destroy on failure, including client-side timeouts; the server rolls the transaction back.
    client.release(!committed);
  }
}

async function event(client:PoolClient,job:JobRow,kind:string,actor?:{id:string;requestId:string}) {
  if(actor)await client.query("INSERT INTO search_console.job_events(job_id,attempt,kind,actor_id,request_id) VALUES($1,$2,$3,$4,$5)",
    [job.id,job.attempt,kind,actor.id,actor.requestId]);
  else await client.query("INSERT INTO search_console.job_events(job_id,attempt,kind) VALUES($1,$2,$3)",[job.id,job.attempt,kind]);
}

async function submit(client:PoolClient,kind:string,scope:JobScope,key:string,actor:{id:string;requestId:string},
   options:EmbeddingJobOptions|null,batch?:DocumentBatchSettings,
 ) {
   const params=[randomUUID(),actor.id,key,kind,scope,options];
   const field=kind===embeddingBatchKind?"embeddings":"documents";
   if(batch){
     await client.query("SELECT pg_advisory_xact_lock(18000,48)");
     const {rows:[active]}=await client.query<{same_request:boolean}>(`SELECT owner_id=$1 AND idempotency_key=$2 AS same_request
       FROM search_console.jobs WHERE kind=$3 AND state IN ('queued','running','cancel_requested') LIMIT 1`,[actor.id,key,kind]);
     if(active && !active.same_request)throw new JobConflict("Another batch is active");
   }
   const inserted=(await client.query<JobRow>(`INSERT INTO search_console.jobs(id,owner_id,idempotency_key,kind,scope,options,configuration_version${batch?",checkpoint":""})
    VALUES($1,$2,$3,$4,$5,$6,(SELECT active_version FROM search_console.configuration_state WHERE singleton)${batch?",$7":""})
     ON CONFLICT(owner_id,idempotency_key) DO NOTHING RETURNING ${columns}`,
    batch?[...params,{[field]:{...batch,written:0,after:null,pending:null}}]:params)).rows[0];
  if(inserted){await event(client,inserted,"queued",actor);return {job:inserted,created:true};}
  const {rows:[existing]}=await client.query<JobRow>(`SELECT ${columns} FROM search_console.jobs
    WHERE owner_id=$1 AND idempotency_key=$2 AND options IS NOT DISTINCT FROM $3::jsonb`,[actor.id,key,options]);
  const previous=existing?.checkpoint?.[field] as Partial<DocumentBatchSettings>|undefined;
  if(!existing || existing.kind!==kind || existing.scope!==scope ||
    (batch && (previous?.total!==batch.total || previous.size!==batch.size)))throw new JobConflict("Idempotency key already used");
  return {job:existing,created:false};
}

export function createConsoleJobs(database:Database) {
  return {
    submit(kind:string,scope:JobScope,key:string,actor:{id:string;requestId:string},options:EmbeddingJobOptions|null=null) {
      return transaction(database,client=>submit(client,kind,scope,key,actor,options));
    },
    submitDocumentBatch(key:string,actor:{id:string;requestId:string},settings:DocumentBatchSettings) {
      return transaction(database,client=>submit(client,documentBatchKind,"products",key,actor,null,settings));
    },
    submitEmbeddingBatch(key:string,actor:{id:string;requestId:string},settings:DocumentBatchSettings,options:EmbeddingJobOptions) {
      return transaction(database,client=>submit(client,embeddingBatchKind,"products",key,actor,options,settings));
    },
    writeReviewedProducts(id:string,actor:{id:string;requestId:string}) {
      return transaction(database,async client=>{
        const {rows:[preview]}=await client.query<JobRow>(`SELECT ${columns} FROM search_console.jobs
          WHERE id=$1 AND owner_id=$2 AND kind=$3 AND scope='products'`,[id,actor.id,selectedEmbeddingKind]);
        if(!preview)return null;
        const options=preview.options;
        const progress=preview.checkpoint?.progress as {eligible?:number}|undefined;
        if(preview.state!=="completed" || options?.mode!=="dry_run" || !options.products?.length ||
          progress?.eligible!==options.products.length)throw new JobConflict("Selection must pass its dry-run");
        return submit(client,selectedEmbeddingKind,"products",`write-selected-${id}`,actor,{...options,mode:"write"});
      });
    },
    list(after:string|null,limit:number,view?:JobListView|true) {
      return transaction(database,async client=>{
        const {rows}=await client.query<JobRow>(`SELECT ${columns} FROM search_console.jobs
          WHERE ($1::bigint IS NULL OR number<$1)
            AND ($3::text IS NULL OR
              ($3='embedding_writes' AND kind IN ('embedding',$4,$6) AND options->>'mode'='write') OR
              ($3='document_batches' AND kind=$5))
           ORDER BY number DESC LIMIT $2`,[after,limit+1,view===true?"embedding_writes":view??null,selectedEmbeddingKind,documentBatchKind,embeddingBatchKind]);
        const items=rows.slice(0,limit);
        return {items,next_after:rows.length>limit?items.at(-1)!.number:null};
      },true);
    },
    batchActivity() {
      return transaction(database,async client=>{
        const {rows}=await client.query<JobRow>(`SELECT DISTINCT ON (kind) ${columns} FROM search_console.jobs
          WHERE kind IN ($1,$2)
          ORDER BY kind,(state IN ('queued','running','cancel_requested')) DESC,number DESC`,[documentBatchKind,embeddingBatchKind]);
        return rows;
      },true);
    },
    detail(id:string,before:string|null,limit:number) {
      return transaction(database,async client=>{
        const {rows:[job]}=await client.query<JobRow>(`SELECT ${columns} FROM search_console.jobs WHERE id=$1`,[id]);
        if(!job)return null;
        const {rows:attempts}=await client.query(`SELECT attempt,state,started_at,ended_at,error_code
          FROM search_console.job_attempts WHERE job_id=$1 ORDER BY attempt DESC LIMIT 50`,[id]);
        const {rows:events}=await client.query<{id:string}>(`SELECT id,attempt,kind,request_id,created_at
          FROM search_console.job_events WHERE job_id=$1 AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT $3`,
        [id,before,limit+1]);
        return {job,attempts,events:events.slice(0,limit),next_event_before:events.length>limit?events[limit-1]!.id:null};
      },true);
    },
    control(id:string,action:Control,expectedAttempt:number,actor:{id:string;requestId:string}) {
      return transaction(database,async client=>{
         if(action!=="cancel")await client.query("SELECT pg_advisory_xact_lock(18000,48)");
         const {rows:[job]}=await client.query<JobRow>(`SELECT ${columns} FROM search_console.jobs WHERE id=$1 FOR UPDATE`,[id]);
         if(!job)return null;
         if(job.attempt!==expectedAttempt && !(isProductBatch(job.kind) && action==="cancel" && expectedAttempt<job.attempt))
           throw new JobConflict("Job attempt changed");
        if(action==="cancel" && (job.state==="cancel_requested" || job.state==="cancelled"))return job;
        const allowed=action==="cancel"?job.state==="queued" || job.state==="running":
          action==="resume"?job.state==="interrupted":job.state==="failed";
         if(!allowed)throw new JobConflict("Control not allowed for this state");
         if(action!=="cancel" && isProductBatch(job.kind)){
           const active=await client.query(`SELECT 1 FROM search_console.jobs WHERE kind=$1 AND id<>$2
             AND state IN ('queued','running','cancel_requested') LIMIT 1`,[job.kind,id]);
           if(active.rowCount)throw new JobConflict("Another batch is active");
         }
        const next=action==="cancel"?"cancel_requested":"queued";
        const {rows:[updated]}=await client.query<JobRow>(`UPDATE search_console.jobs SET state=$2,updated_at=clock_timestamp() WHERE id=$1
          RETURNING ${columns}`,[id,next]);
        await event(client,updated!,action==="cancel"?"cancel_requested":action==="resume"?"resumed":"retried",actor);
        return updated!;
      });
    },
  };
}

export interface JobClaim extends JobRow {lease_token:string}

async function endAttempt(client:PoolClient,job:JobRow,state:EndState,error:ErrorCode|null) {
  await client.query(`UPDATE search_console.job_attempts SET state=$3,ended_at=clock_timestamp(),error_code=$4
    WHERE job_id=$1 AND attempt=$2 AND state='running'`,[job.id,job.attempt,state,error]);
}

export function createWorkerJobs(database:Database,leaseMs=15_000) {
  if(!Number.isInteger(leaseMs) || leaseMs<50 || leaseMs>60_000)throw new Error("Invalid job lease");
  return {
    claim(kinds:readonly string[]) {
      return transaction(database,async client=>{
        // Serialize claim decisions across worker processes; the partial unique index also fences scope ownership.
        await client.query("SELECT pg_advisory_xact_lock(18000,47)");
        const {rows:expired}=await client.query<JobRow>(`SELECT ${columns} FROM search_console.jobs
          WHERE lease_until<=clock_timestamp() ORDER BY lease_until LIMIT 50 FOR UPDATE SKIP LOCKED`);
        for(const job of expired) {
          await endAttempt(client,job,"interrupted","lease_expired");
          await client.query(`UPDATE search_console.jobs SET state=$2,lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp()
             WHERE id=$1`,[job.id,job.state==="cancel_requested"?"cancel_requested":
               isProductBatch(job.kind) && job.attempt<5?"queued":"interrupted"]);
          await event(client,job,"interrupted");
        }
        // A live attempt acknowledges its own cancellation; unclaimed or expired work can be acknowledged here.
        const {rows:cancelled}=await client.query<JobRow>(`UPDATE search_console.jobs SET state='cancelled',updated_at=clock_timestamp()
          WHERE id IN (SELECT id FROM search_console.jobs WHERE state='cancel_requested' AND lease_token IS NULL
            ORDER BY number LIMIT 50 FOR UPDATE SKIP LOCKED) RETURNING ${columns}`);
        for(const job of cancelled)await event(client,job,"cancelled");
        const {rows:[candidate]}=await client.query<{id:string}>(`SELECT j.id FROM search_console.jobs j
          WHERE j.state='queued' AND j.kind=ANY($1::text[]) AND NOT EXISTS (
            SELECT 1 FROM search_console.jobs running WHERE running.scope=j.scope AND running.lease_token IS NOT NULL
          ) ORDER BY j.updated_at,j.number LIMIT 1 FOR UPDATE SKIP LOCKED`,[kinds]);
        if(!candidate)return null;
        const {rows:[job]}=await client.query<JobClaim>(`UPDATE search_console.jobs SET state='running',attempt=attempt+1,
          lease_token=$2,lease_until=clock_timestamp()+$3*interval '1 millisecond',updated_at=clock_timestamp()
          WHERE id=$1 RETURNING ${columns},lease_token`,[candidate.id,randomUUID(),leaseMs]);
        await client.query("INSERT INTO search_console.job_attempts(job_id,attempt,state) VALUES($1,$2,'running')",[job!.id,job!.attempt]);
        await event(client,job!,"claimed");
        return job!;
      });
    },
    heartbeat(job:JobClaim) {
      return transaction(database,async client=>{
        const {rows:[row]}=await client.query<{state:"running"|"cancel_requested"}>(`UPDATE search_console.jobs
          SET lease_until=clock_timestamp()+$3*interval '1 millisecond'
          WHERE id=$1 AND lease_token=$2 AND lease_until>clock_timestamp() RETURNING state`,[job.id,job.lease_token,leaseMs]);
        return row?.state??null;
      });
    },
    save(job:JobClaim,checkpoint:Checkpoint,afterCancel=false) {
      const json=JSON.stringify(checkpoint);
      // Leave room for JSONB metadata; keep the queue and API bounded independently of the adapter.
      if(Buffer.byteLength(json)>4096 || json[0]!=="{")throw new Error("Invalid checkpoint");
      return transaction(database,async client=>{
        const {rows:[row]}=await client.query<JobRow>(`UPDATE search_console.jobs SET checkpoint=$3::jsonb,updated_at=clock_timestamp()
          WHERE id=$1 AND lease_token=$2 AND lease_until>clock_timestamp() AND state=$4 RETURNING ${columns}`,
        [job.id,job.lease_token,json,afterCancel?"cancel_requested":"running"]);
        if(!row)return false;
        await event(client,row,"checkpoint");
        return true;
      });
    },
    finish(job:JobClaim,final:Exclude<EndState,"cancelled">,error:ErrorCode|null=null) {
      return transaction(database,async client=>{
        const {rows:[row]}=await client.query<JobRow>(`UPDATE search_console.jobs
          SET state=CASE WHEN state='cancel_requested' THEN 'cancelled' WHEN $4 THEN 'queued' ELSE $3 END,
              lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp()
          WHERE id=$1 AND lease_token=$2 AND lease_until>clock_timestamp() RETURNING ${columns}`,
         [job.id,job.lease_token,final,final==="interrupted" && isProductBatch(job.kind) && job.attempt<5]);
        if(!row)return false;
         const ended=row.state==="cancelled"?"cancelled":final;
         await endAttempt(client,row,ended,ended==="cancelled"?null:error);
         await event(client,row,ended);
        return true;
      });
    },
  };
}
export type ConsoleJobs=ReturnType<typeof createConsoleJobs>;
export type WorkerJobs=ReturnType<typeof createWorkerJobs>;
