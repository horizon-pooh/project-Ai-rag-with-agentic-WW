import assert from "node:assert/strict";
import {test} from "node:test";
import {createConsoleAuthApi} from "../src/features/auth/console-auth-api.ts";
import {consoleReturnPath} from "../src/app/return-path.ts";

const session={
  version:"1",request_id:"fixture-request",status:"ok",
  admin:{id:"24c54ec6-6144-427d-ba21-3e81750720b1",username:"fixture-admin"},
  expires_at:"2030-01-01T00:00:00.000Z",csrf_token:"c".repeat(43),
};
const json=(status:string,code:number,headers?:HeadersInit)=>Response.json(
  {version:"1",request_id:"fixture-request",status},{status:code,headers},
);

test("session client uses same-origin credentials and sends CSRF only on logout",async()=>{
  const calls:Array<{url:string;options:RequestInit}>=[];
  const fetcher:typeof fetch=async(url,options={})=>{
    calls.push({url:String(url),options});
    return String(url).endsWith("/logout")?json("ok",200):Response.json(session);
  };
  const api=createConsoleAuthApi(fetcher),signal=new AbortController().signal;
  const credentials={username:"fixture-admin",password:"fixture-only-password"};
  const result=await api.login(credentials,signal);
  assert.deepEqual(result,{admin:session.admin,expires_at:session.expires_at,csrf_token:session.csrf_token});
  await api.session(signal);
  await api.logout(result.csrf_token,signal);
  assert.deepEqual(calls.map(call=>call.url),["/admin/api/v1/login","/admin/api/v1/session","/admin/api/v1/logout"]);
  assert.equal(calls[0]!.options.body,JSON.stringify(credentials));
  for(const {options} of calls){
    assert.equal(options.credentials,"same-origin");
    assert.equal(options.redirect,"error");
    assert.equal(options.cache,"no-store");
    assert.equal(new Headers(options.headers).has("authorization"),false);
  }
  assert.deepEqual(calls.map(call=>new Headers(call.options.headers).get("x-csrf-token")),[null,null,session.csrf_token]);
});

test("client classifies auth failures, sanitizes bad replies and never retries a mutation",async()=>{
  const signal=new AbortController().signal;
  let calls=0;
  const api=createConsoleAuthApi(async()=>{
    calls++;
    return json("unauthorized",401);
  });
  await assert.rejects(api.logout(session.csrf_token,signal),{kind:"unauthorized"});
  assert.equal(calls,1);
  const fixtures=[
    [json("invalid_credentials",401),"invalid_credentials"],
    [json("forbidden",403),"forbidden"],
    [json("rate_limited",429,{"retry-after":"31"}),"rate_limited"],
    [json("console_unavailable",503),"unavailable"],
    [new Response("<html>unexpected</html>",{headers:{"content-type":"text/html"}}),"unavailable"],
    [Response.json({...session,csrf_token:"malformed"}),"unavailable"],
    [Response.json({...session,expires_at:"not-a-date"}),"unavailable"],
  ] as const;
  for(const [response,kind] of fixtures){
    const client=createConsoleAuthApi(async()=>response);
    await assert.rejects(client.session(signal),kind==="rate_limited"?{kind,retryAfter:31}:{kind});
  }
});

test("return path preserves supported page context and rejects redirects outside the Console",()=>{
  for(const value of [undefined,null,"/","/login","//example.test","https://example.test","/\\example.test","/%2f%2fexample.test",
    "/admin/api/v1/session","/overview/../login","/Overview","/requests?value=\n","/unknown"])
    assert.equal(consoleReturnPath(value),"/overview");
  assert.equal(consoleReturnPath("/playground?example=tv#request-draft"),"/playground?example=tv#request-draft");
  assert.equal(consoleReturnPath("/requests?id=fixture%20id"),"/requests?id=fixture%20id");
});
