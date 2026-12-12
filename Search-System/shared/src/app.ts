import Fastify from "fastify";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {toolApiPlugin} from "../../search-api/src/http/tool-api.routes.js";
import {routeNotFound} from "./http/not-found.js";
import {createSearchRuntime,type SearchRuntimeOptions} from "./runtime/search-runtime.js";
import {DEFAULT_SEARCH_DEADLINE_MS} from "./runtime/search-deadline.js";
import {TOOL_AJV_OPTIONS} from "./validation/tool-search.validation.js";
import {readConsoleDatabaseConfig,readSearchTelemetryDatabaseConfig} from "../../console-api/src/config/console-database.config.js";
import {readConsoleAuthConfig} from "../../console-api/src/config/console-auth.config.js";
import {checkConsoleAuthDatabase,createConsoleDatabase} from "./database/console-postgres.js";
import {createConsoleAuthStore} from "../../console-api/src/repositories/console-auth.repository.js";
import {consoleAuthPlugin,type ConsoleAuthOptions} from "../../console-api/src/http/console-auth.routes.js";
import {createDependencyProbe,type DependencyProbe} from "./runtime/dependency-readiness.js";
import {createSearchTelemetry,type SearchTelemetryWriter} from "./runtime/search-telemetry.js";
import {createSearchTelemetryWriter} from "./repositories/search-telemetry.repository.js";
import {createConsoleTelemetryReader} from "../../console-api/src/repositories/console-telemetry.repository.js";
import {createTelemetryStream} from "./runtime/telemetry-stream.js";
import {databaseErrorCode} from "./database/postgres.js";
import type {ConsoleCatalogReader} from "../../console-api/src/repositories/console-catalog.repository.js";
import {createConsoleJobs} from "../../console-api/src/repositories/console-jobs.repository.js";
import {createDemoCatalogWriter} from "../../console-api/src/config/demo-catalog-writer.config.js";
import {createPriceSyncRepository} from "../../console-api/src/repositories/console-price-sync.repository.js";
import {createDocumentTransformRepository} from "../../console-api/src/repositories/console-document-transform.repository.js";
import {createConsoleAliasRepository} from "../../console-api/src/repositories/console-aliases.repository.js";
import {createConsoleConfiguration} from "../../console-api/src/repositories/console-configuration.repository.js";
import {manageSearchConfiguration} from "../../console-api/src/runtime/console-configuration-runtime.js";
import {readWorkerHeartbeat} from "../../console-api/src/repositories/console-worker-heartbeat.repository.js";
import {consoleWebBuildPath,consoleWebPlugin} from "../../console-api/src/http/console-web.routes.js";

export interface AppOptions extends SearchRuntimeOptions {
  logger?:boolean;
  searchDeadlineMs?:number;
  consoleAuth?:ConsoleAuthOptions|null;
  modelProbe?:DependencyProbe;
  readinessNow?:()=>number;
  telemetryWriter?:SearchTelemetryWriter;
  consoleCatalog?:ConsoleCatalogReader;
  consoleWebDirectory?:string;
}
export function buildApp(options:AppOptions={}) {
 const deadlineMs=options.searchDeadlineMs??DEFAULT_SEARCH_DEADLINE_MS;
 if(!Number.isInteger(deadlineMs) || deadlineMs<1 || deadlineMs>DEFAULT_SEARCH_DEADLINE_MS)
  throw new RangeError("Invalid search execution deadline");
  const env={...process.env};
  const trustLocalProxy=env.CONSOLE_LOCAL_PROXY_ENABLED==="true" && env.HOST==="127.0.0.1" && env.PORT==="3191";
  const app=Fastify({logger:options.logger===false?false:{redact:["req.headers.authorization","req.headers.cookie"],
   serializers:{req(request){return {method:request.method};}}},
  ajv:{customOptions:TOOL_AJV_OPTIONS},bodyLimit:64*1024,exposeHeadRoutes:false,
   trustProxy:trustLocalProxy?(address,hop)=>address==="127.0.0.1" && hop===0:false,
   requestIdHeader:false,genReqId:()=>randomUUID(),requestTimeout:20000,connectionTimeout:15000});
  const idleError=(code:string)=>app.log.error({code},"Idle database connection failed");
  const runtime=createSearchRuntime(options,env,idleError);
  const configured=manageSearchConfiguration(runtime,values=>createSearchRuntime(options,{...env,
    SEARCH_DATABASE_POOL_MAX:String(values.catalog_pool_max),SEARCH_QUERY_CACHE_TTL_MS:String(values.query_cache_ttl_ms),
    SEARCH_QUERY_CACHE_MAX_ENTRIES:String(values.query_cache_max_entries),
  },idleError),error=>app.log.warn({code:databaseErrorCode(error)},"Configuration runtime could not synchronize"));
 const consoleDbConfig=options.consoleAuth===undefined?readConsoleDatabaseConfig(process.env):null;
 const consoleConfig=consoleDbConfig?readConsoleAuthConfig(process.env):null;
  const consoleDb=consoleDbConfig?createConsoleDatabase(consoleDbConfig,code=>app.log.error({code},"Idle Console database connection failed")):null;
  const configuration=consoleDb?createConsoleConfiguration(consoleDb,()=>configured.effective().values):undefined;
  const consoleAuth=options.consoleAuth??(consoleDb && consoleConfig?
    {config:consoleConfig,store:createConsoleAuthStore(consoleDb)}:null);
  const priceSyncPool=consoleAuth?
    createDemoCatalogWriter("priceSync",process.env,code=>app.log.error({code},"Idle price sync database connection failed")):null;
   const projectDocuments=env.CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED==="true";
   const documentBatches=projectDocuments && env.CONSOLE_DOCUMENT_BATCH_ENABLED==="true";
   if(consoleAuth && projectDocuments && env.CONSOLE_DOCUMENT_TRANSFORM_DEMO_ENABLED==="true")
     throw new Error("Choose either project or demo document transformation");
   const documentTransformPool=consoleAuth?
     createDemoCatalogWriter(projectDocuments?"projectDocuments":"documentTransform",env,
       code=>app.log.error({code},"Idle transform database connection failed")):null;
  const aliasesPool=consoleAuth?
    createDemoCatalogWriter("aliases",process.env,code=>app.log.error({code},"Idle aliases database connection failed")):null;
 const telemetryStream=consoleAuth && runtime.api && (options.telemetryWriter || consoleDb)?createTelemetryStream():undefined;
  const telemetryReader=consoleDb?createConsoleTelemetryReader(consoleDb):undefined;
  const telemetryConfig=runtime.api && !consoleAuth?readSearchTelemetryDatabaseConfig(env):null;
  const telemetryDb=telemetryConfig?createConsoleDatabase(telemetryConfig,idleError,"telemetry"):null;
  const injectedWriter=options.telemetryWriter;
  const writerDb=telemetryDb??consoleDb;
 const writeTelemetry:SearchTelemetryWriter|undefined=injectedWriter?async batch=>{
   await injectedWriter(batch);
   telemetryStream?.publish(batch);
  }:writerDb?createSearchTelemetryWriter(writerDb,telemetryStream?.publish):undefined;
 const telemetry=runtime.api && writeTelemetry?createSearchTelemetry(writeTelemetry,
  error=>app.log.warn({code:databaseErrorCode(error)},"Search telemetry batch discarded")):undefined;
 const probes=new AbortController();
  const catalog=createDependencyProbe(configured.checkCatalog,probes.signal,5_000,options.readinessNow);
 const consoleDatabase=createDependencyProbe(consoleDb?()=>checkConsoleAuthDatabase(consoleDb):undefined,probes.signal,5_000,options.readinessNow);
  const embedding=createDependencyProbe(options.modelProbe??runtime.checkModel,probes.signal,15_000,options.readinessNow);
  const worker=createDependencyProbe(consoleDb?()=>readWorkerHeartbeat(consoleDb):undefined,probes.signal,5_000,options.readinessNow,state=>state);
  const publicSearchUrl=consoleAuth && env.CONSOLE_TAILSCALE_HTTP_ENABLED==="true"?new URL("/ready",consoleAuth.config.origin):null;
  if(publicSearchUrl)publicSearchUrl.port="3100";
  const search=createDependencyProbe(publicSearchUrl?async signal=>{
    const options={redirect:"error" as const,signal:AbortSignal.any([signal,AbortSignal.timeout(2_000)])};
    let response=await fetch(publicSearchUrl,options);
    if(response.status===503){
      await response.body?.cancel();
      await delay(200,undefined,{signal:options.signal});
      response=await fetch(publicSearchUrl,options);
    }
    const body=await response.json();
    if(!response.ok || body?.status!=="ready" || body?.service!=="search-system")throw new Error("Public Search unavailable");
  }:undefined,probes.signal,5_000,options.readinessNow);
  app.addHook("onReady",async()=>{
    await runtime.checkInjectedDatabase();
    if(configuration)await configured.start(configuration);
  });
 app.addHook("onClose",async()=>{
  probes.abort();
  try {await telemetry?.close();}
   finally {
     try {await configured.close();}
     finally {await Promise.all([consoleDb?.close(),telemetryDb?.close(),priceSyncPool?.end(),documentTransformPool?.end(),aliasesPool?.end()]);}
   }
 });
 app.addHook("onRequest",async(request,reply)=>{reply.header("x-request-id",request.id);});
 app.setNotFoundHandler(routeNotFound);
  if(runtime.api && configured.service)
   app.register(toolApiPlugin,{prefix:"/api",config:runtime.api,service:configured.service,deadlineMs,telemetry});
   if(consoleAuth)app.register(consoleAuthPlugin,{prefix:"/admin/api/v1",...consoleAuth,telemetryReader,telemetryStream,
     jobs:consoleDb?createConsoleJobs(consoleDb):undefined,
     priceSync:priceSyncPool?createPriceSyncRepository(priceSyncPool):undefined,
     documentTransform:documentTransformPool?createDocumentTransformRepository(documentTransformPool,projectDocuments?"project":"demo"):undefined,
     documentBatches,
      aliases:aliasesPool?createConsoleAliasRepository(aliasesPool):undefined,
      configuration:configuration?{
        repository:configuration,runtime:configured.effective,instance:configured.instance,canActivate:runtime.canActivate,
      }:undefined,
      catalogInspection:{reader:options.consoleCatalog??configured.catalogReader,deadlineMs,
       selectedEmbeddingEnabled:env.CONSOLE_EMBEDDING_ENABLED==="true"},
    playground:{service:configured.service,deadlineMs,telemetry},
    readiness:()=>({catalog:catalog(),console:consoleDatabase(),embedding:embedding(),
      ...(consoleDb?{worker:worker()}:{}),...(publicSearchUrl?{search:search()}:{} )})});
   if(consoleAuth && (options.consoleWebDirectory || env.CONSOLE_WEB_ENABLED==="true"))
    app.register(consoleWebPlugin,{prefix:"/console",directory:options.consoleWebDirectory??consoleWebBuildPath});
 app.get("/health",async()=>({status:"ok",service:"search-system"}));
 app.get("/ready",async(_request,reply)=>{
   const ready=Boolean(runtime.api && configured.ready() && catalog().status==="ready");
  return reply.header("cache-control","no-store").code(ready?200:503)
    .send({status:ready?"ready":"not_ready",service:"search-system"});
 });
 return app;
}
