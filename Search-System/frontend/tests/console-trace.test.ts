import assert from "node:assert/strict";
import {test} from "node:test";
import {createConsoleTraceApi} from "../src/features/search/console-trace-api.ts";
import {draftFromHistory} from "../src/features/search/console-playground-api.ts";
import {logLocation,requestHref} from "../src/features/monitoring/console-logs-api.ts";
import {consoleReturnPath} from "../src/app/return-path.ts";

const id="efc0f460-9eab-40cc-b272-da3d1a0245dc",readId="1f13dd75-3c36-4cb8-9e95-75a8d80c1841";
const signal=new AbortController().signal;
const response=(fields:object,status=200)=>Response.json({
  version:"1",status:"ok",request_id:readId,search_request_id:id,...fields,
},{status});
const captured={
  version:"1",engine:"hybrid-v2",fallback:null,ranking_function:"search_products_hybrid_v2",
  semantic_available:true,category_status:"resolved",filter_status:"resolved",truncated:true,
  counts:{categories:1,filter_branches:1,resolved_features:0,resolved_specs:1,returned:11,matches:0,alternatives:11},
  stages:[{stage:"ranking",duration_ms:3,calls:1,failed:0,incomplete:0}],eq_status:"resolved_by_sql",
  eq:[{category_id:"TV0108",attribute_id:"AT0048",data_type:"number",unit_mode:"converted",epsilon:"0.001"}],
  ranking:[{position:1,article_id:100000,match_type:"alternative",keyword_score:0,keyword_rank:null,
    vector_score:0.5,vector_rank:1,rrf_score:0.016,difference_count:1,unknown_count:0}],
};

test("trace reads the exact selected request and preserves zero, unavailable fields and truncation",async()=>{
  const read=createConsoleTraceApi(async(url,options)=>{
    assert.equal(url,`/admin/api/v1/logs/${id}/trace`);
    assert.equal(options?.credentials,"same-origin");
    return response({capture:"captured",trace:captured});
  });
  const result=await read(signal,id.toUpperCase());
  if(result.capture!=="captured" || !("trace" in result))assert.fail("expected captured trace");
  assert.equal(result.trace.truncated,true);
  assert.equal(result.trace.counts.find(count=>count.name==="matches")?.amount,0);
  assert.equal(result.trace.ranking[0]?.keywordScore,0);
  assert.equal(result.trace.ranking[0]?.keywordRank,null);
  assert.equal(result.trace.eq[0]?.epsilon,"0.001");
});

test("trace distinguishes missing history and capture states from malformed or forbidden data",async()=>{
  for(const capture of ["not_captured","not_applicable"]) {
    const read=createConsoleTraceApi(async()=>response({capture,trace:null}));
    assert.deepEqual(await read(signal,id),{capture});
  }
  const missing=createConsoleTraceApi(async()=>response({status:"not_found"},404));
  assert.deepEqual(await missing(signal,id),{capture:"missing"});
  await assert.rejects(createConsoleTraceApi(async()=>response({status:"unauthorized"},401))(signal,id),{kind:"unauthorized"});
  await assert.rejects(createConsoleTraceApi(async()=>response({search_request_id:readId,capture:"captured",trace:captured}))(signal,id),
    /Uncorrelated/);
  await assert.rejects(createConsoleTraceApi(async()=>response({capture:"captured",trace:{...captured,ranking:Array(11).fill(captured.ranking[0])}}))(signal,id),
    /Invalid Search trace/);
});

test("Requests links preserve navigation context and Playground drafts restore only the matching in-tab submission",()=>{
  const link=requestHref(new URLSearchParams({request_id:id}),id,null)+"&view=ranking";
  assert.equal(consoleReturnPath(link),link);
  assert.equal(logLocation(new URLSearchParams(link.split("?")[1])).selected,id);
  const last={requestId:id,draft:' {"query":"original"} '};
  assert.deepEqual(draftFromHistory(id,last),{...last,restored:true});
  const unavailable=draftFromHistory(readId,last);
  assert.equal(unavailable.restored,false);
  assert.deepEqual(JSON.parse(unavailable.draft),{version:"1"});
});
