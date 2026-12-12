import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {get} from "node:http";
import {test} from "node:test";
import {setImmediate as tick} from "node:timers/promises";
import {buildApp} from "../shared/src/app.js";
import {createSearchTelemetry,type SearchTelemetryEvent} from "../shared/src/runtime/search-telemetry.js";
import type {CatalogGateway} from "../shared/src/services/tool-api.service.js";
import {parseToolSearchRequest} from "../shared/src/validation/tool-search.validation.js";

const token="t".repeat(43),auth={authorization:`Bearer ${token}`};
const event=():SearchTelemetryEvent=>({
  request_id:randomUUID(),route:"search",finished_at:new Date().toISOString(),http_status:200,
  duration_ms:15,outcome:"ok",request_summary:null,response_summary:null,
});
const catalog:CatalogGateway={
  async search(){throw new Error("private fixture SQL");},
  async findDetails(){return null;},
};

test("history correlates the server request ID and never stores arbitrary request/response text",async()=>{
  const events:SearchTelemetryEvent[]=[];
  const app=buildApp({database:null,api:{token},catalog,logger:false,
    async telemetryWriter(batch){events.push(...batch);}});
  try {
    const headers={...auth,cookie:"secret-cookie","x-request-id":"spoofed","x-private":"private-header"};
    const requests=[
      await app.inject({method:"POST",url:"/api/search",headers,payload:{query:"sensitive free text",
        semantic_query:"another private message",filters:{brand_queries:["secret-brand"],price:{max:37}}}}),
      await app.inject({method:"POST",url:"/api/search",headers,payload:{query:"test",secretProperty:"raw payload"}}),
      await app.inject({url:"/api/products/100000",headers}),
    ];
    assert.deepEqual(requests.map(r=>r.statusCode),[503,400,404]);
    await app.inject({method:"POST",url:"/api/search",payload:{query:"unauthorized-body"}});
    await app.inject({url:"/api/unknown?q=secret-path",headers});
    await app.inject({url:"/health"});
    await tick();
    assert.deepEqual(events.map(e=>e.request_id),requests.map(r=>r.headers["x-request-id"]));
    assert.deepEqual(events.map(e=>e.outcome),["search_unavailable","invalid_request","not_found"]);
    assert.deepEqual(events[0]?.request_summary,{
      capture:"redacted",has_query:true,has_semantic_query:true,has_exact:false,
      category_id_count:0,brand_count:1,feature_count:0,spec_count:0,has_price:true,
    });
    assert.deepEqual(events[0]?.response_summary,{capture:"redacted",issue_count:1});
    assert.equal(events[1]?.request_summary,null);
    assert.equal(events[2]?.route,"details");
    assert.equal(events[2]?.request_summary,null);
    const data=JSON.stringify(events);
    for(const value of [token,"secret-cookie","spoofed","private-header","private fixture SQL","sensitive free text",
      "another private message","secret-brand","secretProperty","raw payload","100000","secret-path"])
      assert.ok(!data.includes(value),value);
  } finally {await app.close();}
});

test("blocked or failed telemetry writes neither delay nor change the Search response",{timeout:5000},async()=>{
  let begin!:()=>void,fail!:()=>void,calls=0;
  const started=new Promise<void>(resolve=>{begin=resolve;});
  const blocked=new Promise<never>((_resolve,reject)=>{fail=()=>reject(new Error("private Console DB address"));});
  const app=buildApp({database:null,api:{token},catalog,logger:false,
    async telemetryWriter(){calls++;begin();await blocked;}});
  try {
    const done=await app.inject({url:"/api/products/100000",headers:auth});
    assert.equal(done.statusCode,404);
    await started;
    const during=await app.inject({url:"/api/products/100000",headers:auth});
    assert.equal(during.statusCode,404);
    fail();
    await tick();
    const after=await app.inject({url:"/api/products/100000",headers:auth});
    assert.equal(after.statusCode,404);
    assert.equal(calls,1);
  } finally {fail();await app.close();}
});

test("successful hybrid response exposes only semantic availability and result count to history",async()=>{
  const events:SearchTelemetryEvent[]=[];
  const app=buildApp({database:null,api:{token},logger:false,catalog:{...catalog,async search(input){
    const parsed=parseToolSearchRequest(input);
    assert.ok(parsed.valid);
    return {
      request:parsed.value,products:[],
      category_resolution:{status:"resolved",resolver_version:"category-selectors-v1",source_path:"/filters/category_ids",
        query:"",groups:[],category_ids:["TV0108"],scopes:[]},
      search:{engine_version:"hybrid-v2",status:"no_matches",semantic_available:true,resolved_categories:["TV0108"],
        warnings:[{code:"fixture",message:"internal product text"}],results:[],
        filter_resolution:{status:"resolved",resolver_version:"typed-filters-ids-v1",
          branches:[],all_requested_filters_applied:true,selector_issues:[]},
        meta:{page:1,limit:20,returned_count:0,total_matches:0,total_alternatives:0,has_more:false,all_requested_filters_applied:true}},
    };
  }},async telemetryWriter(batch){events.push(...batch);}});
  try {
    const result=await app.inject({method:"POST",url:"/api/search",headers:auth,payload:{
      query:"query only caller can see",filters:{category_ids:["TV0108"]},
    }});
    assert.equal(result.statusCode,200,result.body);
    assert.equal(result.json().query,"query only caller can see");
    await tick();
    assert.equal(events[0]?.outcome,"no_matches");
    assert.deepEqual(events[0]?.response_summary,{capture:"redacted",semantic_available:true,returned_count:0});
    assert.doesNotMatch(JSON.stringify(events),/query only caller can see|TV0108|internal product text/);
  } finally {await app.close();}
});

test("bounded queue drops overflow and retries only new work after a write failure",async()=>{
  let now=0,fail!:()=>void;
  const gate=new Promise<void>((_resolve,reject)=>{fail=()=>reject(new Error("fixture"));});
  const batches:string[][]=[];
  const runtime=createSearchTelemetry(async batch=>{
    batches.push(batch.map(item=>item.request_id));
    if(batches.length===1)await gate;
  },()=>{},()=>now);
  try {
    for(let i=0;i<100;i++)runtime.record(event());
    assert.deepEqual(runtime.stats(),{pending:64,writing:false,dropped:36});
    await tick();
    assert.equal(runtime.stats().pending,48);
    assert.equal(batches[0]?.length,16);
    fail();
    await tick();
    assert.deepEqual(runtime.stats(),{pending:0,writing:false,dropped:100});
    runtime.record(event());
    now=5_000;
    const next=event();
    runtime.record(next);
    await tick();
    assert.equal(runtime.stats().dropped,101);
    assert.deepEqual(batches[1],[next.request_id]);
  } finally {fail();await runtime.close();}
});

test("caller disconnect records 499 once without fabricating a response",{timeout:5000},async()=>{
  const events:SearchTelemetryEvent[]=[];
  let entered!:()=>void,written!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;});
  const complete=new Promise<void>(resolve=>{written=resolve;});
  const app=buildApp({database:null,api:{token},logger:false,catalog:{...catalog,async findDetails(_article,execution){
    entered();
    await new Promise<void>((_resolve,reject)=>execution!.signal.addEventListener("abort",()=>reject(execution!.signal.reason),{once:true}));
    return null;
  }},async telemetryWriter(batch){events.push(...batch);if(batch.length)written();}});
  const base=await app.listen({host:"127.0.0.1",port:0});
  const request=get(`${base}/api/products/100000`,{headers:auth});
  request.on("error",()=>{});
  try {
    await started;
    request.destroy();
    await complete;
    await tick();
    assert.equal(events.length,1);
    assert.equal(events[0]?.http_status,499);
    assert.equal(events[0]?.outcome,"client_disconnected");
    assert.equal(events[0]?.response_summary,null);
  } finally {request.destroy();await app.close();}
});
