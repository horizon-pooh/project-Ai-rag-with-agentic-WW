import {count,oneOf,readMonitoring,record,timestamp} from "./console-monitoring-client.ts";

export const logRoutes=["search","details"] as const;
export const logOutcomes=["ok","no_matches","needs_clarification","not_found","invalid_request","constraint_conflict",
  "search_unavailable","client_disconnected","other"] as const;
const uuid=/^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;
export const requestIdPattern=uuid.source;
export const validRequestId=(value:unknown):value is string=>typeof value==="string" && uuid.test(value);
const cursorPattern=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z~[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const httpCode=/^[1-5][0-9]{2}$/;

export function logLocation(params:URLSearchParams) {
  const filters=new URLSearchParams();
  const requestId=params.get("request_id"),route=params.get("route"),outcome=params.get("outcome"),status=params.get("http_status");
  if(validRequestId(requestId))filters.set("request_id",requestId.toLowerCase());
  if(oneOf(route,logRoutes))filters.set("route",route);
  if(oneOf(outcome,logOutcomes))filters.set("outcome",outcome);
  if(status && httpCode.test(status))filters.set("http_status",status);
  const selected=params.get("event"),cursor=params.get("cursor");
  return {filters,selected:validRequestId(selected)?selected.toLowerCase():null,cursor:cursor && cursorPattern.test(cursor)?cursor:null};
}

function historyHref(path:"/logs"|"/requests",params:URLSearchParams,selected:string|null,cursor:string|null) {
  const query=new URLSearchParams(params);
  if(selected)query.set("event",selected);
  if(cursor)query.set("cursor",cursor);
  return query.size?`${path}?${query}`:path;
}
export const logHref=(params:URLSearchParams,selected:string|null,cursor:string|null)=>historyHref("/logs",params,selected,cursor);
export const requestHref=(params:URLSearchParams,selected:string|null,cursor:string|null)=>historyHref("/requests",params,selected,cursor);

function requestSummary(value:unknown) {
  if(value===null)return null;
  if(!record(value) || value.capture!=="redacted" || typeof value.has_query!=="boolean" ||
    typeof value.has_semantic_query!=="boolean" || typeof value.has_exact!=="boolean" ||
    !count(value.category_id_count) || !count(value.brand_count) || !count(value.feature_count) ||
    !count(value.spec_count) || typeof value.has_price!=="boolean")throw new Error("Invalid request summary");
  return {capture:value.capture,has_query:value.has_query,has_semantic_query:value.has_semantic_query,
    has_exact:value.has_exact,category_id_count:value.category_id_count,brand_count:value.brand_count,
    feature_count:value.feature_count,spec_count:value.spec_count,has_price:value.has_price};
}

function responseSummary(value:unknown) {
  if(value===null)return null;
  if(!record(value) || value.capture!=="redacted" ||
    !(value.semantic_available===undefined || typeof value.semantic_available==="boolean") ||
    !(value.returned_count===undefined || count(value.returned_count)) ||
    !(value.issue_count===undefined || count(value.issue_count)))throw new Error("Invalid response summary");
  return {capture:value.capture,semantic_available:value.semantic_available,
    returned_count:value.returned_count,issue_count:value.issue_count};
}

function logItem(value:unknown) {
  if(!record(value) || !validRequestId(value.request_id) || !timestamp(value.finished_at) || !oneOf(value.route,logRoutes) ||
    !count(value.http_status) || value.http_status<100 || value.http_status>599 ||
    !count(value.duration_ms) || !oneOf(value.outcome,logOutcomes))throw new Error("Invalid Search event");
  return {requestId:value.request_id,finishedAt:value.finished_at,route:value.route,httpStatus:value.http_status,
    source:oneOf(value.source,["public","playground"])?value.source:null,
    durationMs:value.duration_ms,outcome:value.outcome,incoming:requestSummary(value.request_summary),
    response:responseSummary(value.response_summary)};
}

export type LogItem=ReturnType<typeof logItem>;
export type LogRoute=LogItem["route"];
export type LogOutcome=LogItem["outcome"];

export function createConsoleLogsApi(fetcher:typeof fetch=fetch) {
  async function list(signal:AbortSignal,filters="",cursor:string|null=null,limit=20) {
    const query=logLocation(new URLSearchParams(filters)).filters;
    query.set("limit",String(limit));
    if(cursor)query.set("cursor",cursor);
    const page=await readMonitoring(fetcher,`logs?${query}`,signal);
    if(!Array.isArray(page.items) || page.items.length>limit ||
      !(page.next_cursor===null || (typeof page.next_cursor==="string" && cursorPattern.test(page.next_cursor))))
      throw new Error("Invalid Search event page");
    return {items:page.items.map(logItem),nextCursor:page.next_cursor};
  }
  return {
    list,
    async latest(signal:AbortSignal){return (await list(signal,"",null,1)).items[0]??null;},
    async detail(signal:AbortSignal,id:string) {
      if(!validRequestId(id))throw new Error("Invalid request ID");
      const response=await readMonitoring(fetcher,`logs/${id.toLowerCase()}`,signal,true);
      if(response===null)return null;
      const item=logItem(response.item);
      if(item.requestId!==id.toLowerCase())throw new Error("Uncorrelated Search event");
      return item;
    },
  };
}
