import assert from "node:assert/strict";
import {test} from "node:test";
import {activationReview,configurationHref,configurationTab,createConsoleConfigurationApi}
  from "../src/features/configuration/console-configuration-api.ts";
import {ConsoleAuthError} from "../src/features/auth/console-auth-api.ts";
import {consoleReturnPath} from "../src/app/return-path.ts";

const id="ed4a98af-873f-45a2-b362-d6e1362ae211";
const candidate="cd4a98af-873f-45a2-b362-d6e1362ae211";
const requestId="bd4a98af-873f-45a2-b362-d6e1362ae211";
const draftId="ad4a98af-873f-45a2-b362-d6e1362ae211";
const instant="2026-12-10T10:00:00Z";
const settings={catalog_pool_max:5,query_cache_ttl_ms:60000,query_cache_max_entries:128};
const active={id,number:"1",kind:"baseline",settings,base_version:null,restored_from:null,created_at:instant,request_id:requestId};
const diff=[{field:"catalog_pool_max",before:5,after:3,apply_mode:"controlled_restart"}];
const draft={id:draftId,revision:2,settings:{...settings,catalog_pool_max:3},restored_from:null,
  validation:{ok:true,version_id:candidate,issues:[]}};
const workspace={active,draft,diff,activation:null,matches_effective:true};
const snapshot={...workspace,activation_supported:true,
  fields:[
    {field:"catalog_pool_max",min:1,max:5,group:"database",apply_mode:"controlled_restart",consumer:"SEARCH_DATABASE_POOL_MAX"},
    {field:"query_cache_ttl_ms",min:1,max:300000,group:"cache",apply_mode:"runtime_rebuild",consumer:"SEARCH_QUERY_CACHE_TTL_MS"},
    {field:"query_cache_max_entries",min:1,max:1024,group:"cache",apply_mode:"runtime_rebuild",consumer:"SEARCH_QUERY_CACHE_MAX_ENTRIES"},
  ],
  effective:{version_id:id,values:settings,search_enabled:true,product_hybrid_enabled:false,category_semantic_enabled:false,
    managed_catalog:true,query_cache_enabled:true,embedding_profile:null,worker_management:"deployment_managed",
    history_policy:"server_managed",credential_status:{search_token:"configured",catalog_password:"configured",
      embedding_api_key:"not_configured",console_password:"configured",secret:"do-not-display"}},
};
const pending={id,version_id:candidate,mode:"controlled_restart",request_id:requestId,requested_at:instant,
  api_ack_at:null,worker_ack_at:instant,completed_at:null};
const response=(body:object,status=200,header=requestId)=>new Response(
  JSON.stringify({version:"1",status:"ok",request_id:requestId,...body}),{status,headers:{
    "content-type":"application/json","x-request-id":header,
  }});
const signal=new AbortController().signal;

test("configuration tabs survive sign-in redirects and unknown tabs fall back to Search",()=>{
  const url=configurationHref("versions");
  assert.equal(consoleReturnPath(url),url);
  assert.equal(configurationTab(new URLSearchParams("tab=versions")),"versions");
  assert.equal(configurationTab(new URLSearchParams("tab=unknown")),"search");
});

test("configuration reads distinguish pending from active and only expose credential statuses",async()=>{
  const api=createConsoleConfigurationApi(async(path,init)=>{
    assert.equal(String(path),"/admin/api/v1/configuration");
    assert.equal(init?.credentials,"same-origin");
    return response({...snapshot,activation:pending});
  });
  const data=await api.read(signal);
  assert.equal(data.active?.id,id);
  assert.equal(data.activation?.versionId,candidate);
  assert.equal(data.activation?.apiAck,null);
  assert.equal(data.activation?.workerAck,instant);
  assert.equal(data.effective.credentialStatus.length,4);
  assert.ok(!JSON.stringify(data).includes("do-not-display"));
  assert.equal(activationReview(data),null);
});

test("activation signs only the reviewed draft revision and distinguishes a receipt from success",async()=>{
  const reader=createConsoleConfigurationApi(async()=>response(snapshot));
  const review=activationReview(await reader.read(signal));
  assert.ok(review);
  let writes=0;
  const api=createConsoleConfigurationApi(async(path,init)=>{
    writes++;
    assert.equal(String(path),`/admin/api/v1/configuration/drafts/${draftId}/activate`);
    assert.equal(init?.method,"POST");
    assert.equal(new Headers(init.headers).get("x-csrf-token"),"csrf");
    assert.deepEqual(JSON.parse(String(init.body)),{revision:2,version_id:candidate,mode:"controlled_restart",confirm:true});
    return response({...workspace,activation:pending});
  });
  assert.equal((await api.activate(review,"csrf",signal)).activation?.completedAt,null);
  assert.equal(writes,1);
  const wrong=createConsoleConfigurationApi(async()=>response({...workspace,activation:{...pending,request_id:id}}));
  await assert.rejects(wrong.activate(review,"csrf",signal),/Unconfirmed activation request/);
  const expired=createConsoleConfigurationApi(async()=>response({status:"unauthorized"},401));
  await assert.rejects(expired.activate(review,"csrf",signal),ConsoleAuthError);
});

test("a contradictory diff, edited revision or drift cannot reuse an earlier activation review",async()=>{
  const broken=createConsoleConfigurationApi(async()=>response({...snapshot,diff:[]}));
  await assert.rejects(broken.read(signal),/Inconsistent configuration diff/);
  for(const patch of [{draft:{...draft,revision:3,validation:null}},{matches_effective:false},{activation_supported:false}]){
    const changed=createConsoleConfigurationApi(async()=>response({...snapshot,...patch}));
    assert.equal(activationReview(await changed.read(signal)),null);
  }
});

test("restoring a version creates an unvalidated draft without an activation request",async()=>{
  const api=createConsoleConfigurationApi(async(path,init)=>{
    assert.equal(String(path),`/admin/api/v1/configuration/versions/${id}/restore`);
    assert.deepEqual(JSON.parse(String(init?.body)),{});
    return response({...workspace,diff:[],draft:{...draft,settings,validation:null,restored_from:id}});
  });
  const result=await api.restore(id,"csrf",signal);
  assert.equal(result.active?.id,id);
  assert.equal(result.draft?.validation,null);
  assert.equal(result.activation,null);
});
