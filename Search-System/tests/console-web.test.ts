import assert from "node:assert/strict";
import {mkdir,mkdtemp,rm,symlink,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {buildApp} from "../shared/src/app.js";
import type {ConsoleAuthOptions} from "../console-api/src/http/console-auth.routes.js";

const consoleAuth:ConsoleAuthOptions={
  config:{origin:"http://127.0.0.1:3190",secureCookies:false},
  store:{async findAdmin(){return null;},async findSession(){return null;},async beginSession(){return null;},
    async endSession(){},async recordFailure(){}},
};
const html={accept:"text/html,application/xhtml+xml,*/*;q=0.8"};
const index="<!doctype html><title>Console build fixture</title>";
const script="console.log('hashed asset');";
const asset="index-vNC6AuKu.js";

test("Fastify serves the Console build, deep links and immutable assets under /console only",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"console-web-"));
  await mkdir(join(directory,"assets"));
  await Promise.all([
    writeFile(join(directory,"index.html"),index),
    writeFile(join(directory,"assets",asset),script),
    writeFile(join(directory,"assets","unbundled.js"),"not a hashed asset"),
    symlink(join(directory,"index.html"),join(directory,"assets","linked-AbCd1234.js")),
  ]);
  const app=buildApp({consoleWebDirectory:directory,consoleAuth,logger:false,api:{token:"a".repeat(43)},catalog:{
    async search(){throw new Error("Unexpected search");},async findDetails(){return null;},
  }});
  try {
    const redirect=await app.inject({url:"/console?tab=cache"});
    assert.equal(redirect.statusCode,308);
    assert.equal(redirect.headers.location,"/console/?tab=cache");
    for(const url of ["/console/","/console/configuration?tab=cache","/console/requests","/console/unknown-page"]){
      const page=await app.inject({url,headers:html});
      assert.equal(page.statusCode,200,url);
      assert.equal(page.body,index);
      assert.match(page.headers["content-type"]!,/^text\/html/);
      assert.equal(page.headers["cache-control"],"no-store");
      assert.match(page.headers["content-security-policy"]!,/frame-ancestors 'none'/);
    }
    const path=`/console/assets/${asset}`;
    const file=await app.inject({url:path});
    assert.equal(file.statusCode,200);
    assert.equal(file.body,script);
    assert.match(file.headers["content-type"]!,/^text\/javascript/);
    assert.equal(file.headers["cache-control"],"public, max-age=31536000, immutable");
    const head=await app.inject({url:path,method:"HEAD"});
    assert.equal(head.statusCode,200);
    assert.equal(head.body,"");
    assert.equal(head.headers["content-length"],String(Buffer.byteLength(script)));

    for(const url of ["/console/assets/missing-ABCD1234.js","/console/assets/unbundled.js","/console/assets/linked-AbCd1234.js",
      "/console/assets","/console/assets/nested/index-ABCD1234.js","/console/index.js","/console-sibling","/admin/api/v1/missing"]){
      const missing=await app.inject({url,headers:html});
      assert.equal(missing.statusCode,404,url);
      assert.equal(missing.json().status,"not_found");
    }
    assert.equal((await app.inject({url:"/console/configuration",headers:{accept:"application/json"}})).statusCode,404);
    assert.equal((await app.inject({url:"/console/configuration",headers:{accept:"text/html;q=0"}})).statusCode,404);
    const session=await app.inject({url:"/admin/api/v1/session",headers:html});
    assert.equal(session.statusCode,401);
    assert.equal(session.json().status,"unauthorized");
    const publicApi=await app.inject({url:"/api/missing",headers:{...html,authorization:`Bearer ${"a".repeat(43)}`}});
    assert.equal(publicApi.statusCode,404);
    assert.equal(publicApi.json().status,"not_found");
    assert.equal((await app.inject({url:"/health"})).json().status,"ok");
  } finally {await app.close();await rm(directory,{recursive:true,force:true});}
});

test("a missing Console build does not take the API down and the UI is opt-in",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"console-web-missing-"));
  const missing=buildApp({consoleAuth,consoleWebDirectory:directory,api:null,database:null,logger:false});
  const disabled=buildApp({consoleAuth:null,consoleWebDirectory:directory,api:null,database:null,logger:false});
  try {
    const page=await missing.inject({url:"/console/",headers:html});
    assert.equal(page.statusCode,503);
    assert.equal(page.json().status,"console_unavailable");
    assert.equal((await missing.inject({url:"/health"})).statusCode,200);
    assert.equal((await disabled.inject({url:"/console/",headers:html})).statusCode,404);
  } finally {await Promise.all([missing.close(),disabled.close()]);await rm(directory,{recursive:true,force:true});}
});
