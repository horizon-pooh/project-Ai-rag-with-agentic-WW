import {CATALOG_POOL_LIMITS} from "../../../shared/src/config/database.config.js";
import {QUERY_CACHE_ENTRY_LIMITS,QUERY_CACHE_TTL_LIMITS} from "../../../shared/src/config/query-cache.config.js";

// Exactly the values an eventual activation can feed to existing runtime consumers.
export const configurationFields={
  catalog_pool_max:{min:CATALOG_POOL_LIMITS.min,max:CATALOG_POOL_LIMITS.max,
    group:"database",apply_mode:"controlled_restart",consumer:"SEARCH_DATABASE_POOL_MAX"},
  query_cache_ttl_ms:{...QUERY_CACHE_TTL_LIMITS,group:"cache",apply_mode:"runtime_rebuild",consumer:"SEARCH_QUERY_CACHE_TTL_MS"},
  query_cache_max_entries:{...QUERY_CACHE_ENTRY_LIMITS,group:"cache",apply_mode:"runtime_rebuild",consumer:"SEARCH_QUERY_CACHE_MAX_ENTRIES"},
} as const;

export type ConfigurationField=keyof typeof configurationFields;
export type ConfigurationValues=Record<ConfigurationField,number>;
export type ConfigurationApplyMode=typeof configurationFields[ConfigurationField]["apply_mode"];
export type ConfigurationIssue={field:ConfigurationField|null;code:"out_of_range"|"no_changes"|"effective_drift"};
export const configurationKeys=Object.keys(configurationFields) as ConfigurationField[];

export function diffConfiguration(base:ConfigurationValues,draft:ConfigurationValues) {
  return configurationKeys.filter(key=>base[key]!==draft[key]).map(field=>({
    field,before:base[field],after:draft[field],apply_mode:configurationFields[field].apply_mode,
  }));
}

export function configurationApplyMode(base:ConfigurationValues,next:ConfigurationValues):ConfigurationApplyMode {
  return base.catalog_pool_max===next.catalog_pool_max?"runtime_rebuild":"controlled_restart";
}

export function validateConfiguration(base:ConfigurationValues,draft:ConfigurationValues,effective:ConfigurationValues) {
  const issues:ConfigurationIssue[]=[];
  for(const field of configurationKeys){
    const {min,max}=configurationFields[field];
    if(!Number.isSafeInteger(draft[field]) || draft[field]<min || draft[field]>max)issues.push({field,code:"out_of_range"});
  }
  if(!diffConfiguration(base,draft).length)issues.push({field:null,code:"no_changes"});
  if(diffConfiguration(base,effective).length)issues.push({field:null,code:"effective_drift"});
  return issues;
}
