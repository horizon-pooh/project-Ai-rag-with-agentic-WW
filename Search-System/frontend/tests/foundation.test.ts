import assert from "node:assert/strict";
import {setImmediate as tick} from "node:timers/promises";
import {test} from "node:test";
import {observeResource,type ApiResource} from "../src/shared/api-resource.ts";
import {isLocale,translate} from "../src/shared/i18n.ts";
import {CONSOLE_BASE,navigation,pages} from "../src/app/navigation.ts";

test("the eight stable navigation routes are grouped and translated",()=>{
  assert.equal(CONSOLE_BASE,"/console");
  assert.deepEqual(navigation.map(({group,pages})=>[group,pages.length]),[["monitor",2],["search",2],["data",3],["system",1]]);
  assert.equal(new Set(pages.map(page=>page.path)).size,8);
  assert.equal(new Set(pages.map(page=>page.id)).size,8);
  for(const page of pages){
    assert.match(page.path,/^\/[a-z-]+$/);
    assert.ok(translate("en",page.title));
    assert.match(translate("th",page.title),/\p{Script=Thai}/u);
    assert.ok(translate("en",page.intro));
    assert.match(translate("th",page.intro),/\p{Script=Thai}/u);
  }
  assert.equal(isLocale("th"),true);
  assert.equal(isLocale("en"),true);
  assert.equal(isLocale("th-TH"),false);
});

test("a missing adapter reports Unavailable without even a simulated Loading state",()=>{
  const states:ApiResource<unknown>[]=[];
  observeResource(undefined,value=>states.push(value))();
  assert.deepEqual(states,[{status:"unavailable",reason:"not_connected"}]);
});

test("a real pending loader moves through Loading to ready data or a safe failure",async()=>{
  const states:ApiResource<number>[]=[];
  let finish!:(value:number)=>void;
  const pending=new Promise<number>(resolve=>{finish=resolve;});
  const close=observeResource(()=>pending,value=>states.push(value));
  assert.deepEqual(states,[{status:"loading"}]);
  finish(23);
  await tick();
  close();
  assert.deepEqual(states,[{status:"loading"},{status:"ready",data:23}]);
  const failures:ApiResource<unknown>[]=[];
  observeResource(async()=>{throw new Error("private diagnostic");},value=>failures.push(value));
  await tick();
  assert.deepEqual(failures,[{status:"loading"},{status:"unavailable",reason:"request_failed"}]);
});

test("unmount/adapter changes abort the loader and ignore stale results",async()=>{
  let signal:AbortSignal|undefined,finish!:(value:string)=>void;
  const pending=new Promise<string>(resolve=>{finish=resolve;});
  const states:ApiResource<string>[]=[];
  const close=observeResource(s=>{signal=s;return pending;},value=>states.push(value));
  await tick();
  close();
  assert.equal(signal?.aborted,true);
  finish("late");
  await tick();
  assert.deepEqual(states,[{status:"loading"}]);
});
