import assert from "node:assert/strict";
import {test} from "node:test";
import {AliasActionError,createConsoleAliasesApi,validAliasLabel} from "../src/features/aliases/console-aliases-api.ts";
import {aliasesHref,aliasesLocation,aliasScope} from "../src/features/aliases/aliases-location.ts";
import {ConsoleAuthError} from "../src/features/auth/console-auth-api.ts";
import {consoleReturnPath} from "../src/app/return-path.ts";

const id="ed4a98af-873f-45a2-b362-d6e1362ae211";
const requestId="cd4a98af-873f-45a2-b362-d6e1362ae211";
const time="2026-12-10T10:00:00Z";
const scope={category_id:"PT0101",attribute_id:"AT0048"};
const row={...scope,id,label:"New label",normalized:"new label",version:1,active:true,origin:"administrator",updated_at:time};
const signal=()=>new AbortController().signal;
const response=(data:Record<string,unknown>,status=200,header=requestId)=>new Response(
  JSON.stringify({version:"1",status:"ok",request_id:requestId,...data}),{status,headers:{"content-type":"application/json","x-request-id":header}});

test("Alias deep links keep a category and optional specification in the same scope",()=>{
  assert.equal(aliasesHref(scope),"/aliases?category_id=PT0101&attribute_id=AT0048");
  const href=aliasesHref(scope,id);
  assert.deepEqual(aliasesLocation(new URLSearchParams(href.split("?")[1])),{scope,after:id});
  assert.equal(consoleReturnPath(href),href);
  assert.deepEqual(aliasesLocation(new URLSearchParams("category_id=PT0101&attribute_id=invalid")),{scope:null,after:null});
  assert.equal(aliasScope("PT0101",null)?.attribute_id,null);
  assert.equal(validAliasLabel("  "),false);
  assert.equal(validAliasLabel("  ชื่อเรียก  "),true);
});

test("Aliases retain separate legacy and administrator origins and reject incorrect scopes",async()=>{
  const payload={target:{...scope,name:"Specification"},next_after:null,legacy_truncated:false,
    items:[{...row,active:false}],legacy:[{label:"Original",origin:"legacy"}]};
  const api=createConsoleAliasesApi(async(input,init)=>{
    assert.equal(String(input),"/admin/api/v1/aliases?category_id=PT0101&attribute_id=AT0048");
    assert.equal(init?.credentials,"same-origin");
    return response(payload);
  });
  const list=await api.list(signal(),scope,null);
  assert.deepEqual(list?.legacy,["Original"]);
  assert.equal(list?.items[0]?.active,false);
  const wrong=createConsoleAliasesApi(async()=>response({...payload,items:[{...row,category_id:"PT0102"}]}));
  await assert.rejects(wrong.list(signal(),scope,null),/Unexpected alias scope/);
  const missing=createConsoleAliasesApi(async()=>response({status:"not_found"},404));
  assert.equal(await missing.list(signal(),scope,null),null);
});

test("Aliases mutations send only the selected version and map conflicts without automatic retry",async()=>{
  const requests:Array<{path:string;init:RequestInit|undefined}>=[];
  const api=createConsoleAliasesApi(async(input,init)=>{
    const path=String(input);
    requests.push({path,init});
    if(path.endsWith("/edit"))return response({status:"alias_conflict"},409);
    if(path.endsWith("/deactivate"))return response({alias:{...row,version:2,active:false}});
    return response({alias:row},201);
  });
  const created=await api.create(scope,row.label,"csrf",signal());
  assert.equal(created.item.id,id);
  assert.deepEqual(JSON.parse(String(requests[0]!.init?.body)),{...scope,label:row.label});
  assert.equal(new Headers(requests[0]!.init?.headers).get("x-csrf-token"),"csrf");
  await assert.rejects(api.change(created.item,"My draft","csrf",signal()),
    error=>error instanceof AliasActionError && error.reason==="conflict");
  assert.deepEqual(JSON.parse(String(requests[1]!.init?.body)),{label:"My draft",version:1});
  const result=await api.change(created.item,null,"csrf",signal());
  assert.equal(result.item.active,false);
  assert.deepEqual(JSON.parse(String(requests[2]!.init?.body)),{version:1});
  assert.equal(requests.length,3);
});

test("Alias audit preserves Request IDs and invalid mutation responses cannot confirm a save",async()=>{
  const api=createConsoleAliasesApi(async()=>response({events:[{label:row.label,previous_label:null,operation:"create",
    version:1,actor_id:id,request_id:requestId,created_at:time}],next_before:null}));
  const history=await api.audit(signal(),id,null);
  assert.equal(history?.events[0]?.requestId,requestId);
  const unrelated=createConsoleAliasesApi(async()=>response({alias:row},201,id));
  await assert.rejects(unrelated.create(scope,row.label,"csrf",signal()),/Uncorrelated/);
  const expired=createConsoleAliasesApi(async()=>response({status:"unauthorized"},401));
  await assert.rejects(expired.create(scope,row.label,"csrf",signal()),ConsoleAuthError);
});
