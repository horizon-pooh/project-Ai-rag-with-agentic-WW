import {randomUUID} from "node:crypto";
import {diffConfiguration,type ConfigurationValues} from "../config/console-configuration.js";
import type {ConsoleConfigurationRepository} from "../repositories/console-configuration.repository.js";
import type {ConsoleCatalogReader} from "../repositories/console-catalog.repository.js";
import type {ToolApiService} from "../../../shared/src/services/tool-api.service.js";
import type {createSearchRuntime} from "../../../shared/src/runtime/search-runtime.js";

type Runtime=ReturnType<typeof createSearchRuntime>;
type ConfigurationControl=Pick<ConsoleConfigurationRepository,"runtimeTarget"|"acknowledge">;
type Generation={runtime:Runtime;search:Runtime["initial"];values:ConfigurationValues;version:string|null;
  borrowers:number;drained?:()=>void};

export function manageSearchConfiguration(initial:Runtime,build:(values:ConfigurationValues)=>Runtime,
  onError:(error:unknown)=>void) {
  const instance=randomUUID();
  let current:Generation={runtime:initial,search:initial.initial,values:initial.configuration.values,version:null,borrowers:0};
  let eligibleRestart:string|null=null,ready=true,serving=false,closed=false;
  let timer:ReturnType<typeof setTimeout>|undefined,polling:Promise<void>|undefined;

  async function borrow<T>(task:(generation:Generation)=>Promise<T>) {
    if(!ready)throw Object.assign(new Error("Configuration has not been loaded"),{code:"CONFIGURATION_NOT_READY"});
    const generation=current;
    generation.borrowers++;
    try {return await task(generation);}
    finally {if(--generation.borrowers===0)generation.drained?.();}
  }

  async function adopt(version:string,values:ConfigurationValues) {
    if(!diffConfiguration(current.values,values).length){
      await current.runtime.checkCatalog?.();
      current.version=version;
      return;
    }
    const previous=current;
    const replacePool=previous.values.catalog_pool_max!==values.catalog_pool_max;
    if(replacePool && serving){
      ready=false;
      throw Object.assign(new Error("API must restart to change the catalog pool"),{code:"CONFIGURATION_RESTART_REQUIRED"});
    }
    const runtime=replacePool?build(values):previous.runtime;
    let search:Generation["search"];
    try {
      await runtime.checkCatalog?.();
      search=replacePool?runtime.initial:runtime.rebuildCache(values);
    } catch(error) {
      if(replacePool)await runtime.close();
      throw error;
    }
    current={runtime,search,values,version,borrowers:0};
    ready=serving=true;
    // A request owns its generation through completion, even if the HTTP client timed out.
    if(previous.borrowers)await new Promise<void>(resolve=>{previous.drained=resolve;});
    try {await previous.search.close();}
    finally {if(replacePool)await previous.runtime.close();}
  }

  async function refresh(repository:ConfigurationControl,boot:boolean) {
    const {active,pending}=await repository.runtimeTarget();
    if(boot && pending?.mode==="controlled_restart" && pending.requesting_api!==instance)eligibleRestart=pending.id;
    if(pending && (current.version===pending.version.id || pending.mode==="runtime_rebuild" || pending.id===eligibleRestart)){
      try {
        if(current.version!==pending.version.id)await adopt(pending.version.id,pending.version.settings);
        ready=serving=true;
      } catch(error) {
        // A restarted API stays unready until it can verify the requested pool.
        if(pending.id===eligibleRestart)throw error;
        onError(error);
        // Once serving, keep the known-good generation until a retry succeeds.
        if(ready)return;
      }
      if(current.version===pending.version.id){
        if(pending.api_instance!==instance || pending.worker_ack_at)await repository.acknowledge(pending.id,instance);
        return;
      }
    }
    if(active?.kind==="validated" && current.version!==active.id)await adopt(active.id,active.settings);
    if(active?.kind==="baseline" && !diffConfiguration(current.values,active.settings).length)current.version=active.id;
    ready=serving=true;
  }

  const service:ToolApiService={
    search:(...args)=>borrow(generation=>generation.search.service!.search(...args)),
    details:(...args)=>borrow(generation=>generation.search.service!.details(...args)),
  };
  const reader:ConsoleCatalogReader={
    reviewProductEmbeddings:(...args)=>borrow(generation=>generation.runtime.catalogReader!.reviewProductEmbeddings(...args)),
    projectEmbeddingCandidates:(...args)=>borrow(generation=>generation.runtime.catalogReader!.projectEmbeddingCandidates(...args)),
    embeddingBatchOptions:()=>borrow(generation=>generation.runtime.catalogReader!.embeddingBatchOptions()),
    productReadiness:(...args)=>borrow(generation=>generation.runtime.catalogReader!.productReadiness(...args)),
    products:(...args)=>borrow(generation=>generation.runtime.catalogReader!.products(...args)),
    product:(...args)=>borrow(generation=>generation.runtime.catalogReader!.product(...args)),
    categories:(...args)=>borrow(generation=>generation.runtime.catalogReader!.categories(...args)),
    category:(...args)=>borrow(generation=>generation.runtime.catalogReader!.category(...args)),
    document:(...args)=>borrow(generation=>generation.runtime.catalogReader!.document(...args)),
    embedding:(...args)=>borrow(generation=>generation.runtime.catalogReader!.embedding(...args)),
  };
  return {
    instance,
    service:initial.service?service:null,
    catalogReader:initial.catalogReader?reader:undefined,
    checkCatalog:initial.checkCatalog?()=>borrow(generation=>generation.runtime.checkCatalog!()):undefined,
    ready:()=>ready,
    effective:()=>({...current.runtime.configuration,values:current.values,version_id:current.version}),
    start(repository:ConfigurationControl) {
      if(!initial.canActivate)return;
      ready=false;
      function run(boot:boolean):Promise<void> {
        return polling=refresh(repository,boot).catch(onError).finally(()=>{
          if(!closed){timer=setTimeout(()=>void run(false),1_000);timer.unref();}
        });
      }
      return run(true);
    },
    async close(){
      closed=true;
      clearTimeout(timer);
      await polling;
      try {await current.search.close();}
      finally {await current.runtime.close();}
    },
  };
}
