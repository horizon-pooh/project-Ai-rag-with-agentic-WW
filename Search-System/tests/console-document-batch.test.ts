import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {createConsoleDocumentBatchJob} from "../console-api/src/runtime/console-document-batch-job.js";
import {documentBatchKind,type Checkpoint} from "../console-api/src/repositories/console-jobs.repository.js";
import {projectDocumentMapping} from "../console-api/src/services/project-product-document.js";

const plan={beforeFingerprint:"a".repeat(64),outputFingerprint:"b".repeat(64),items:[],mapping:projectDocumentMapping};
const job={id:randomUUID(),kind:documentBatchKind,scope:"products" as const,attempt:1,options:null,configuration_version:null};
const initial={documents:{total:2,size:1,written:0,after:null,pending:null}};

test("document batch resumes a committed chunk from its receipt without rewriting it",async()=>{
  const receipts=new Map<string,number>(),applied:number[]=[];
  let checkpoint:Checkpoint=initial;
  const handle=createConsoleDocumentBatchJob({
    async candidates(after){return {total:2,ids:[after+1],next_after:after+1};},
    async preview(){return plan;},
    async receipt(_run,id){return receipts.get(id)??null;},
    async apply(ids,_before,_output,receipt){
      assert.ok(receipt);
      applied.push(...ids);
      receipts.set(receipt.requestId,ids.length);
      return {changed:ids.length};
    },
  });
  const signal=new AbortController().signal;
  await assert.rejects(handle({job:{...job,checkpoint},signal,async save(next){
    if(applied.length)throw new Error("queue connection lost after catalog commit");
    checkpoint=next;
  }}),/queue connection lost/);
  await handle({job:{...job,attempt:2,checkpoint},signal,async save(next){checkpoint=next;}});
  assert.deepEqual(applied,[100000,100001]);
  assert.deepEqual(checkpoint,{documents:{total:2,size:1,written:2,after:100001,pending:null}});
});

test("stopping a document batch keeps the committed chunk and starts no further chunk",async()=>{
  const stop=new AbortController(),applied:number[]=[];
  let checkpoint:Checkpoint=initial;
  const handle=createConsoleDocumentBatchJob({
    async candidates(after){return {total:2,ids:[after+1],next_after:after+1};},
    async preview(){return plan;},
    async receipt(){return null;},
    async apply(ids){applied.push(...ids);return {changed:ids.length};},
  });
  await assert.rejects(handle({job:{...job,checkpoint},signal:stop.signal,async save(next){
    checkpoint=next;
    if(applied.length)stop.abort();
  }}),{name:"AbortError"});
  assert.deepEqual(applied,[100000]);
  assert.deepEqual(checkpoint,{documents:{total:2,size:1,written:1,after:100000,pending:null}});
});
