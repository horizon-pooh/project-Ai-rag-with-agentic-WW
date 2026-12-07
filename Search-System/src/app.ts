import Fastify from "fastify";
import {randomUUID} from "node:crypto";
import {toolApiPlugin} from "./http/tool-api.routes.js";
import {routeNotFound} from "./http/not-found.js";
import {createSearchRuntime,type SearchRuntimeOptions} from "./runtime/search-runtime.js";
import {DEFAULT_SEARCH_DEADLINE_MS} from "./runtime/search-deadline.js";
import {TOOL_AJV_OPTIONS} from "./validation/tool-search.validation.js";
import {readConsoleDatabaseConfig} from "./config/console-database.config.js";
import {readConsoleAuthConfig} from "./config/console-auth.config.js";
import {createConsoleDatabase} from "./database/console-postgres.js";
import {createConsoleAuthStore} from "./repositories/console-auth.repository.js";
import {consoleAuthPlugin,type ConsoleAuthOptions} from "./http/console-auth.routes.js";

export interface AppOptions extends SearchRuntimeOptions {
  logger?:boolean;
  searchDeadlineMs?:number;
  consoleAuth?:ConsoleAuthOptions|null;
}
export function buildApp(options:AppOptions={}) {
 const deadlineMs=options.searchDeadlineMs??DEFAULT_SEARCH_DEADLINE_MS;
 if(!Number.isInteger(deadlineMs) || deadlineMs<1 || deadlineMs>DEFAULT_SEARCH_DEADLINE_MS)
  throw new RangeError("Invalid search execution deadline");
 const app=Fastify({logger:options.logger===false?false:{redact:["req.headers.authorization","req.headers.cookie"],
   serializers:{req(request){return {method:request.method};}}},
  ajv:{customOptions:TOOL_AJV_OPTIONS},bodyLimit:64*1024,exposeHeadRoutes:false,
  requestIdHeader:false,genReqId:()=>randomUUID(),requestTimeout:20000,connectionTimeout:15000});
 const runtime=createSearchRuntime(options,process.env,code=>app.log.error({code},"Idle database connection failed"));
 const consoleDbConfig=options.consoleAuth===undefined?readConsoleDatabaseConfig(process.env):null;
 const consoleConfig=consoleDbConfig?readConsoleAuthConfig(process.env):null;
 const consoleDb=consoleDbConfig?createConsoleDatabase(consoleDbConfig,code=>app.log.error({code},"Idle Console database connection failed")):null;
 const consoleAuth=options.consoleAuth??(consoleDb && consoleConfig?
  {config:consoleConfig,store:createConsoleAuthStore(consoleDb.pool)}:null);
 app.addHook("onReady",async()=>{
  await runtime.check();
  if(consoleDb){
   await consoleDb.check();
   const result=await consoleDb.pool.query<{installed:boolean}>(`SELECT to_regclass('search_console.admin_users') IS NOT NULL
     AND to_regclass('search_console.admin_sessions') IS NOT NULL
     AND to_regclass('search_console.admin_auth_audit') IS NOT NULL AS installed`);
   if(!result.rows[0]?.installed)throw new Error("Apply Console auth migrations before starting Console");
  }
 });
 app.addHook("onClose",async()=>{
  try {await runtime.close();} finally {await consoleDb?.close();}
 });
 app.addHook("onRequest",async(request,reply)=>{reply.header("x-request-id",request.id);});
 app.setNotFoundHandler(routeNotFound);
 if(runtime.api && runtime.service)
  app.register(toolApiPlugin,{prefix:"/api",config:runtime.api,service:runtime.service,deadlineMs});
 if(consoleAuth)app.register(consoleAuthPlugin,{prefix:"/admin/api/v1",...consoleAuth});
 app.get("/health",async()=>({status:"ok",service:"search-system"}));
 return app;
}
