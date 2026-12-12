import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Writable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import {test} from "node:test";
import {buildApp,type AppOptions} from "../shared/src/app.js";
import {writeStreamFrame} from "../console-api/src/http/console-telemetry-stream.js";
import {createTelemetryStream} from "../shared/src/runtime/telemetry-stream.js";
import {createSearchTrace} from "../shared/src/runtime/search-trace.js";
import type {SearchTelemetryEvent} from "../shared/src/runtime/search-telemetry.js";

const prefix="/admin/api/v1",origin="http://127.0.0.1:3000",token="t".repeat(43);
const cookie="search_console_dev="+"s".repeat(43);
const fixture=(options:Partial<AppOptions>={},expires=()=>Date.now()+60_000)=>buildApp({
  database:null,api:{token},logger:false,
  catalog:{async search(){throw new Error("unexpected search");},async findDetails(){return null;}},
  consoleAuth:{config:{origin,secureCookies:false},store:{
    async findAdmin(){return null;},async beginSession(){return null;},async recordFailure(){},async endSession(){},
    async findSession(){return {admin:{id:randomUUID(),username:"fixture-admin"},expiresAt:new Date(expires()).toISOString()};},
  }},...options,
});

test("Console telemetry uses session auth, strict query validation and separate readiness",async()=>{
  const app=fixture();
  try {
    for(const path of ["/status","/logs","/logs/"+randomUUID(),"/metrics","/events"]) {
      const denied=await app.inject({url:prefix+path,headers:{authorization:`Bearer ${token}`}});
      assert.equal(denied.statusCode,401,path);
    }
    const get=(path:string,headers:Record<string,string>={})=>app.inject({url:prefix+path,headers:{cookie,...headers}});
    const status=await get("/status");
    assert.equal(status.statusCode,200,status.body);
    assert.deepEqual(status.json().stream,{status:"disabled",scope:"process",replay_limit:200});
    assert.equal(status.json().readiness.status,(await get("/readiness")).json().status);
    assert.equal(status.json().request_id,status.headers["x-request-id"]);
    for(const path of ["/logs","/metrics","/events"]) assert.equal((await get(path)).statusCode,503);
    for(const path of ["/logs?limit=101","/logs?http_status=99","/logs?route=unknown","/logs?extra=1",
      "/logs?limit=1&limit=2","/logs?from=2026-02-30T00:00:00.000Z","/logs/not-a-uuid",
      "/logs?from=2026-12-09T12:00:00.000Z&to=2026-12-09T11:00:00.000Z",
      "/metrics?minutes=1441","/metrics?minutes=1.5","/events?after=bad"])
      assert.equal((await get(path)).statusCode,400,path);
    assert.equal((await get("/events",{"last-event-id":"bad"})).statusCode,400);
    assert.equal((await get("/events",{origin:"https://elsewhere.test"})).statusCode,403);
  } finally {await app.close();}
});

async function openEvents(base:string,headers:Record<string,string>={},query="") {
  const controller=new AbortController();
  const response=await fetch(`${base}${prefix}/events${query}`,{headers:{cookie,...headers},
    signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15_000)])});
  assert.equal(response.status,200);
  assert.match(response.headers.get("content-type")??"",/^text\/event-stream/);
  assert.ok(response.headers.get("x-request-id"));
  assert.equal(response.headers.get("cache-control"),"no-store, no-transform");
  const reader=response.body!.getReader(),decoder=new TextDecoder();
  let buffered="";
  return {
    close:()=>controller.abort(),
    async next() {
      for(;;) {
        const boundary=buffered.indexOf("\n\n");
        if(boundary>=0) {
          const frame=buffered.slice(0,boundary);
          buffered=buffered.slice(boundary+2);
          const fields=Object.fromEntries(frame.split("\n").map(line=>[line.split(": ")[0],line.slice(line.indexOf(": ")+2)]));
          if(fields.event)return {event:fields.event,id:fields.id!,data:JSON.parse(fields.data!)};
          continue;
        }
        const chunk=await reader.read();
        if(chunk.done)return null;
        buffered+=decoder.decode(chunk.value,{stream:true});
      }
    },
  };
}

test("HTTP SSE delivers committed safe events, resumes by Last-Event-ID, and resets foreign cursors", {timeout:10_000},async()=>{
  let releaseWrite!:()=>void;
  const gate=new Promise<void>(resolve=>{releaseWrite=resolve;});
  const app=fixture({async telemetryWriter(batch){if(batch.length)await gate;}});
  const base=await app.listen({host:"127.0.0.1",port:0});
  const connections:Array<Awaited<ReturnType<typeof openEvents>>>=[];
  const connect=async(headers?:Record<string,string>,query?:string)=>{
    const connection=await openEvents(base,headers,query);
    connections.push(connection);
    return connection;
  };
  const detail=()=>app.inject({url:"/api/products/100000",headers:{authorization:`Bearer ${token}`}});
  try {
    const first=await connect();
    const initial=await first.next();
    assert.equal(initial?.event,"ready");
    const response=await detail();
    assert.equal(response.statusCode,404);
    const pending=first.next();
    assert.equal(await Promise.race([pending,delay(400,"uncommitted")]),"uncommitted");
    releaseWrite();
    const event=await pending;
    assert.equal(event?.event,"request");
    assert.equal(event?.data.item.request_id,response.headers["x-request-id"]);
    assert.deepEqual(event?.data.item.response_summary,{capture:"redacted",issue_count:1});
    assert.equal(event?.data.item.route,"details");
    assert.ok(!("article_id" in event!.data.item));
    first.close();

    const missed=await detail(),foreign=`${randomUUID()}:0`;
    const resumed=await connect({"last-event-id":event!.id},`?after=${foreign}`);
    assert.equal((await resumed.next())?.data.item.request_id,missed.headers["x-request-id"]);
    const reset=await connect({},`?after=${foreign}`);
    const gap=await reset.next();
    assert.equal(gap?.event,"gap");
    assert.equal(gap?.data.action,"reload_logs");
    const fresh=await detail();
    assert.equal((await reset.next())?.data.item.request_id,fresh.headers["x-request-id"]);
    await app.close();
  } finally {
    releaseWrite();
    for(const connection of connections)connection.close();
    await app.close();
  }
});

test("stream capacity is bounded, and disconnect or expiry frees a slot", {timeout:10_000},async()=>{
  let expiration=Date.now()+60_000;
  const app=fixture({async telemetryWriter(){}},()=>expiration);
  const base=await app.listen({host:"127.0.0.1",port:0});
  const connections:Array<Awaited<ReturnType<typeof openEvents>>>=[];
  const streamStatus=async()=>(await app.inject({url:`${prefix}/status`,headers:{cookie}})).json().stream.status;
  try {
    connections.push(...await Promise.all(Array.from({length:16},()=>openEvents(base))));
    assert.equal(await streamStatus(),"busy");
    const rejected=await fetch(base+prefix+"/events",{headers:{cookie}});
    assert.equal(rejected.status,429);
    assert.equal(rejected.headers.get("retry-after"),"2");
    await rejected.body?.cancel();
    connections[0]!.close();
    for(let i=0;i<20 && await streamStatus()==="busy";i++)await delay(20);
    assert.equal(await streamStatus(),"available");
    expiration=Date.now()+500;
    const expiring=await openEvents(base);
    connections.push(expiring);
    assert.equal((await expiring.next())?.event,"ready");
    assert.equal(await expiring.next(),null);
    assert.equal(await streamStatus(),"available");
  } finally {
    for(const connection of connections)connection.close();
    await app.close();
  }
});

test("an open stream rechecks the session and closes after revocation", {timeout:14_000},async()=>{
  const store:NonNullable<AppOptions["consoleAuth"]>["store"]={
    async findAdmin(){return null;},async beginSession(){return null;},async recordFailure(){},async endSession(){},
    async findSession(){
      checks++;
      return revoked?null:{admin:{id:randomUUID(),username:"fixture-admin"},expiresAt:new Date(Date.now()+60_000).toISOString()};
    },
  };
  let checks=0,revoked=false;
  const app=fixture({async telemetryWriter(){},consoleAuth:{config:{origin,secureCookies:false},store}});
  const base=await app.listen({host:"127.0.0.1",port:0});
  let connection:Awaited<ReturnType<typeof openEvents>>|undefined;
  try {
    connection=await openEvents(base);
    assert.equal((await connection.next())?.event,"ready");
    revoked=true;
    assert.equal(await connection.next(),null);
    assert.equal(checks,2);
    const rejected=await app.inject({url:prefix+"/events",headers:{cookie}});
    assert.equal(rejected.statusCode,401);
  } finally {
    connection?.close();
    await app.close();
  }
});

test("old and impossible cursor positions report a gap without partial replay",()=>{
  const stream=createTelemetryStream(2),start=stream.poll().head;
  const event:SearchTelemetryEvent={request_id:randomUUID(),route:"search",http_status:200,finished_at:new Date().toISOString(),
    duration_ms:1,outcome:"ok",request_summary:null,response_summary:null};
  stream.publish([{...event,trace:createSearchTrace().finish()}]);
  const first=stream.poll(start).events[0]!;
  assert.ok(!("trace" in first.event));
  stream.publish([event,event]);
  assert.equal(stream.poll(start).gap,true);
  assert.deepEqual(stream.poll(start).events,[]);
  assert.equal(stream.poll(first.id).events.length,2);
  assert.equal(stream.poll(first.id.replace(/:\d+$/,":99")).gap,true);
  assert.equal(createTelemetryStream().poll(first.id).gap,true);
});

test("SSE backpressure waits for drain, times out stalled writers and removes listeners",async()=>{
  let finish!:()=>void;
  const sink=new Writable({highWaterMark:1,write(_chunk,_encoding,callback){finish=callback;}});
  const signal=new AbortController().signal;
  try {
    const sent=writeStreamFrame(sink,"frame\n\n",signal);
    assert.equal(sink.listenerCount("drain"),1);
    finish();
    await sent;
    await Promise.all([assert.rejects(writeStreamFrame(sink,"stalled\n\n",signal,10),{name:"AbortError"}),delay(20)]);
    assert.equal(sink.listenerCount("drain"),0);
    assert.equal(sink.listenerCount("error"),0);
  } finally {sink.destroy();}
});
