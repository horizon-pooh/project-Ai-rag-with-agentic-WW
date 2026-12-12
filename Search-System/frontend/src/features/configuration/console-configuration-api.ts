import {ConsoleAuthError,consoleApiPrefix} from "../auth/console-auth-api.ts";
import {count,oneOf,readMonitoring,record,timestamp,type JsonObject} from "../monitoring/console-monitoring-client.ts";

const fieldInfo={
  catalog_pool_max:{group:"database",mode:"controlled_restart",consumer:"SEARCH_DATABASE_POOL_MAX"},
  query_cache_ttl_ms:{group:"cache",mode:"runtime_rebuild",consumer:"SEARCH_QUERY_CACHE_TTL_MS"},
  query_cache_max_entries:{group:"cache",mode:"runtime_rebuild",consumer:"SEARCH_QUERY_CACHE_MAX_ENTRIES"},
} as const;
export type ConfigurationKey=keyof typeof fieldInfo;
export const configurationKeys=Object.keys(fieldInfo) as ConfigurationKey[];
export type ConfigurationValues=Record<ConfigurationKey,number>;
const modes=["controlled_restart","runtime_rebuild"] as const;
const issueCodes=["out_of_range","no_changes","effective_drift"] as const;
const credentialKeys=["search_token","catalog_password","embedding_api_key","console_password"] as const;
const credentialStates=["configured","not_configured"] as const;
const uuid=(value:unknown):value is string=>typeof value==="string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const sequence=(value:unknown):value is string=>typeof value==="string" && /^[1-9][0-9]{0,18}$/.test(value) &&
  BigInt(value)<=9_223_372_036_854_775_807n;
const revision=(value:unknown):value is number=>count(value) && value>=1 && value<=2_147_483_647;
const setting=(value:unknown):value is number=>typeof value==="number" && Number.isInteger(value) && Math.abs(value)<=1_000_000;
const nullableId=(value:unknown):value is string|null=>value===null || uuid(value);
const nullableTime=(value:unknown):value is string|null=>value===null || timestamp(value);

function settings(value:unknown):ConfigurationValues {
  if(!record(value) || !setting(value.catalog_pool_max) || !setting(value.query_cache_ttl_ms) ||
    !setting(value.query_cache_max_entries))throw new Error("Invalid configuration values");
  return {catalog_pool_max:value.catalog_pool_max,query_cache_ttl_ms:value.query_cache_ttl_ms,
    query_cache_max_entries:value.query_cache_max_entries};
}

function parseField(value:unknown) {
  if(!record(value) || !oneOf(value.field,configurationKeys) || !revision(value.min) ||
    !revision(value.max) || value.min>value.max || value.max>1_000_000)throw new Error("Invalid configuration field");
  const info=fieldInfo[value.field];
  if(value.group!==info.group || value.apply_mode!==info.mode || value.consumer!==info.consumer)
    throw new Error("Invalid configuration field metadata");
  return {key:value.field,...info,min:value.min,max:value.max};
}

function parseVersion(value:unknown) {
  if(!record(value) || !uuid(value.id) || !sequence(value.number) || !oneOf(value.kind,["baseline","validated"] as const) ||
    !nullableId(value.base_version) || !nullableId(value.restored_from) || !timestamp(value.created_at) ||
    !uuid(value.request_id))throw new Error("Invalid configuration version");
  return {id:value.id,number:value.number,kind:value.kind,settings:settings(value.settings),restoredFrom:value.restored_from,
    createdAt:value.created_at,requestId:value.request_id};
}

function parseValidation(value:unknown) {
  if(!record(value) || typeof value.ok!=="boolean" || !nullableId(value.version_id) || !Array.isArray(value.issues) ||
    value.issues.length>configurationKeys.length+2 || value.ok!==(value.version_id!==null) || value.ok!==(value.issues.length===0))
    throw new Error("Invalid configuration validation");
  const issues=value.issues.map(issue=>{
    if(!record(issue) || !(issue.field===null || oneOf(issue.field,configurationKeys)) || !oneOf(issue.code,issueCodes))
      throw new Error("Invalid configuration validation issue");
    return {field:issue.field,code:issue.code};
  });
  return {ok:value.ok,versionId:value.version_id,issues};
}

function parseDraft(value:unknown) {
  if(!record(value) || !uuid(value.id) || !revision(value.revision) || !nullableId(value.restored_from))
    throw new Error("Invalid configuration draft");
  return {id:value.id,revision:value.revision,settings:settings(value.settings),restoredFrom:value.restored_from,
    validation:value.validation===null?null:parseValidation(value.validation)};
}

function parseActivation(value:unknown) {
  if(!record(value) || !uuid(value.id) || !uuid(value.version_id) || !oneOf(value.mode,modes) || !uuid(value.request_id) ||
    !timestamp(value.requested_at) || !nullableTime(value.api_ack_at) || !nullableTime(value.worker_ack_at) ||
    !nullableTime(value.completed_at) || (value.completed_at && (!value.api_ack_at || !value.worker_ack_at)))
    throw new Error("Invalid configuration activation");
  return {id:value.id,versionId:value.version_id,mode:value.mode,requestId:value.request_id,
    requestedAt:value.requested_at,apiAck:value.api_ack_at,workerAck:value.worker_ack_at,completedAt:value.completed_at};
}

function workspace(body:JsonObject) {
  const active=body.active===null?null:parseVersion(body.active);
  const draft=body.draft===null?null:parseDraft(body.draft);
  const activation=body.activation===null?null:parseActivation(body.activation);
  if(typeof body.matches_effective!=="boolean" || !Array.isArray(body.diff) || (draft && !active))
    throw new Error("Invalid configuration workspace");
  const diff=active && draft?configurationKeys.filter(key=>active.settings[key]!==draft.settings[key]).map(key=>({
    key,before:active.settings[key],after:draft.settings[key],mode:fieldInfo[key].mode,
  })):[];
  const returnedDiff=body.diff;
  if(returnedDiff.length!==diff.length || !diff.every(change=>returnedDiff.some(raw=>record(raw) &&
    raw.field===change.key && raw.before===change.before && raw.after===change.after && raw.apply_mode===change.mode)))
    throw new Error("Inconsistent configuration diff");
  return {active,draft,activation,diff,matchesEffective:body.matches_effective};
}

function effective(value:unknown) {
  if(!record(value) || !nullableId(value.version_id) || typeof value.search_enabled!=="boolean" ||
    typeof value.product_hybrid_enabled!=="boolean" || typeof value.category_semantic_enabled!=="boolean" ||
    typeof value.managed_catalog!=="boolean" || !(value.query_cache_enabled===null || typeof value.query_cache_enabled==="boolean") ||
    value.worker_management!=="deployment_managed" || value.history_policy!=="server_managed" || !record(value.credential_status))
    throw new Error("Invalid effective configuration");
  const credentials=value.credential_status;
  const profile=value.embedding_profile;
  let model=null;
  if(profile!==null){
    if(!record(profile) || typeof profile.model_id!=="string" || !/^EM[0-9]{4}$/.test(profile.model_id) ||
      !revision(profile.dimensions))throw new Error("Invalid effective embedding profile");
    model={id:profile.model_id,dimensions:profile.dimensions};
  }
  const credentialStatus=credentialKeys.map(key=>{
    const status=credentials[key];
    if(!oneOf(status,credentialStates))throw new Error("Invalid credential status");
    return {key,status};
  });
  return {versionId:value.version_id,values:settings(value.values),searchEnabled:value.search_enabled,
    hybridEnabled:value.product_hybrid_enabled,semanticEnabled:value.category_semantic_enabled,
    managedCatalog:value.managed_catalog,cacheEnabled:value.query_cache_enabled,model,credentialStatus};
}

type DraftIdentity={id:string;revision:number};
export type ActivationReview=DraftIdentity & {versionId:string;mode:typeof modes[number];activeId:string;changes:ConfigurationWorkspace["diff"]};
export type ConfigurationWorkspace=ReturnType<typeof workspace>;
export type ConfigurationVersion=ReturnType<typeof parseVersion>;
export type ConfigurationField=ReturnType<typeof parseField>;
export type ConfigurationSnapshot=Awaited<ReturnType<ReturnType<typeof createConsoleConfigurationApi>["read"]>>;

export function configurationTab(params:URLSearchParams) {
  const tab=params.get("tab");
  return oneOf(tab,configurationTabs)?tab:"search";
}

export const configurationTabs=["search","database","cache","worker","history","versions"] as const;
export const configurationHref=(tab:typeof configurationTabs[number])=>tab==="search"?"/configuration":`/configuration?tab=${tab}`;

export function activationReview(snapshot:ConfigurationSnapshot):ActivationReview|null {
  const {draft,active,diff,activation}=snapshot;
  const versionId=draft?.validation?.versionId;
  if(!draft || !active || !versionId || !diff.length || !snapshot.activationSupported ||
    !snapshot.matchesEffective || (activation && !activation.completedAt))return null;
  const mode=diff.some(change=>change.mode==="controlled_restart")?"controlled_restart":"runtime_rebuild";
  return {id:draft.id,revision:draft.revision,versionId,mode,activeId:active.id,changes:diff};
}

export class ConfigurationActionError extends Error {
  readonly reason:"conflict"|"forbidden"|"rejected"|"unavailable"|"missing";
  constructor(reason:ConfigurationActionError["reason"]){super(reason);this.reason=reason;}
}

export function createConsoleConfigurationApi(fetcher:typeof fetch=fetch) {
  async function post(path:string,payload:unknown,csrf:string,signal:AbortSignal) {
    const response=await fetcher(`${consoleApiPrefix}/configuration/${path}`,{
      method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
      headers:{accept:"application/json","content-type":"application/json","x-csrf-token":csrf},
      body:JSON.stringify(payload),signal:AbortSignal.any([signal,AbortSignal.timeout(10_000)]),
    });
    if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))throw new Error("Unexpected configuration response");
    const body:unknown=await response.json();
    const requestId=response.headers.get("x-request-id");
    if(!record(body) || body.version!=="1" || !uuid(requestId) || body.request_id!==requestId)
      throw new Error("Uncorrelated configuration response");
    if(response.status===401 && body.status==="unauthorized")throw new ConsoleAuthError("unauthorized");
    if(response.status===403 && body.status==="forbidden")throw new ConfigurationActionError("forbidden");
    if(response.status===409 && body.status==="configuration_conflict")throw new ConfigurationActionError("conflict");
    if(response.status===404 && body.status==="not_found")throw new ConfigurationActionError("missing");
    if(response.status===400 && body.status==="invalid_request")throw new ConfigurationActionError("rejected");
    if(response.status===503 && body.status==="console_unavailable")throw new ConfigurationActionError("unavailable");
    if(response.status!==200 || body.status!=="ok")throw new Error("Invalid configuration response");
    return {...workspace(body),requestId};
  }

  function draftPath(draft:DraftIdentity,action:string) {
    if(!uuid(draft.id) || !revision(draft.revision))throw new Error("Invalid draft reference");
    return `drafts/${draft.id}/${action}`;
  }

  return {
    async read(signal:AbortSignal) {
      const body=await readMonitoring(fetcher,"configuration",signal);
      if(typeof body.activation_supported!=="boolean" || !Array.isArray(body.fields) || body.fields.length!==configurationKeys.length)
        throw new Error("Invalid configuration metadata");
      const fields=body.fields.map(parseField);
      if(new Set(fields.map(field=>field.key)).size!==configurationKeys.length)throw new Error("Duplicate configuration fields");
      return {...workspace(body),effective:effective(body.effective),fields,activationSupported:body.activation_supported};
    },
    async versions(before:string|null,signal:AbortSignal) {
      if(before!==null && !sequence(before))throw new Error("Invalid configuration cursor");
      const body=await readMonitoring(fetcher,`configuration/versions${before?`?before=${before}`:""}`,signal);
      if(!Array.isArray(body.items) || body.items.length>50 || !(body.next_before===null || sequence(body.next_before)))
        throw new Error("Invalid configuration history");
      return {items:body.items.map(parseVersion),next:body.next_before};
    },
    create:(csrf:string,signal:AbortSignal)=>post("drafts",{},csrf,signal),
    async restore(id:string,csrf:string,signal:AbortSignal) {
      if(!uuid(id))throw new Error("Invalid version reference");
      const result=await post(`versions/${id}/restore`,{},csrf,signal);
      if(result.draft?.restoredFrom!==id || result.draft.validation!==null)throw new Error("Unconfirmed restore");
      return result;
    },
    async edit(draft:DraftIdentity,input:ConfigurationValues,csrf:string,signal:AbortSignal) {
      const submitted=settings(input);
      const result=await post(draftPath(draft,"edit"),{revision:draft.revision,settings:submitted},csrf,signal);
      if(result.draft?.id!==draft.id || result.draft.revision!==draft.revision+1 || result.draft.validation!==null ||
        configurationKeys.some(key=>result.draft!.settings[key]!==submitted[key]))throw new Error("Unconfirmed edit");
      return result;
    },
    async draftAction(draft:DraftIdentity,action:"validate"|"discard",csrf:string,signal:AbortSignal) {
      const result=await post(draftPath(draft,action),{revision:draft.revision},csrf,signal);
      if(action==="discard"?result.draft!==null:
        result.draft?.id!==draft.id || result.draft.revision!==draft.revision || !result.draft.validation)
        throw new Error("Unconfirmed draft operation");
      return result;
    },
    async activate(review:ActivationReview,csrf:string,signal:AbortSignal) {
      if(!uuid(review.versionId) || !oneOf(review.mode,modes))throw new Error("Invalid activation reference");
      const result=await post(draftPath(review,"activate"),{
        revision:review.revision,version_id:review.versionId,mode:review.mode,confirm:true,
      },csrf,signal);
      if(result.activation?.versionId!==review.versionId || result.activation.mode!==review.mode ||
        result.activation.completedAt!==null || result.activation.requestId!==result.requestId ||
        result.active?.id!==review.activeId || result.draft?.id!==review.id ||
        result.draft.revision!==review.revision)throw new Error("Unconfirmed activation request");
      return result;
    },
  };
}
