import {validRequestId} from "../monitoring/console-logs-api.ts";
import {count,oneOf,readMonitoring,record} from "../monitoring/console-monitoring-client.ts";

export const traceStages=["validation","category_probe","category_preparation","product_probe","product_preparation",
  "category_resolution","ranking","product_facts","response_mapping","response_validation"] as const;
const countKeys=["categories","filter_branches","resolved_features","resolved_specs","returned","matches","alternatives"] as const;
const resolution=["resolved","needs_clarification","constraint_conflict"] as const;
const nullableCount=(value:unknown):value is number|null=>value===null || count(value);
const score=(value:unknown):value is number|null=>value===null || (typeof value==="number" && Number.isFinite(value));

function stage(value:unknown) {
  if(!record(value) || !oneOf(value.stage,traceStages) || !count(value.duration_ms) ||
    !count(value.calls) || !count(value.failed) || !count(value.incomplete))throw new Error("Invalid trace stage");
  return {name:value.stage,duration:value.duration_ms,calls:value.calls,failed:value.failed,incomplete:value.incomplete};
}

function ranking(value:unknown) {
  if(!record(value) || !count(value.position) || !count(value.article_id) ||
    !oneOf(value.match_type,["matches_applied_filters","alternative"]) ||
    !score(value.keyword_score) || !score(value.vector_score) || !score(value.rrf_score) ||
    !nullableCount(value.keyword_rank) || !nullableCount(value.vector_rank) ||
    !nullableCount(value.difference_count) || !nullableCount(value.unknown_count))throw new Error("Invalid rank row");
  return {position:value.position,article:value.article_id,tier:value.match_type,keywordScore:value.keyword_score,
    vectorScore:value.vector_score,rrf:value.rrf_score,keywordRank:value.keyword_rank,vectorRank:value.vector_rank,
    differences:value.difference_count,unknown:value.unknown_count};
}

function equality(value:unknown) {
  if(!record(value) || typeof value.category_id!=="string" || !/^[A-Z]{2}\d{4}$/.test(value.category_id) ||
    typeof value.attribute_id!=="string" || !/^AT\d{4}$/.test(value.attribute_id) ||
    !oneOf(value.data_type,["number","text","boolean"]) ||
    !oneOf(value.unit_mode,["unitless","assumed_canonical","canonical_or_label","converted","unchanged"]) ||
    !(value.epsilon===null || (typeof value.epsilon==="string" && /^\d{1,20}(?:\.\d{1,20})?$/.test(value.epsilon))))
    throw new Error("Invalid equality evidence");
  return {category:value.category_id,attribute:value.attribute_id,type:value.data_type,unitMode:value.unit_mode,epsilon:value.epsilon};
}

function trace(value:unknown) {
  if(!record(value) || value.version!=="1" ||
    !(value.engine===null || oneOf(value.engine,["keyword-v2","hybrid-v1","hybrid-v2"])) ||
    !(value.fallback===null || (typeof value.fallback==="string" && /^product_hybrid_[a-z_]{1,50}$/.test(value.fallback))) ||
    !(value.ranking_function===null || oneOf(value.ranking_function,["search_products_keyword","search_products_hybrid_v2"])) ||
    !(value.semantic_available===null || typeof value.semantic_available==="boolean") ||
    !(value.category_status===null || oneOf(value.category_status,resolution)) ||
    !(value.filter_status===null || oneOf(value.filter_status,resolution)) ||
    !oneOf(value.eq_status,["not_applicable","resolved_by_sql","not_captured"]) ||
    typeof value.truncated!=="boolean" || !record(value.counts) ||
    !Array.isArray(value.stages) || value.stages.length>traceStages.length ||
    !Array.isArray(value.ranking) || value.ranking.length>10 || !Array.isArray(value.eq) || value.eq.length>12)
    throw new Error("Invalid Search trace");
  const counts=value.counts;
  return {
    engine:value.engine,fallback:value.fallback,rankingFunction:value.ranking_function,semantic:value.semantic_available,
    categoryStatus:value.category_status,filterStatus:value.filter_status,truncated:value.truncated,
    counts:countKeys.map(name=>{
      const amount=counts[name];
      if(!nullableCount(amount))throw new Error("Invalid trace count");
      return {name,amount};
    }),
    stages:value.stages.map(stage),ranking:value.ranking.map(ranking),eqStatus:value.eq_status,eq:value.eq.map(equality),
  };
}

export type RequestTrace=ReturnType<typeof trace>;

export function createConsoleTraceApi(fetcher:typeof fetch=fetch) {
  return async(signal:AbortSignal,id:string)=>{
    if(!validRequestId(id))throw new Error("Invalid request ID");
    const expected=id.toLowerCase(),body=await readMonitoring(fetcher,`logs/${expected}/trace`,signal,true);
    if(!body)return {capture:"missing" as const};
    if(body.search_request_id!==expected)throw new Error("Uncorrelated Search trace");
    if(body.capture==="captured")return {capture:"captured" as const,trace:trace(body.trace)};
    if(oneOf(body.capture,["not_captured","not_applicable"]) && body.trace===null)return {capture:body.capture};
    throw new Error("Invalid trace capture state");
  };
}
