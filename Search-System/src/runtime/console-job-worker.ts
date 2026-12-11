import {setTimeout as delay} from "node:timers/promises";
import type {Checkpoint,JobClaim,WorkerJobs} from "../repositories/console-jobs.repository.js";

export type JobHandler=(context:{
  job:Pick<JobClaim,"id"|"kind"|"attempt"|"scope"|"checkpoint"|"options"|"configuration_version">;
  signal:AbortSignal;
  save:(checkpoint:Checkpoint)=>Promise<void>;
})=>Promise<void>;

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
  const {id,kind,attempt,scope,checkpoint,options,configuration_version}=claim;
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
    await handler({job:{id,kind,attempt,scope,checkpoint,options,configuration_version},signal,async save(value){
      signal.throwIfAborted();
      if(!await store.save(claim,value)){
        controller.abort();
        signal.throwIfAborted();
      }
    }});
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
