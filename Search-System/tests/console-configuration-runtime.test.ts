import assert from "node:assert/strict";
import {test} from "node:test";
import {setImmediate} from "node:timers/promises";
import {manageSearchConfiguration} from "../console-api/src/runtime/console-configuration-runtime.js";
import {createSearchRuntime} from "../shared/src/runtime/search-runtime.js";

test("the API drains requests on their original configuration before acknowledging a rebuild",async()=>{
  const stages:string[]=[];
  let finishOld!:()=>void;
  const hold=new Promise<void>(resolve=>{finishOld=resolve;});
  const runtime=createSearchRuntime({
    api:{token:"a".repeat(43)},catalog:{
      async search(){throw new Error("Unexpected search");},
      async findDetails(){stages.push("old started");await hold;stages.push("old finished");return null;},
    },
  },{},()=>{});
  const values={...runtime.configuration.values,query_cache_ttl_ms:12_000};
  const initial={...runtime.initial,async close(){stages.push("old closed");await runtime.initial.close();}};
  const manager=manageSearchConfiguration({
    ...runtime,initial,canActivate:true,
    rebuildCache(settings){
      assert.deepEqual(settings,values);
      return {...runtime.rebuildCache(settings),service:{
        ...initial.service!,
        async details(){stages.push("new request");return null;},
      }};
    },
  },()=>{throw new Error("A cache change must retain the pool");},error=>{throw error;});
  const old=manager.service!.details(100000);
  const now=new Date();
  const apply=manager.start({
    async runtimeTarget(){return {active:null,pending:{
      id:"activation",version_id:"candidate",version:{
        id:"candidate",number:"2",kind:"validated",settings:values,base_version:"baseline",restored_from:null,
        created_at:now,request_id:"request",
      },
      mode:"runtime_rebuild",request_id:"request",requested_at:now,api_ack_at:null,worker_ack_at:now,completed_at:null,
      requesting_api:manager.instance,api_instance:null,
    }};},
    async acknowledge(){stages.push("acknowledged");},
  });
  try {
    await setImmediate();
    assert.equal(manager.effective().version_id,"candidate");
    await manager.service!.details(100001);
    assert.deepEqual(stages,["old started","new request"]);
    finishOld();
    await Promise.all([old,apply]);
    assert.deepEqual(stages,["old started","new request","old finished","old closed","acknowledged"]);
  } finally {finishOld();await manager.close();}
});
