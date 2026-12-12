import assert from "node:assert/strict";
import {setImmediate as tick} from "node:timers/promises";
import {test} from "node:test";
import {buildApp} from "../shared/src/app.js";
import {createDependencyProbe} from "../shared/src/runtime/dependency-readiness.js";
import type {DatabaseIdentity} from "../shared/src/database/postgres.js";
import type {ConsoleAuthStore} from "../console-api/src/repositories/console-auth.repository.js";
import {readFile} from "node:fs/promises";

test("dependency sampling coalesces probes, bounds stale results, and retries without a restart",async()=>{
  const controller=new AbortController();
  let now=0,calls=0;
  let resolve!:()=>void;
  const probe=createDependencyProbe(async()=>{
    if(++calls===1)throw new Error("private connection information");
    await new Promise<void>(done=>{resolve=done;});
  },controller.signal,5_000,()=>now);
  assert.equal(probe().status,"checking");
  assert.equal(probe().status,"checking");
  await tick();
  const failure=probe();
  assert.equal(failure.status,"unavailable");
  assert.match(failure.checked_at!,/Z$/);
  assert.equal(calls,1);
  now=5_000;
  assert.deepEqual(probe(),failure);
  await tick();
  now=15_001;
  assert.deepEqual(probe(),{status:"checking",checked_at:null});
  assert.equal(calls,2);
  resolve();
  await tick();
  assert.equal(probe().status,"ready");
  controller.abort();
  now=30_000;
  assert.equal(probe().status,"ready");
  assert.equal(calls,2);
});

test("authenticated Console can inspect model failures and recovery independently of Search liveness",async()=>{
  const admin={id:"f401e5d8-7930-4831-8a11-3538c0b02850",username:"fixture-admin"};
  const store:ConsoleAuthStore={
    async findAdmin(){return null;},
    async findSession(){return {admin,expiresAt:"2030-01-01T00:00:00.000Z"};},
    async beginSession(){return null;},
    async endSession(){},
    async recordFailure(){},
  };
  let now=0,modelDown=true,modelCalls=0;
  const token="t".repeat(43),cookie="search_console_dev="+"c".repeat(43);
  const app=buildApp({
    logger:false,api:{token},
    catalog:{async search(){throw new Error("unexpected search");},async findDetails(){return null;}},
    database:{async check(){return {} as DatabaseIdentity;},async close(){}},
    consoleAuth:{config:{origin:"http://127.0.0.1:3000",secureCookies:false},store},
    readinessNow:()=>now,
    async modelProbe(){
      modelCalls++;
      if(modelDown)throw new Error("secret fixture details");
    },
  });
  try {
    const request=(headers:Record<string,string>={cookie})=>app.inject({url:"/admin/api/v1/readiness",headers});
    assert.equal((await request({authorization:`Bearer ${token}`})).statusCode,401);
    assert.equal((await app.inject({url:"/health"})).statusCode,200);
    assert.equal(modelCalls,0);
    assert.equal((await request()).statusCode,200);
    await tick();
    const degraded=await request();
    assert.equal(degraded.headers["cache-control"],"no-store");
    assert.equal(degraded.json().request_id,degraded.headers["x-request-id"]);
    assert.equal(degraded.json().status,"degraded");
    assert.equal(degraded.json().dependencies.embedding.reason,"check_failed");
    assert.ok(!degraded.body.includes("secret"));
    assert.equal((await app.inject({url:"/ready"})).statusCode,200);
    assert.equal((await app.inject({url:"/api/products/100000",headers:{authorization:`Bearer ${token}`}})).statusCode,404);
    modelDown=false;
    now+=16_000;
    await request();
    await tick();
    assert.equal((await request()).json().dependencies.embedding.status,"ready");
    modelDown=true;
    now+=16_000;
    await request();
    await tick();
    assert.equal((await request()).json().status,"degraded");
    assert.equal(modelCalls,3);
  } finally {await app.close();}
});

test("Compose and release entrypoint do not wait for the embedding service",async()=>{
  const compose=await readFile(new URL("../compose.search-api.yaml",import.meta.url),"utf8");
  assert.doesNotMatch(compose,/^  embedding:|depends_on|service_healthy/m);
  assert.match(compose,/\/health/);
  const startup=await readFile(new URL("../search-api/src/scripts/start-server-release.ts",import.meta.url),"utf8");
  assert.match(startup,/loadServerEnvironment\(file\)/);
  assert.doesNotMatch(startup,/verifyStartup|await db\.check/);
});
