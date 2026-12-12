import assert from "node:assert/strict";
import {test} from "node:test";
import {createConsoleLogsApi,logHref,logLocation} from "../src/features/monitoring/console-logs-api.ts";
import {consoleReturnPath} from "../src/app/return-path.ts";

const id="1f13dd75-3c36-4cb8-9e95-75a8d80c1841",otherId="86bbd111-0fa2-45f1-9a2d-4d4abb089d21";
const cursor=`2026-12-09T10:59:52.000001Z~${id}`;
const signal=new AbortController().signal;
const json=(fields:object,status=200)=>Response.json({version:"1",request_id:otherId,status:"ok",...fields},{status});
const item={
  request_id:id,finished_at:"2026-12-09T10:59:52.000001Z",route:"search",http_status:503,duration_ms:25,
  outcome:"search_unavailable",request_summary:{
    capture:"redacted",has_query:true,has_semantic_query:false,has_exact:false,category_id_count:0,
    brand_count:0,feature_count:0,spec_count:0,has_price:false,raw_query:"discard",
  },response_summary:{capture:"redacted",issue_count:1,raw_error:"discard"},
};

test("log links preserve the selected request and filters through the Console session return path",()=>{
  const initial=logHref(new URLSearchParams({request_id:id,route:"search"}),id,cursor);
  assert.equal(consoleReturnPath(initial),initial);
  const location=logLocation(new URLSearchParams(initial.split("?")[1]));
  assert.deepEqual(Object.fromEntries(location.filters),{request_id:id,route:"search"});
  assert.equal(location.selected,id);
  assert.equal(location.cursor,cursor);
  const bad=logLocation(new URLSearchParams({event:"../auth",route:"anything",http_status:"6xx",cursor:"offset=999"}));
  assert.equal(logHref(bad.filters,bad.selected,bad.cursor),"/logs");
});

test("log client uses server filters/cursor and reads only allowlisted summaries",async()=>{
  const api=createConsoleLogsApi(async(url,options)=>{
    const request=new URL(String(url),"http://fixture.test");
    assert.equal(request.pathname,"/admin/api/v1/logs");
    assert.deepEqual(Object.fromEntries(request.searchParams),{
      request_id:id,route:"search",outcome:"search_unavailable",http_status:"503",limit:"20",cursor,
    });
    assert.equal(options?.credentials,"same-origin");
    return json({items:[item],next_cursor:cursor});
  });
  const page=await api.list(signal,`request_id=${id.toUpperCase()}&http_status=503&route=search&outcome=search_unavailable&extra=ignore`,cursor);
  assert.equal(page.nextCursor,cursor);
  assert.equal(page.items[0]?.requestId,id);
  assert.equal(page.items[0]?.incoming?.has_query,true);
  assert.equal(page.items[0]?.response?.issue_count,1);
  assert.doesNotMatch(JSON.stringify(page),/raw_query|raw_error|discard/);
});

test("details match the original request ID and distinguish missing, empty, unavailable and unauthorized",async()=>{
  const existing=createConsoleLogsApi(async(url)=>{
    assert.equal(url,`/admin/api/v1/logs/${id}`);
    return json({item:{...item,request_summary:null,response_summary:null}});
  });
  const found=await existing.detail(signal,id);
  assert.equal(found?.requestId,id);
  assert.equal(found?.incoming,null);
  assert.equal(found?.response,null);
  await assert.rejects(existing.detail(signal,"../session"),/Invalid request ID/);
  await assert.rejects(createConsoleLogsApi(async()=>json({item:{...item,request_id:otherId}})).detail(signal,id),
    /Uncorrelated Search event/);
  const missing=createConsoleLogsApi(async()=>json({status:"not_found"},404));
  assert.equal(await missing.detail(signal,id),null);
  const empty=createConsoleLogsApi(async()=>json({items:[],next_cursor:null}));
  assert.deepEqual(await empty.list(signal),{items:[],nextCursor:null});
  assert.equal(await empty.latest(signal),null);
  await assert.rejects(createConsoleLogsApi(async()=>json({status:"console_unavailable"},503)).detail(signal,id));
  await assert.rejects(createConsoleLogsApi(async()=>json({status:"unauthorized"},401)).list(signal),{kind:"unauthorized"});
});
