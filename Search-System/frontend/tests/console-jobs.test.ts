import assert from "node:assert/strict";
import {test} from "node:test";
import {availableJobAction,createConsoleJobsApi,JobActionError,reviewedWrite,type EmbeddingSubmission} from "../src/features/transformation/console-jobs-api.ts";
import {ConsoleAuthError} from "../src/features/auth/console-auth-api.ts";
import {transformationHref,transformationLocation} from "../src/features/transformation/transformation-location.ts";
import {consoleReturnPath} from "../src/app/return-path.ts";

const id="ed4a98af-873f-45a2-b362-d6e1362ae211";
const requestId="cd4a98af-873f-45a2-b362-d6e1362ae211";
const time="2026-12-09T10:00:00Z";
const input:EmbeddingSubmission={kind:"embedding",scope:"categories",options:{mode:"dry_run",model_id:"EM0001",
  configuration_hash:"a".repeat(64),artifact_sha256:"b".repeat(64),max_documents:2,max_tokens:12,max_seconds:30}};
const job={...input,id,number:"7",state:"completed",attempt:1,lease_until:null,created_at:time,updated_at:time,
  checkpoint:{after:"TV0000",stopped:"document_limit",progress:{scanned:2,eligible:2,ready:0,total_tokens:12},untrusted:"hidden"}};
const reply=(status:number,fields:Record<string,unknown>,header=requestId)=>new Response(
  JSON.stringify({version:"1",request_id:requestId,status:"ok",...fields}),
  {status,headers:{"content-type":"application/json","x-request-id":header}},
);

test("Jobs deep links survive tab changes and the login return path",()=>{
  const params=new URLSearchParams({step:"jobs",jobId:id,after:"7",before:"16"});
  const location=transformationLocation(params);
  const tab=transformationHref(location,{step:"embeddings"});
  assert.equal(tab,`/transformation?step=embeddings&jobId=${id}&after=7&before=16`);
  assert.equal(consoleReturnPath(tab),tab);
  assert.equal(transformationHref(location,{jobId:null}),"/transformation?step=jobs&after=7");
  assert.deepEqual(transformationLocation(new URLSearchParams("jobId=../session&after=9223372036854775808&before=2")),
    {step:"jobs",jobId:null,after:null,before:null});
});

test("Jobs snapshots keep zero and reject a response for the wrong job",async()=>{
  const api=createConsoleJobsApi(async()=>reply(200,{job,attempts:[],events:[],next_event_before:null}));
  const data=await api.detail(new AbortController().signal,id,null);
  assert.deepEqual(data?.job.checkpoint?.progress.find(entry=>entry.key==="ready"),{key:"ready",n:0});
  assert.equal(Object.hasOwn(data!.job.checkpoint!,"untrusted"),false);
  assert.deepEqual(reviewedWrite(data!.job),{...input,options:{...input.options,mode:"write"}});
  assert.equal(reviewedWrite({...data!.job,state:"running"}),null);
  assert.equal(reviewedWrite({...data!.job,checkpoint:null}),null);
  await assert.rejects(api.detail(new AbortController().signal,requestId,null),/Invalid job details/);
});

test("Jobs mutations send the confirmed payload once with CSRF and respect server attempt conflicts",async()=>{
  const requests:Array<{path:string;init:RequestInit}>=[];
  const api=createConsoleJobsApi(async(path,init)=>{
    requests.push({path:String(path),init:init!});
    return String(path).endsWith("/resume")?reply(409,{status:"job_conflict"}):reply(201,{job,created:true});
  });
  const signal=new AbortController().signal;
  const submitted=await api.submit(input,"fixture-key","fixture-csrf",signal);
  assert.equal(submitted.id,id);
  assert.equal(requests[0]!.path,"/admin/api/v1/jobs");
  assert.equal(requests[0]!.init.credentials,"same-origin");
  assert.equal(new Headers(requests[0]!.init.headers).get("x-csrf-token"),"fixture-csrf");
  assert.equal(new Headers(requests[0]!.init.headers).get("idempotency-key"),"fixture-key");
  assert.deepEqual(JSON.parse(String(requests[0]!.init.body)),input);
  assert.equal(availableJobAction("cancel_requested"),null);
  assert.equal(availableJobAction("running"),"cancel");
  assert.equal(availableJobAction("failed"),"retry");
  await assert.rejects(api.control({...submitted,state:"interrupted"},"resume","fixture-csrf",signal),
    error=>error instanceof JobActionError && error.reason==="conflict");
  assert.equal(requests.length,2);
  assert.deepEqual(JSON.parse(String(requests[1]!.init.body)),{attempt:1});
});

test("Jobs mutations reject uncorrelated acknowledgements and surface expired sessions",async()=>{
  const signal=new AbortController().signal;
  const bad=createConsoleJobsApi(async()=>reply(201,{job,created:true},id));
  await assert.rejects(bad.submit(input,"fixture-key","csrf",signal),/Uncorrelated/);
  const expired=createConsoleJobsApi(async()=>reply(401,{status:"unauthorized"}));
  await assert.rejects(expired.submit(input,"fixture-key","csrf",signal),ConsoleAuthError);
});
