import {ConsoleAuthError,consoleApiPrefix} from "../auth/console-auth-api.ts";
import {aliasIdPattern,aliasScope,type AliasScope} from "./aliases-location.ts";
import {count,oneOf,readMonitoring,record,timestamp} from "../monitoring/console-monitoring-client.ts";

const text=(value:unknown):value is string=>typeof value==="string";
const uuid=(value:unknown):value is string=>text(value) && aliasIdPattern.test(value);
const version=(value:unknown):value is number=>count(value) && value>0 && value<=2_147_483_647;
const sameScope=(left:AliasScope,right:AliasScope)=>
  left.category_id===right.category_id && left.attribute_id===right.attribute_id;
export const validAliasLabel=(value:string)=>
  !!value.trim() && [...value].length<=120 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

function scope(value:unknown):AliasScope {
  if(record(value) && text(value.category_id) && (text(value.attribute_id) || value.attribute_id===null)){
    const result=aliasScope(value.category_id,value.attribute_id);
    if(result)return result;
  }
  throw new Error("Invalid alias scope");
}

function alias(value:unknown) {
  if(!record(value) || !uuid(value.id) || !text(value.label) || !text(value.normalized) ||
    typeof value.active!=="boolean" || !version(value.version) || !timestamp(value.updated_at) || value.origin!=="administrator")
    throw new Error("Invalid administrator alias");
  return {...scope(value),id:value.id,label:value.label,normalized:value.normalized,active:value.active,
    version:value.version,updatedAt:value.updated_at};
}

function legacy(value:unknown) {
  if(!record(value) || !text(value.label) || value.origin!=="legacy")throw new Error("Invalid legacy alias");
  return value.label;
}

function event(value:unknown) {
  if(!record(value) || !oneOf(value.operation,["create","edit","deactivate"] as const) || !version(value.version) ||
    !text(value.label) || !(value.previous_label===null || text(value.previous_label)) ||
    !uuid(value.actor_id) || !uuid(value.request_id) || !timestamp(value.created_at))throw new Error("Invalid alias event");
  return {operation:value.operation,version:value.version,label:value.label,previousLabel:value.previous_label,
    actorId:value.actor_id,requestId:value.request_id,createdAt:value.created_at};
}

export type ConsoleAlias=ReturnType<typeof alias>;
export class AliasActionError extends Error {
  readonly reason:"conflict"|"forbidden"|"rejected"|"missing"|"unavailable";
  constructor(reason:AliasActionError["reason"]){
    super(reason);
    this.reason=reason;
  }
}

export function createConsoleAliasesApi(fetcher:typeof fetch=fetch) {
  async function post(path:string,data:unknown,csrf:string,signal:AbortSignal,status:200|201) {
    const response=await fetcher(`${consoleApiPrefix}/aliases${path}`,{
      method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
      headers:{accept:"application/json","content-type":"application/json","x-csrf-token":csrf},
      body:JSON.stringify(data),signal:AbortSignal.any([signal,AbortSignal.timeout(10_000)]),
    });
    if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))throw new Error("Unexpected alias response");
    const body:unknown=await response.json();
    const requestId=response.headers.get("x-request-id");
    if(!record(body) || body.version!=="1" || !uuid(requestId) || body.request_id!==requestId)
      throw new Error("Uncorrelated alias response");
    if(response.status===401 && body.status==="unauthorized")throw new ConsoleAuthError("unauthorized");
    if(response.status===403 && body.status==="forbidden")throw new AliasActionError("forbidden");
    if(response.status===409 && body.status==="alias_conflict")throw new AliasActionError("conflict");
    if(response.status===400 && body.status==="invalid_request")throw new AliasActionError("rejected");
    if(response.status===404 && body.status==="not_found")throw new AliasActionError("missing");
    if(response.status===503 && body.status==="console_unavailable")throw new AliasActionError("unavailable");
    if(response.status!==status || body.status!=="ok")throw new Error("Invalid alias response");
    return {item:alias(body.alias),requestId};
  }

  return {
    async list(signal:AbortSignal,current:AliasScope,after:string|null){
      if(!aliasScope(current.category_id,current.attribute_id) || (after!==null && !uuid(after)))throw new Error("Invalid target");
      const query=new URLSearchParams({category_id:current.category_id});
      if(current.attribute_id)query.set("attribute_id",current.attribute_id);
      if(after)query.set("after",after);
      const body=await readMonitoring(fetcher,`aliases?${query}`,signal,true);
      if(!body)return null;
      if(!record(body.target) || !text(body.target.name) || !sameScope(scope(body.target),current) ||
        !Array.isArray(body.items) || body.items.length>50 || !Array.isArray(body.legacy) || body.legacy.length>200 ||
        typeof body.legacy_truncated!=="boolean" || !(body.next_after===null || uuid(body.next_after)))throw new Error("Invalid alias page");
      const items=body.items.map(alias);
      if(items.some(item=>!sameScope(item,current)))throw new Error("Unexpected alias scope");
      return {name:body.target.name,items,legacy:body.legacy.map(legacy),legacyTruncated:body.legacy_truncated,next:body.next_after};
    },
    async audit(signal:AbortSignal,id:string,before:number|null) {
      if(!uuid(id) || (before!==null && !version(before)))throw new Error("Invalid alias audit cursor");
      const body=await readMonitoring(fetcher,`aliases/${id}/events${before===null?"":`?before=${before}`}`,signal,true);
      if(!body)return null;
      if(!Array.isArray(body.events) || body.events.length>50 || !(body.next_before===null || version(body.next_before)))
        throw new Error("Invalid alias audit");
      return {events:body.events.map(event),next:body.next_before};
    },
    async create(current:AliasScope,label:string,csrf:string,signal:AbortSignal){
      if(!aliasScope(current.category_id,current.attribute_id) || !validAliasLabel(label))throw new Error("Invalid alias");
      const result=await post("",{...current,label},csrf,signal,201);
      if(!sameScope(result.item,current) || result.item.label!==label || result.item.version!==1 || !result.item.active)
        throw new Error("Mismatched created alias");
      return result;
    },
    async change(current:ConsoleAlias,label:string|null,csrf:string,signal:AbortSignal){
      if(!uuid(current.id) || !current.active || !version(current.version) || (label!==null && !validAliasLabel(label)))
        throw new Error("Invalid alias change");
      const path=`/${current.id}/${label===null?"deactivate":"edit"}`;
      const result=await post(path,label===null?{version:current.version}:{version:current.version,label},csrf,signal,200);
      if(!sameScope(result.item,current) || result.item.id!==current.id || result.item.active!==(label!==null) ||
        result.item.label!==(label??current.label) || result.item.version!==current.version+(label===current.label?0:1))
        throw new Error("Mismatched updated alias");
      return result;
    },
  };
}
