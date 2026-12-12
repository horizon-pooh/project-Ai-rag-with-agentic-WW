import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {buildApp} from "../shared/src/app.js";
import {readConsoleAuthConfig} from "../console-api/src/config/console-auth.config.js";
import type {ConsoleAuthStore,ConsoleSession} from "../console-api/src/repositories/console-auth.repository.js";
import {hashAdminPassword,sessionHash} from "../console-api/src/services/console-credentials.js";

const origin="https://console.example.test",prefix="/admin/api/v1",searchToken="s".repeat(43);
const username="fixture-admin",password="fixture-admin-long-password";
const admin={id:randomUUID(),username};
const baseSession:ConsoleSession={admin,expiresAt:"2030-01-01T00:00:00.000Z"};

async function fixture(loginOrigin=origin,config={CONSOLE_ORIGIN:loginOrigin}) {
  const passwordHash=await hashAdminPassword(password);
  const sessions=new Map<string,ConsoleSession>();
  const audit:string[]=[];
  let lookups=0;
  const store:ConsoleAuthStore={
    async findAdmin(name){lookups++;return name===username?{...admin,passwordHash}:null;},
    async findSession(hash){return sessions.get(hash)??null;},
    async beginSession(_id,hash,previous){if(previous)sessions.delete(previous);sessions.set(hash,baseSession);audit.push("login_success");return baseSession;},
    async endSession(hash){sessions.delete(hash);audit.push("logout");},
    async recordFailure(){audit.push("login_failure");},
  };
  const app=buildApp({database:null,api:{token:searchToken},logger:false,catalog:{
    async search(){throw new Error("unexpected catalog call");},async findDetails(){return null;},
  },consoleAuth:{config:readConsoleAuthConfig(config),store}});
  return {app,audit,sessions,store,lookups:()=>lookups,login:(payload={username,password},headers:Record<string,string>={})=>
    app.inject({method:"POST",url:`${prefix}/login`,payload,headers:{origin:loginOrigin,...headers}})};
}

test("Console auth allows only one configured origin, with an explicit loopback development exception",()=>{
  assert.deepEqual(readConsoleAuthConfig({CONSOLE_ORIGIN:origin,NODE_ENV:"production"}),{origin,secureCookies:true});
  assert.equal(readConsoleAuthConfig({CONSOLE_ORIGIN:"http://127.0.0.1:3000"}).secureCookies,false);
  for(const env of [{CONSOLE_ORIGIN:origin+"/"}, {CONSOLE_ORIGIN:"https://example.test/#frag"},
    {CONSOLE_ORIGIN:"null"},{CONSOLE_ORIGIN:"http://example.test"},{CONSOLE_ORIGIN:"http://127.0.0.1:3000",NODE_ENV:"production"},
    {CONSOLE_ORIGIN:"http://127.0.0.1:3000",HOST:"0.0.0.0"}])
    assert.throws(()=>readConsoleAuthConfig(env));
});

test("Console login on the VPN IP accepts its configured origin and rejects loopback",async()=>{
  const ip="100.116.20.59",vpnOrigin=`http://${ip}:3190`;
  const config={CONSOLE_ORIGIN:vpnOrigin,HOST:ip,NODE_ENV:"development",CONSOLE_TAILSCALE_HTTP_ENABLED:"true"};
  assert.throws(()=>readConsoleAuthConfig({...config,HOST:"0.0.0.0"}));
  assert.throws(()=>readConsoleAuthConfig({...config,NODE_ENV:"production"}));
  const f=await fixture(vpnOrigin,config);
  try {
    assert.equal((await f.login(undefined,{origin:"http://127.0.0.1:3190"})).statusCode,403);
    const login=await f.login();
    assert.equal(login.statusCode,200);
    assert.match(login.headers["set-cookie"] as string,/search_console_dev=/);
  } finally {await f.app.close();}
});

test("Console uses opaque Secure cookies, rotates login sessions and requires CSRF before logout",async()=>{
  const f=await fixture(),{app}=f;
  try{
    const login=await f.login();
    assert.equal(login.statusCode,200);
    const raw=login.headers["set-cookie"] as string,cookie=raw.split(";")[0]!,token=cookie.split("=")[1]!;
    assert.match(raw,/^__Host-search_console=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure$/);
    assert.equal(login.headers["cache-control"],"no-store");
    assert.equal(login.json().request_id,login.headers["x-request-id"]);
    assert.deepEqual(login.json().admin,admin);
    assert.ok(!login.body.includes(token));
    assert.ok(!login.body.includes("password"));
    assert.ok(f.sessions.has(sessionHash(token)) && !f.sessions.has(token));
    const session=await app.inject({url:`${prefix}/session`,headers:{cookie}});
    assert.equal(session.statusCode,200);
    const csrf=session.json().csrf_token as string;
    assert.equal(csrf,login.json().csrf_token);
    assert.notEqual(csrf,token);
    const rotated=await f.login({username,password},{cookie});
    const nextCookie=(rotated.headers["set-cookie"] as string).split(";")[0]!;
    assert.notEqual(nextCookie,cookie);
    assert.equal((await app.inject({url:`${prefix}/session`,headers:{cookie}})).statusCode,401);
    const currentCsrf=rotated.json().csrf_token as string;
    const logout=(headers:Record<string,string>)=>app.inject({method:"POST",url:`${prefix}/logout`,headers:{cookie:nextCookie,...headers}});
    assert.equal((await logout({"x-csrf-token":currentCsrf})).statusCode,403);
    assert.equal((await logout({origin,"x-csrf-token":csrf})).statusCode,403);
    assert.equal((await logout({origin})).statusCode,403);
    assert.deepEqual(f.audit,["login_success","login_success"]);
    const revoked=await logout({origin,"x-csrf-token":currentCsrf});
    assert.equal(revoked.statusCode,200);
    assert.match(revoked.headers["set-cookie"] as string,/Max-Age=0; Secure$/);
    assert.equal((await app.inject({url:`${prefix}/session`,headers:{cookie:nextCookie}})).statusCode,401);
    assert.deepEqual(f.audit,["login_success","login_success","logout"]);
  }finally{await app.close();}
});

test("Console and Search reject each other's credentials; login needs a matching Origin",async()=>{
  const f=await fixture(),{app}=f;
  try{
    for(const headers of [{}, {origin:"https://elsewhere.test"}]){
      const r=await app.inject({method:"POST",url:`${prefix}/login`,payload:{username,password},headers});
      assert.equal(r.statusCode,403);
    }
    assert.equal(f.lookups(),0);
    assert.equal((await app.inject({url:`${prefix}/session`,headers:{authorization:`Bearer ${searchToken}`}})).statusCode,401);
    const cookie=(await f.login()).headers["set-cookie"] as string;
    const cookiePair=cookie.split(";")[0]!;
    assert.equal((await app.inject({url:"/api/products/100000",headers:{cookie:cookiePair}})).statusCode,401);
    assert.equal((await app.inject({url:"/api/products/100000",headers:{authorization:`Bearer ${searchToken}`}})).statusCode,404);
    assert.equal((await app.inject({url:`${prefix}/session`,headers:{cookie:`${cookiePair}; ${cookiePair}`}})).statusCode,401);
    assert.equal((await app.inject({url:`${prefix}/bootstrap`})).statusCode,404);
    assert.deepEqual((await app.inject({url:"/health"})).json(),{status:"ok",service:"search-system"});
  }finally{await app.close();}
});

test("login throttles before extra database work and does not distinguish unknown accounts",async()=>{
  const f=await fixture();
  try{
    for(let i=0;i<8;i++){
      const response=await f.login({username:i===0?"unknown-admin":username,password:"wrong-password"});
      assert.equal(response.statusCode,401);
      assert.equal(response.json().status,"invalid_credentials");
      assert.equal(response.headers["set-cookie"],undefined);
    }
    const limited=await f.login();
    assert.equal(limited.statusCode,429);
    assert.equal(limited.json().status,"rate_limited");
    assert.ok(Number(limited.headers["retry-after"])>=1);
    assert.equal(f.lookups(),8);
    assert.deepEqual(f.audit,Array(8).fill("login_failure"));
  }finally{await f.app.close();}
});

test("Console caps concurrent login work even across source IPs",async()=>{
  const f=await fixture();
  let calls=0,release!:()=>void,ready!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const entered=new Promise<void>(resolve=>{ready=resolve;});
  f.store.findAdmin=async()=>{if(++calls===2)ready();await hold;return null;};
  const request=(remoteAddress:string)=>f.app.inject({method:"POST",url:`${prefix}/login`,remoteAddress,
    headers:{origin},payload:{username,password}});
  const a=request("192.0.2.1"),b=request("192.0.2.2");
  try {
    await entered;
    const c=await request("192.0.2.3");
    assert.equal(c.statusCode,429);
    assert.equal(c.headers["retry-after"],"1");
    assert.equal(calls,2);
  } finally {
    release();
    await Promise.allSettled([a,b]);
    await f.app.close();
  }
});

test("Console rejects malformed payloads and masks auth-store errors",async()=>{
  const f=await fixture();
  try{
    const invalid=await f.login({username,password,extra:"reject"} as {username:string;password:string});
    assert.equal(invalid.statusCode,400);
    assert.equal(invalid.json().status,"invalid_request");
    assert.equal(f.lookups(),0);
    f.store.findAdmin=async()=>{throw new Error("fixture-password-or-connection-string");};
    const error=await f.login();
    assert.equal(error.statusCode,503);
    assert.equal(error.json().status,"console_unavailable");
    assert.ok(!error.body.includes("fixture-password"));
  }finally{await f.app.close();}
});
