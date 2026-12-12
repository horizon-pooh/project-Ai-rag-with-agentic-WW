import {randomUUID} from "node:crypto";
import {documentBatchKind,documentBatchMax,documentBatchSizeMax,type DocumentBatchSettings} from "../repositories/console-jobs.repository.js";
import {DocumentTransformConflict,type DocumentTransformRepository} from "../repositories/console-document-transform.repository.js";
import type {JobHandler} from "./console-job-worker.js";

type Pending={ids:number[];requestId:string;beforeFingerprint:string;outputFingerprint:string};
type Progress=DocumentBatchSettings & {written:number;after:number|null;pending:Pending|null;exhausted?:boolean};
const fingerprint=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const within=(n:unknown,min:number,max:number):n is number=>typeof n==="number" && Number.isInteger(n) && n>=min && n<=max;
const article=(n:unknown):n is number=>within(n,100000,199999);

function progress(value:unknown):Progress {
  const state=value as Partial<Progress>|null;
  if(!state || !within(state.total,1,documentBatchMax) || !within(state.size,1,documentBatchSizeMax) ||
     !within(state.written,0,state.total) || !(state.after===null || article(state.after)) ||
     !(state.exhausted===undefined || typeof state.exhausted==="boolean"))throw new Error("Invalid document batch checkpoint");
  const before=state.after??99999;
  const pending=state.pending;
  if(pending!==null && (!pending || !Array.isArray(pending.ids) || !pending.ids.length ||
      pending.ids.length>Math.min(state.size,state.total-state.written) ||
      !pending.ids.every((id,index)=>article(id) && id>(pending.ids[index-1]??before)) ||
      !uuid.test(pending.requestId) || !fingerprint.test(pending.beforeFingerprint) || !fingerprint.test(pending.outputFingerprint)))
    throw new Error("Invalid pending document batch");
  return state as Progress;
}

export function createConsoleDocumentBatchJob(repo:Pick<DocumentTransformRepository,"candidates"|"preview"|"apply"|"receipt">):JobHandler {
  return async({job,save,signal})=>{
    if(job.kind!==documentBatchKind || job.scope!=="products" || job.options!==null)throw new Error("Invalid document batch job");
    let state=progress(job.checkpoint?.documents);
    let conflicts=0;
    while(state.written<state.total && !state.exhausted){
      signal.throwIfAborted();
      let pending=state.pending;
      if(!pending){
        const {ids}=await repo.candidates(state.after??99999,Math.min(state.size,state.total-state.written));
        if(!ids.length){
          await save({documents:{...state,exhausted:true}});
          return;
        }
        const {beforeFingerprint,outputFingerprint}=await repo.preview(ids);
        pending={ids,requestId:randomUUID(),beforeFingerprint,outputFingerprint};
        state={...state,pending};
        // A retry uses the same catalog receipt even if the prior attempt committed before saving progress.
        await save({documents:state});
      }
      let changed=await repo.receipt(job.id,pending.requestId);
      signal.throwIfAborted();
      if(changed===null){
        try {
          changed=(await repo.apply(pending.ids,pending.beforeFingerprint,pending.outputFingerprint,
            {runId:job.id,requestId:pending.requestId})).changed;
        } catch(error){
          // The repository rolls back on a conflict. Re-read candidates rather than reusing a stale preview.
          if(!(error instanceof DocumentTransformConflict))throw error;
          state={...state,pending:null};
          await save({documents:state});
          if(++conflicts>=3)throw error;
          continue;
        }
      }
      const next={...state,after:pending.ids.at(-1)!,written:state.written+changed,pending:null};
      try {await save({documents:next});}
      catch(error){
        if(signal.aborted)await save({documents:next},true);
        throw error;
      }
      state=next;
      conflicts=0;
    }
  };
}
