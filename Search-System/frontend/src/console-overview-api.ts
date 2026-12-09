import {ConsoleAuthError,consoleApiPrefix} from "./console-auth-api.ts";

type JsonObject=Record<string,unknown>;
const record=(value:unknown):value is JsonObject=>typeof value==="object" && value!==null && !Array.isArray(value);
const timestamp=(value:unknown):value is string=>typeof value==="string" && Number.isFinite(Date.parse(value));
const count=(value:unknown):value is number=>typeof value==="number" && Number.isSafeInteger(value) && value>=0;
const oneOf=<T extends string>(value:unknown,choices:readonly T[]):value is T=>
  choices.some(choice=>choice===value);
const dependencyStatuses=["disabled","checking","ready","unavailable"] as const;
const dependencyReasons=["identity_invalid","schema_unavailable","check_failed"] as const;

function dependency(value:unknown) {
  if(!record(value) || !oneOf(value.status,dependencyStatuses) ||
    !(value.checked_at===null || timestamp(value.checked_at)) ||
    !(value.reason===undefined || oneOf(value.reason,dependencyReasons)))throw new Error("Invalid dependency status");
  return {status:value.status,checkedAt:value.checked_at,reason:value.reason};
}

function status(value:JsonObject) {
  const {readiness,stream}=value;
  if(!record(readiness) || !record(readiness.dependencies) ||
    !oneOf(readiness.status,["ready","degraded","checking"]) ||
    !record(stream) || stream.scope!=="process" || !oneOf(stream.status,["available","busy","disabled"]))
    throw new Error("Invalid monitoring status");
  return {
    readiness:readiness.status,
    dependencies:{
      catalog:dependency(readiness.dependencies.catalog),
      console:dependency(readiness.dependencies.console),
      embedding:dependency(readiness.dependencies.embedding),
    },
    stream:stream.status,
  };
}

const WINDOW_MINUTES=60;
const MINUTE=60_000;
const CHART_BUCKET_MINUTES=5;
function metrics(value:JsonObject) {
  const {window,totals,latency,by_status_class,series}=value;
  if(!record(window) || window.minutes!==WINDOW_MINUTES || !timestamp(window.from) || !timestamp(window.to) ||
    !record(totals) || !count(totals.requests) ||
    !Array.isArray(by_status_class) || by_status_class.length!==6 || !count(by_status_class[5]) ||
    !record(latency) || !Array.isArray(latency.buckets) || !Array.isArray(series) || series.length>WINDOW_MINUTES)
    throw new Error("Invalid search metrics");

  const from=Date.parse(window.from),to=Date.parse(window.to);
  if(from%MINUTE!==0 || to<from+(WINDOW_MINUTES-1)*MINUTE || to>=from+WINDOW_MINUTES*MINUTE)
    throw new Error("Invalid metrics window");

  let p95:{fromMs:number;toMs:number|null}|null=null;
  if(totals.requests>0) {
    const index=latency.p95_bucket;
    if(!count(index))throw new Error("Missing p95 bucket");
    const bucket:unknown=latency.buckets[index];
    if(!record(bucket) || !count(bucket.from_ms) ||
      !(bucket.to_ms===null || (count(bucket.to_ms) && bucket.to_ms>bucket.from_ms)))
      throw new Error("Invalid p95 bucket");
    p95={fromMs:bucket.from_ms,toMs:bucket.to_ms};
  } else if(latency.p95_bucket!==null)throw new Error("Unexpected p95 bucket");

  const activity=Array.from({length:WINDOW_MINUTES/CHART_BUCKET_MINUTES},(_,index)=>({
    start:new Date(from+index*CHART_BUCKET_MINUTES*MINUTE).toISOString(),requests:0,
  }));
  let previous=-Infinity;
  for(const row of series) {
    if(!record(row) || !timestamp(row.minute) || !count(row.requests))throw new Error("Invalid activity data");
    const minute=Date.parse(row.minute);
    if(minute<=previous || minute<from || minute>to || minute%MINUTE!==0)throw new Error("Invalid activity minute");
    previous=minute;
    activity[Math.floor((minute-from)/(MINUTE*CHART_BUCKET_MINUTES))]!.requests+=row.requests;
  }
  if(activity.reduce((sum,bucket)=>sum+bucket.requests,0)!==totals.requests || by_status_class[5]>totals.requests)
    throw new Error("Inconsistent metrics totals");
  return {
    from:window.from,to:window.to,requests:totals.requests,serverErrors:by_status_class[5],
    p95,activity,
  };
}

export type OverviewStatus=ReturnType<typeof status>;
export type OverviewMetrics=ReturnType<typeof metrics>;
export type OverviewDependency=ReturnType<typeof dependency>;
export const overviewEventsUrl=`${consoleApiPrefix}/events`;

export function createConsoleOverviewApi(fetcher:typeof fetch=fetch) {
  async function read(path:string,signal:AbortSignal) {
    const response=await fetcher(`${consoleApiPrefix}/${path}`,{
      headers:{accept:"application/json"},credentials:"same-origin",cache:"no-store",redirect:"error",
      signal:AbortSignal.any([signal,AbortSignal.timeout(10_000)]),
    });
    if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))
      throw new Error("Unexpected monitoring response");
    const value:unknown=await response.json();
    if(!record(value) || value.version!=="1" || typeof value.request_id!=="string")
      throw new Error("Invalid monitoring response");
    if(response.status===401 && value.status==="unauthorized")throw new ConsoleAuthError("unauthorized");
    if(response.status!==200 || value.status!=="ok")throw new Error("Monitoring unavailable");
    return value;
  }
  return {
    async status(signal:AbortSignal){return status(await read("status",signal));},
    async metrics(signal:AbortSignal){return metrics(await read(`metrics?minutes=${WINDOW_MINUTES}`,signal));},
  };
}
