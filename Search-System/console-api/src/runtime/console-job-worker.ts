import {setTimeout as delay} from "node:timers/promises";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";
import {retryDelay} from "../../../shared/src/embeddings/backfill.runner.js";
import {isProductBatch,type Checkpoint,type JobClaim,type WorkerJobs} from "../repositories/console-jobs.repository.js";

export type JobHandler=(context:{
  job:Pick<JobClaim,"id"|"kind"|"attempt"|"scope"|"checkpoint"|"options"|"configuration_version">;
  signal:AbortSignal;
  save:(checkpoint:Checkpoint,afterCancel?:boolean)=>Promise<void>;
})=>Promise<void>;

const transientDatabase=new Set(["40001","40P01","53300","55P03","57014","57P01","57P03","08001","08006","ECONNRESET","ECONNREFUSED","ETIMEDOUT"]);

export async function runConsoleWorker(store:WorkerJobs,handlers:ReadonlyMap<string,JobHandler>,shutdown:AbortSignal,
  onError:(error:unknown)=>void,options:{pollMs?:number;heartbeatMs?:number;beforeClaim?:()=>Promise<void>}={}) {
  const kinds=[...handlers.keys()];
  while(!shutdown.aborted) {
    try {
      await options.beforeClaim?.();
      if(shutdown.aborted)break;
      const job=await store.claim(kinds);
      if(job){
        await runAttempt(store,job,handlers.get(job.kind)!,shutdown,options.heartbeatMs??3_000,onError);
        continue;
      }
    } catch(error) {onError(error);}
    await delay(options.pollMs??1_000,undefined,{signal:shutdown}).catch(error=>{
      if(!shutdown.aborted)throw error;
    });
  }
}

async function runAttempt(store:WorkerJobs,claim:JobClaim,handler:JobHandler,shutdown:AbortSignal,heartbeatMs:number,
  onError:(error:unknown)=>void) {
  const controller=new AbortController();
  const signal=AbortSignal.any([shutdown,controller.signal]);
  const {id,kind,attempt,scope,options,configuration_version}=claim;
  let checkpoint=claim.checkpoint;
  let heartbeat:Promise<void>|undefined,lost=false,failed=false,stopped=false;
  function renew(){
    if(stopped || heartbeat)return;
    heartbeat=store.heartbeat(claim).then(state=>{
      lost=state===null;
      if(state!=="running")controller.abort();
    }).catch(error=>{
      lost=true;
      controller.abort();
      onError(error);
    }).finally(()=>{heartbeat=undefined;});
  }
  const timer=setInterval(renew,heartbeatMs);
  try {
    signal.throwIfAborted();
    for(let retry=0;;retry++){
      try {
        await handler({job:{id,kind,attempt,scope,checkpoint,options,configuration_version},signal,async save(value,afterCancel=false){
          if(afterCancel){
            if(!shutdown.aborted && !lost && isProductBatch(kind))await store.save(claim,value,true);
            return;
          }
          signal.throwIfAborted();
          if(!await store.save(claim,value)){
            controller.abort();
            signal.throwIfAborted();
          }
          checkpoint=value;
        }});
        break;
      } catch(error) {
        if(!isProductBatch(kind) || retry>=3)throw error;
        const wait=transientDatabase.has(databaseErrorCode(error))?2**retry:retryDelay(error,retry+1,4);
        if(wait===null)throw error;
        signal.throwIfAborted();
        onError(error);
        await delay(wait*1000,undefined,{signal});
      }
    }
  } catch(error) {
    if(!signal.aborted){failed=true;onError(error);}
  } finally {
    stopped=true;
    clearInterval(timer);
    await heartbeat;
  }
  if(lost)return;
  if(shutdown.aborted)await store.finish(claim,"interrupted","worker_shutdown");
  else if(failed)await store.finish(claim,"failed","handler_failed");
  else await store.finish(claim,"completed");
}

/** Read-only verification job: exercises durable progress without catalog or model access. */
export const verifyJob:JobHandler=async({job,save,signal})=>{
  if(job.checkpoint?.step!=="started" && job.checkpoint?.step!=="verified")await save({step:"started"});
  signal.throwIfAborted();
  if(job.checkpoint?.step!=="verified")await save({step:"verified"});
};
