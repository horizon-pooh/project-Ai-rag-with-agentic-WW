import Fastify from "fastify";
import {randomUUID} from "node:crypto";
import {toolApiPlugin} from "./http/tool-api.routes.js";
import {routeNotFound} from "./http/not-found.js";
import {createSearchRuntime,type SearchRuntimeOptions} from "./runtime/search-runtime.js";
import {DEFAULT_SEARCH_DEADLINE_MS} from "./runtime/search-deadline.js";
import {TOOL_AJV_OPTIONS} from "./validation/tool-search.validation.js";

export interface AppOptions extends SearchRuntimeOptions {
  logger?:boolean;
  searchDeadlineMs?:number;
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
 app.addHook("onReady",()=>runtime.check());
 app.addHook("onClose",()=>runtime.close());
 app.addHook("onRequest",async(request,reply)=>{reply.header("x-request-id",request.id);});
 app.setNotFoundHandler(routeNotFound);
 if(runtime.api && runtime.service)
  app.register(toolApiPlugin,{prefix:"/api",config:runtime.api,service:runtime.service,deadlineMs});
 app.get("/health",async()=>({status:"ok",service:"search-system"}));
 return app;
}
