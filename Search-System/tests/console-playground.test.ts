import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {setImmediate as tick,setTimeout as delay} from "node:timers/promises";
import {buildApp,type AppOptions} from "../shared/src/app.js";
import {csrfToken,sessionHash} from "../console-api/src/services/console-credentials.js";
import {searchRequestSchema} from "../shared/src/schemas/search-request.schema.js";
import {searchResponseSchema} from "../shared/src/schemas/search-response.schema.js";
import {parseToolSearchRequest} from "../shared/src/validation/tool-search.validation.js";
import type {ConsoleAuthStore} from "../console-api/src/repositories/console-auth.repository.js";
import type {SearchTelemetryEvent} from "../shared/src/runtime/search-telemetry.js";

const prefix="/admin/api/v1/playground",origin="http://127.0.0.1:5173",sessionToken="s".repeat(43),token="a".repeat(43);
const cookie=`search_console_dev=${sessionToken}`;
const sessionHeaders={origin,cookie,"x-csrf-token":csrfToken(sessionToken),"content-type":"application/json"};

function fixture(options:AppOptions={}) {
  let sessionActive=true;
  const admin={id:randomUUID(),username:"fixture-admin"};
  const store:ConsoleAuthStore={
    async findAdmin(){return null;},async beginSession(){return null;},async recordFailure(){},async endSession(){sessionActive=false;},
    async findSession(hash){return sessionActive && hash===sessionHash(sessionToken)?
      {admin,expiresAt:new Date(Date.now()+60_000).toISOString()}:null;},
  };
  const events:SearchTelemetryEvent[]=[];
  const app=buildApp({database:null,logger:false,api:{token},
    consoleAuth:{config:{origin,secureCookies:false},store},async telemetryWriter(batch){events.push(...batch);},
    catalog:{async findDetails(){return null;},async search(){throw new Error("fixture private error");}},...options,
  });
  const send=(payload:string|object,headers:Record<string,string>=sessionHeaders,url=`${prefix}/search`)=>
    app.inject({method:"POST",url,headers,payload});
  return {app,events,send,store};
}

test("Playground session, Origin and CSRF protect the engine before request parsing",async()=>{
  const {app,events,send,store}=fixture();
  try {
    const malformed="{ private invalid body";
    for(const [headers,status] of [
      [{origin,authorization:`Bearer ${token}`,"content-type":"application/json"},401],
      [{...sessionHeaders,origin:"https://elsewhere.test"},403],
      [{...sessionHeaders,"x-csrf-token":"wrong"},403],
    ] as const) {
      const reply=await send(malformed,headers);
      assert.equal(reply.statusCode,status,reply.body);
      assert.equal(reply.headers["cache-control"],"no-store");
      assert.equal(reply.json().request_id,reply.headers["x-request-id"]);
      assert.doesNotMatch(reply.body,/private/);
    }
    assert.equal((await app.inject({method:"POST",url:"/api/search",headers:{cookie},payload:{query:"ทีวี"}})).statusCode,401);
    await store.endSession("fixture",randomUUID());
    assert.equal((await send(malformed)).statusCode,401);
    assert.equal((await app.inject({url:`${prefix}/missing`})).statusCode,404);
    await tick();
    assert.deepEqual(events,[]);
    store.findSession=async()=>{throw new Error("private fixture DB connection");};
    const outage=await send(malformed);
    assert.equal(outage.statusCode,503);
    assert.equal(outage.json().issues[0].code,"console_unavailable");
    assert.doesNotMatch(outage.body,/private|connection/);
  } finally {await app.close();}
});

test("Playground validates JSON v1 and captures safe summaries under the response Request ID",async()=>{
  const {app,events,send}=fixture();
  try {
    const invalid=await send({query:"should not be captured",filters:{unexpected:true}});
    assert.equal(invalid.statusCode,400);
    assert.ok(invalid.json().issues.some((issue:{path:string})=>issue.path==="/filters/unexpected"));
    assert.equal((await send("{ raw parser text")).json().issues[0].code,"invalid_json");
    assert.equal((await send("private text",{...sessionHeaders,"content-type":"text/plain"})).statusCode,415);
    assert.equal((await send(JSON.stringify({query:"x".repeat(70_000)}))).statusCode,413);
    assert.equal((await send({query:"ทีวี"},sessionHeaders,`${prefix}/search?limit=1`)).statusCode,400);
    const response=await send({query:"private search input"},{...sessionHeaders,"x-request-id":"spoofed"});
    assert.equal(response.statusCode,503,response.body);
    assert.equal(response.json().request_id,response.headers["x-request-id"]);
    assert.notEqual(response.json().request_id,"spoofed");
    await tick();
    const event=events.find(item=>item.request_id===response.json().request_id);
    assert.equal(event?.source,"playground");
    assert.equal(event?.request_summary?.has_query,true);
    assert.equal(event?.outcome,"search_unavailable");
    assert.equal(events.find(item=>item.request_id===invalid.json().request_id)?.request_summary,null);
    assert.doesNotMatch(JSON.stringify(events),/private|spoofed/);
  } finally {await app.close();}
});

test("Playground uses the shared execution deadline and propagates its cancellation",async()=>{
  let aborted=false;
  const {app,send}=fixture({searchDeadlineMs:30,catalog:{
    async findDetails(){return null;},
    async search(_input,execution){
      try {await delay(10_000,undefined,{signal:execution!.signal});}
      finally {aborted=execution!.signal.aborted;}
      throw new Error("Unexpected completion");
    },
  }});
  try {
    const reply=await send({query:"ทีวี"});
    assert.equal(reply.statusCode,503,reply.body);
    assert.equal(reply.json().status,"search_unavailable");
    assert.equal(aborted,true);
  } finally {await app.close();}
});

test("session-only OpenAPI references the real schema and valid examples even when Search is disabled",async()=>{
  const {app,send}=fixture({api:null});
  try {
    const url=`${prefix}/reference`;
    assert.equal((await app.inject({url,headers:{authorization:`Bearer ${token}`}})).statusCode,401);
    const response=await app.inject({url,headers:{cookie}});
    assert.equal(response.statusCode,200,response.body);
    const document=response.json(),operation=document.paths["/playground/search"].post;
    assert.deepEqual(document.components.schemas.SearchRequest,searchRequestSchema);
    assert.deepEqual(document.components.schemas.SearchResponse,searchResponseSchema);
    assert.deepEqual(operation.security,[{consoleSession:[],csrfToken:[]}]);
    assert.equal(document.components.securitySchemes.consoleSession.name,"search_console_dev");
    assert.ok(!response.body.includes("callerBearer"));
    for(const example of Object.values(operation.requestBody.content["application/json"].examples) as {value:unknown}[])
      assert.equal(parseToolSearchRequest(example.value).valid,true);
    const disabled=await send({query:"ทีวี"});
    assert.equal(disabled.statusCode,503,disabled.body);
    assert.equal(disabled.json().issues[0].code,"search_disabled");
  } finally {await app.close();}
});
