import {createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {embeddingConfigurationHash} from "../../../shared/src/config/embedding.config.js";
import {runEmbeddingBackfill,type BackfillProvider} from "../../../shared/src/embeddings/backfill.runner.js";
import type {SourceDocument} from "../../../shared/src/embeddings/backfill.types.js";
import type {EmbeddingProfile} from "../../../shared/src/embeddings/embedding.types.js";
import type {EmbeddingBackfillRepository} from "../../../shared/src/repositories/embedding-backfill.repository.js";
import {documentBatchMax,documentBatchSizeMax,embeddingBatchKind,type DocumentBatchSettings} from "../repositories/console-jobs.repository.js";
import {projectProductTemplate} from "../services/project-product-document.js";
import type {JobHandler} from "./console-job-worker.js";

type Reservation=Pick<SourceDocument,"id"|"hash"|"template">;
type Progress=DocumentBatchSettings & {
  written:number;skipped?:number;after:string|null;pending:Reservation[]|null;exhausted?:boolean;
};
const article=/^1[0-9]{5}$/;
const hash=/^[a-f0-9]{64}$/;
const integer=(value:unknown,min:number,max:number):value is number=>
  typeof value==="number" && Number.isSafeInteger(value) && value>=min && value<=max;

function readProgress(value:unknown):Progress {
  const state=value as Partial<Progress>|undefined;
  if(!state || !integer(state.total,1,documentBatchMax) || !integer(state.size,1,documentBatchSizeMax) ||
    !integer(state.written,0,state.total) || !integer(state.skipped??0,0,state.total-state.written) ||
    !(state.after===null || typeof state.after==="string" && article.test(state.after)) ||
    !(state.exhausted===undefined || typeof state.exhausted==="boolean"))throw new Error("Invalid embedding batch checkpoint");
  const pending=state.pending;
  if(pending!==null && (!Array.isArray(pending) || !pending.length ||
    pending.length>Math.min(state.size,state.total-state.written-(state.skipped??0)) ||
    !pending.every((item,index)=>item && typeof item.id==="string" && article.test(item.id) &&
      item.id>(pending[index-1]?.id??state.after??"000000") && hash.test(item.hash) && item.template===projectProductTemplate)))
    throw new Error("Invalid embedding batch reservation");
  return state as Progress;
}

export function createConsoleEmbeddingBatchJob(input:{
  repo:EmbeddingBackfillRepository;provider:BackfillProvider;profile:EmbeddingProfile;artifactSha256:string;checkDatabase:()=>Promise<unknown>;
}):JobHandler {
  const {repo,provider,profile,artifactSha256}=input;
  const configurationHash=embeddingConfigurationHash(profile);
  return async({job,signal,save})=>{
    const options=job.options;
    if(job.kind!==embeddingBatchKind || job.scope!=="products" || options?.mode!=="write" || options.products ||
      options.configuration_hash!==configurationHash || options.artifact_sha256!==artifactSha256)
      throw new Error("Embedding batch profile does not match worker");
    const modelId=options.model_id;
    await input.checkDatabase();
    await repo.assertModel(modelId,profile,artifactSha256);
    let state=readProgress(job.checkpoint?.embeddings);
    while(state.written+(state.skipped??0)<state.total && !state.exhausted){
      signal.throwIfAborted();
      const pending=state.pending??await repo.projectBatch(state.after,Math.min(state.size,state.total-state.written-(state.skipped??0)),modelId);
      if(!pending.length){
        state={...state,exhausted:true};
        await save({embeddings:state});
        break;
      }
      if(!state.pending){
        state={...state,pending};
        await save({embeddings:state});
      }
      const products=pending.map(item=>({article_id:Number(item.id),
        fingerprint:createHash("sha256").update(`${item.hash}:${item.template}`).digest("hex")}));
      // The existing runner validates input and token limits before claiming a fingerprint-matched source.
      // Replaying a reservation only processes vectors that are not yet ready.
      const readyCount=async()=>{
        let ready=0;
        for(const item of pending)if(await repo.reservationIsReady("product",item,modelId))ready++;
        return ready;
      };
      try {
        for(let attempt=0;attempt<4;attempt++){
          signal.throwIfAborted();
          const result=await runEmbeddingBackfill({
            repo,provider,profile,artifactSha256,configurationHash,signal,products,write:true,skipCoverage:true,
            options:{kind:"product",modelId,limit:pending.length,maxTokens:options.max_tokens,
              maxSeconds:options.max_seconds,maxAttempts:3,leaseSeconds:120},
          });
          if(["model_mismatch","invalid_configuration","invalid_response"].includes(result.stopped))
            throw new Error("Embedding runtime rejected the batch");
          signal.throwIfAborted();
          if(attempt===3)break;
          const retryAt=await repo.projectBatchRetryAt(pending.map(item=>item.id),modelId);
          if(!retryAt)break;
          await delay(Math.min(125_000,Math.max(0,retryAt.getTime()-Date.now()+100)),undefined,{signal});
        }
        const ready=await readyCount();
        const next={...state,written:state.written+ready,skipped:(state.skipped??0)+pending.length-ready,
          after:pending.at(-1)!.id,pending:null};
        await save({embeddings:next});
        state=next;
      } catch(error){
        if(signal.aborted){
          const ready=await readyCount();
          await save({embeddings:{...state,written:state.written+ready,pending:null}},true);
        }
        throw error;
      }
    }
    if((state.skipped??0)>0)throw new Error("Some embedding sources were not written");
  };
}
