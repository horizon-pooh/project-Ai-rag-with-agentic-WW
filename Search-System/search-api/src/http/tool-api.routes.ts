import {createHash,timingSafeEqual} from "node:crypto";
import type {FastifyPluginAsync} from "fastify";
import type {ToolApiConfig} from "../../../shared/src/config/tool-api.config.js";
import type {ToolApiService} from "../../../shared/src/services/tool-api.service.js";
import {CatalogDataError} from "../../../shared/src/types/catalog-read.types.js";
import {detailsResponseSchema,httpErrorSchema,validDetailsResponse} from "../../../shared/src/schemas/tool-http.schema.js";
import {routeNotFound} from "../../../shared/src/http/not-found.js";
import {executeSearchRequest} from "./search-execution.js";
import {registerSearchTelemetry} from "./search-telemetry.hooks.js";
import type {SearchTelemetry} from "../../../shared/src/runtime/search-telemetry.js";
import {searchHttpError,searchPostHandler,searchPostSchema} from "./search-post.js";

const emptyQuery={type:"object",additionalProperties:false,properties:{}};
export const toolApiPlugin:FastifyPluginAsync<{
 config:ToolApiConfig;service:ToolApiService;deadlineMs:number;telemetry?:SearchTelemetry;
}>=async(app,{config,service,deadlineMs,telemetry})=>{
 const digest=createHash("sha256").update(config.token).digest();
 app.addHook("onRequest",async(request,reply)=>{
  reply.header("cache-control","no-store");
  const header=request.headers.authorization;
  const duplicates=request.raw.rawHeaders.filter((_,i)=>i%2===0 && request.raw.rawHeaders[i]!.toLowerCase()==="authorization").length;
  const match=typeof header==="string" && header.length<=140 ? /^Bearer ([A-Za-z0-9_-]{43,128})$/i.exec(header):null;
  if(duplicates>1 || !match || !timingSafeEqual(digest,createHash("sha256").update(match[1]!).digest()))
   return reply.code(401).header("www-authenticate","Bearer").send({version:"1",request_id:request.id,status:"unauthorized",
    issues:[{path:"/headers/authorization",code:"unauthorized",message:"A valid caller Bearer token is required"}]});
 });
 const capture=telemetry?registerSearchTelemetry(app,telemetry):undefined;
 app.setErrorHandler(searchHttpError);
 // Let unknown /api paths use this same auth hook before returning the v1 404.
 app.setNotFoundHandler(routeNotFound);
 app.post("/search",{config:{telemetryRoute:"search"},schema:searchPostSchema},searchPostHandler(service,deadlineMs,capture));
 app.get<{Params:{article_id:string}}>("/products/:article_id",{config:{telemetryRoute:"details"},schema:{
   params:{type:"object",additionalProperties:false,required:["article_id"],properties:{article_id:{type:"string",pattern:"^1[0-9]{5}$"}}},querystring:emptyQuery,
   response:{200:detailsResponseSchema,400:httpErrorSchema,401:httpErrorSchema,404:httpErrorSchema,503:httpErrorSchema}}},async(request,reply)=>{
  const response=await executeSearchRequest(reply,deadlineMs,async execution=>{
   const details=await service.details(Number(request.params.article_id),execution);
   if(!details)return null;
   const result={version:"1" as const,request_id:request.id,status:"ok" as const,details};
   if(!validDetailsResponse(result))throw new CatalogDataError();
   return result;
  });
  if(response===undefined)return;
  if(response===null)return reply.code(404).send({version:"1",request_id:request.id,status:"not_found",
     issues:[{path:"/params/article_id",code:"product_not_found",message:"Published product not found"}]});
  return reply.send(response);
 });
};
