import {ConsoleAuthError,consoleApiPrefix} from "../auth/console-auth-api.ts";

export type JsonObject=Record<string,unknown>;
export const record=(value:unknown):value is JsonObject=>typeof value==="object" && value!==null && !Array.isArray(value);
export const timestamp=(value:unknown):value is string=>typeof value==="string" && Number.isFinite(Date.parse(value));
export const count=(value:unknown):value is number=>typeof value==="number" && Number.isSafeInteger(value) && value>=0;
export const oneOf=<T extends string>(value:unknown,choices:readonly T[]):value is T=>
  choices.some(choice=>choice===value);
export const consoleEventsUrl=`${consoleApiPrefix}/events`;

export function readMonitoring(fetcher:typeof fetch,path:string,signal:AbortSignal):Promise<JsonObject>;
export function readMonitoring(fetcher:typeof fetch,path:string,signal:AbortSignal,allowMissing:true):Promise<JsonObject|null>;
export async function readMonitoring(fetcher:typeof fetch,path:string,signal:AbortSignal,allowMissing=false) {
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
  if(allowMissing && response.status===404 && value.status==="not_found")return null;
  if(response.status!==200 || value.status!=="ok")throw new Error("Monitoring unavailable");
  return value;
}
