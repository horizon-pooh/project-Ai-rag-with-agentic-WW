import assert from "node:assert/strict";
import {test} from "node:test";
import {setImmediate as tick} from "node:timers/promises";
import {ConsoleAuthError} from "../src/features/auth/console-auth-api.ts";
import {createConsoleOverviewApi} from "../src/features/monitoring/console-overview-api.ts";
import {consoleEventsUrl} from "../src/features/monitoring/console-monitoring-client.ts";
import {watchConsoleFeed,watchSnapshot,type FeedState,type Snapshot} from "../src/features/monitoring/overview-monitoring.ts";

const authSignal=new AbortController().signal;
const json=(fields:object,status=200)=>Response.json({version:"1",request_id:"fixture",status:"ok",...fields},{status});
const metricReply={
  window:{minutes:60,from:"2026-12-09T10:00:00.000Z",to:"2026-12-09T10:59:52.000Z"},
  totals:{requests:3},
  by_status_class:[0,0,2,0,0,1],
  latency:{p95_bucket:0,buckets:[{from_ms:25,to_ms:50}]},
  series:[{minute:"2026-12-09T10:04:00.000Z",requests:2},{minute:"2026-12-09T10:05:00.000Z",requests:1}],
};

test("Overview preserves degraded readiness separately from an available stream",async()=>{
  const unavailable={status:"unavailable",checked_at:"2026-12-09T10:59:52.000Z",reason:"check_failed"};
  const body={
    readiness:{status:"degraded",dependencies:{
      catalog:{status:"disabled",checked_at:null},
      console:{status:"ready",checked_at:"2026-12-09T10:59:52.000Z"},
      embedding:unavailable,
    }},
    stream:{status:"available",scope:"process"},
  };
  const api=createConsoleOverviewApi(async()=>json(body));
  const loaded=await api.status(authSignal);
  assert.equal(loaded.readiness,"degraded");
  assert.equal(loaded.stream,"available");
  assert.deepEqual(loaded.dependencies.embedding,{status:"unavailable",checkedAt:unavailable.checked_at,reason:"check_failed"});
});

test("Overview client reads the metrics contract and distinguishes empty results from errors",async()=>{
  let result=metricReply;
  const api=createConsoleOverviewApi((async(url,init)=>{
    assert.equal(url,"/admin/api/v1/metrics?minutes=60");
    assert.equal(init?.credentials,"same-origin");
    assert.equal(init?.cache,"no-store");
    return json(result);
  }) as typeof fetch);
  const loaded=await api.metrics(authSignal);
  assert.equal(loaded.requests,3);
  assert.equal(loaded.serverErrors,1);
  assert.deepEqual(loaded.p95,{fromMs:25,toMs:50});
  assert.deepEqual(loaded.activity.map(bucket=>bucket.requests),[2,1,0,0,0,0,0,0,0,0,0,0]);
  await assert.rejects(createConsoleOverviewApi(async()=>json({status:"unauthorized"},401)).status(authSignal),
    {kind:"unauthorized"});
  await assert.rejects(createConsoleOverviewApi(async()=>json({status:"console_unavailable"},503)).metrics(authSignal));
  result={...metricReply,series:[]};
  await assert.rejects(api.metrics(authSignal),/totals/);
  const empty=await createConsoleOverviewApi(async()=>json({
    ...metricReply,totals:{requests:0},by_status_class:[0,0,0,0,0,0],latency:{p95_bucket:null,buckets:[]},series:[],
  })).metrics(authSignal);
  assert.equal(empty.requests,0);
  assert.equal(empty.p95,null);
});

test("a failed snapshot keeps its last success, but unauthorized clears the data and rechecks auth",async()=>{
  const updates:Snapshot<string>[]=[];
  let reads=0,rechecks=0;
  const watcher=watchSnapshot(async()=>{
    switch(++reads){
      case 1:throw new Error("initial failure");
      case 2:return "actual snapshot";
      case 3:throw new Error("temporary failure");
      default:throw new ConsoleAuthError("unauthorized");
    }
  },60_000,state=>updates.push(state),()=>rechecks++);
  try {
    await tick();
    assert.deepEqual(updates.at(-1),{kind:"unknown"});
    await watcher.refresh();
    const current=updates.at(-1);
    assert.equal(current?.kind,"current");
    await watcher.refresh();
    assert.deepEqual(updates.at(-1),{...current,kind:"lastKnown"});
    await watcher.refresh();
    assert.deepEqual(updates.at(-1),{kind:"unknown"});
    assert.equal(rechecks,1);
  } finally {watcher.close();}
});

test("snapshot bursts coalesce to one follow-up; unmount aborts it and ignores a late result",async()=>{
  const completions:Array<(value:string)=>void>=[],updates:Snapshot<string>[]=[];
  let signal:AbortSignal|undefined;
  const watcher=watchSnapshot<string>(active=>{
    signal=active;
    return new Promise(resolve=>completions.push(resolve));
  },60_000,state=>updates.push(state),()=>assert.fail("unexpected unauthorized"));
  try {
    await Promise.all([watcher.refresh(),watcher.refresh(),watcher.refresh()]);
    assert.equal(completions.length,1);
    completions[0]!("first");
    await tick();
    assert.equal(completions.length,2);
    watcher.close();
    assert.equal(signal?.aborted,true);
    completions[1]!("late");
    await tick();
    assert.equal(updates.length,1);
  } finally {watcher.close();}
});

test("live and gap events coalesce refreshes; only a closed EventSource is recreated with its resume cursor",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  class Source extends EventTarget {
    readyState=0;
    closed=false;
    close(){this.closed=true;}
  }
  const states:FeedState[]=[],connections:Array<{url:string;source:Source}>=[];
  let refreshes=0;
  const close=watchConsoleFeed(state=>states.push(state),()=>refreshes++,url=>{
    const source=new Source();
    connections.push({url,source});
    return source;
  });
  try {
    const first=connections[0]!.source;
    assert.equal(connections[0]?.url,consoleEventsUrl);
    first.dispatchEvent(new Event("open"));
    const cursor="7c6f17ed-d352-47ea-823e-b8ed43902536:1";
    first.dispatchEvent(new MessageEvent("request",{lastEventId:cursor}));
    first.dispatchEvent(new MessageEvent("gap",{lastEventId:cursor}));
    t.mock.timers.tick(2_000);
    assert.equal(refreshes,1);
    first.dispatchEvent(new Event("error"));
    t.mock.timers.tick(5_000);
    assert.equal(connections.length,1);
    first.readyState=2;
    first.dispatchEvent(new Event("error"));
    t.mock.timers.tick(5_000);
    assert.equal(connections[1]?.url,`${consoleEventsUrl}?after=${encodeURIComponent(cursor)}`);
    const second=connections[1]!.source;
    second.dispatchEvent(new Event("open"));
    assert.deepEqual(states,["live","reconnecting","reconnecting","live"]);
    close();
    assert.equal(second.closed,true);
    second.dispatchEvent(new Event("error"));
    t.mock.timers.tick(10_000);
    assert.equal(connections.length,2);
    assert.equal(refreshes,1);
  } finally {close();}
});
