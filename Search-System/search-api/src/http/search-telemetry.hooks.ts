import type {FastifyInstance,FastifyReply,FastifyRequest} from "fastify";
import {searchOutcomes,type RequestSummary,type ResponseSummary,type SearchOutcome,type SearchRoute,type SearchSource,type SearchTelemetry} from "../../../shared/src/runtime/search-telemetry.js";
import {createSearchTrace,type SearchTraceCapture} from "../../../shared/src/runtime/search-trace.js";

type TelemetryContext={
  route:SearchRoute;
  requestSummary:RequestSummary|null;
  responseSummary:ResponseSummary|null;
  outcome:SearchOutcome;
  responseStatus:number|null;
  disconnect:()=>void;
  trace?:SearchTraceCapture;
};

const record=(value:unknown):Record<string,unknown>=>
  value && typeof value==="object" && !Array.isArray(value)?value as Record<string,unknown>:{};
const containsText=(value:unknown)=>typeof value==="string" && value.length>0;
const count=(value:unknown,max:number)=>Array.isArray(value)?Math.min(value.length,max):0;
const outcomes:ReadonlySet<unknown>=new Set(searchOutcomes);

function requestSummary(body:unknown):RequestSummary {
  const query=record(body),filters=record(query.filters);
  return {
    capture:"redacted",has_query:containsText(query.query),has_semantic_query:containsText(query.semantic_query),
    has_exact:query.exact!==undefined,
    category_id_count:count(filters.category_ids,20),brand_count:count(filters.brand_queries,20),
    feature_count:count(filters.feature_ids_all,20)+count(filters.feature_queries_all,20),spec_count:count(filters.specs,20),
    has_price:filters.price!==undefined,
  };
}

function responseSummary(payload:Record<string,unknown>):ResponseSummary {
  const summary:ResponseSummary={capture:"redacted"};
  if(typeof payload.semantic_available==="boolean")summary.semantic_available=payload.semantic_available;
  const returned=record(payload.meta).returned_count;
  if(typeof returned==="number" && Number.isInteger(returned) && returned>=0 && returned<=100)summary.returned_count=returned;
  if(Array.isArray(payload.issues))summary.issue_count=count(payload.issues,100);
  else if(Array.isArray(payload.clarifications))summary.issue_count=count(payload.clarifications,100);
  return summary;
}

/** Register after auth. Store route IDs and summaries, never URL/body/header text. */
export function registerSearchTelemetry(app:FastifyInstance,telemetry:SearchTelemetry,source:SearchSource="public") {
  const contexts=new WeakMap<FastifyRequest,TelemetryContext>();
  function complete(request:FastifyRequest,reply:FastifyReply,disconnected:boolean){
    const context=contexts.get(request);
    if(!context)return;
    contexts.delete(request);
    reply.raw.removeListener("close",context.disconnect);
    const status=disconnected?499:reply.statusCode;
    const sameResponse=!disconnected && context.responseStatus===status;
    telemetry.record({
      request_id:request.id,source,route:context.route,http_status:status,finished_at:new Date().toISOString(),
      duration_ms:Math.min(3_600_000,Math.max(0,Math.round(reply.elapsedTime||0))),
      outcome:disconnected?"client_disconnected":sameResponse?context.outcome:"other",
      request_summary:context.requestSummary,response_summary:sameResponse?context.responseSummary:null,
      trace:context.trace?.finish(),
    });
  }
  app.addHook("onRequest",async(request,reply)=>{
    const {telemetryRoute}=request.routeOptions.config as {telemetryRoute?:SearchRoute};
    if(!telemetryRoute)return;
    const disconnect=()=>{
      if(!reply.raw.writableFinished)complete(request,reply,true);
    };
    contexts.set(request,{
      route:telemetryRoute,requestSummary:null,responseSummary:null,outcome:"other",responseStatus:null,disconnect,
    });
    reply.raw.once("close",disconnect);
  });
  app.addHook("preHandler",async request=>{
    const context=contexts.get(request);
    if(context?.route==="search"){
      context.requestSummary=requestSummary(request.body);
      context.trace=createSearchTrace();
    }
  });
  app.addHook("preSerialization",async(request,reply,payload)=>{
    const context=contexts.get(request);
    if(context){
      const value=record(payload);
      context.responseStatus=reply.statusCode;
      context.outcome=outcomes.has(value.status)?value.status as SearchOutcome:"other";
      context.responseSummary=responseSummary(value);
    }
    return payload;
  });
  app.addHook("onResponse",async(request,reply)=>{complete(request,reply,false);});
  return (request:FastifyRequest)=>contexts.get(request)?.trace;
}
