export interface QueryCacheConfig {
 enabled:boolean;maxEntries:number;maxBytes:number;ttlMs:number;maxInFlight:number;maxWaiters:number;timeoutMs:number;
}
export const DEFAULT_QUERY_CACHE_CONFIG:QueryCacheConfig={enabled:true,maxEntries:128,maxBytes:4*1024*1024,ttlMs:60000,maxInFlight:4,maxWaiters:64,timeoutMs:5000};
export const QUERY_CACHE_ENTRY_LIMITS={min:1,max:1024} as const;
export const QUERY_CACHE_TTL_LIMITS={min:1,max:300000} as const;
export function validateQueryCacheConfig(c:QueryCacheConfig):void {
 if(typeof c.enabled!=="boolean")throw new Error("Invalid query cache switch");
  for(const [v,min,max] of [[c.maxEntries,QUERY_CACHE_ENTRY_LIMITS.min,QUERY_CACHE_ENTRY_LIMITS.max],[c.maxBytes,1024,16*1024*1024],
    [c.ttlMs,QUERY_CACHE_TTL_LIMITS.min,QUERY_CACHE_TTL_LIMITS.max],[c.maxInFlight,1,16],[c.maxWaiters,1,128],[c.timeoutMs,1,5000]])
  if(!Number.isSafeInteger(v) || v<min || v>max)throw new Error("Invalid query cache bound");
}
export function readQueryCacheConfig(env:NodeJS.ProcessEnv):QueryCacheConfig {
 const enabled=env.SEARCH_QUERY_CACHE_ENABLED??"true";if(!["true","false"].includes(enabled))throw new Error("Invalid query cache switch");
 const number=(key:string,fallback:number)=>{const value=env[key];if(value===undefined)return fallback;if(!/^[1-9]\d*$/.test(value))throw new Error("Invalid query cache value");return Number(value);};
  const c={...DEFAULT_QUERY_CACHE_CONFIG,enabled:enabled==="true",maxEntries:number("SEARCH_QUERY_CACHE_MAX_ENTRIES",DEFAULT_QUERY_CACHE_CONFIG.maxEntries),
    maxBytes:number("SEARCH_QUERY_CACHE_MAX_BYTES",DEFAULT_QUERY_CACHE_CONFIG.maxBytes),
    ttlMs:number("SEARCH_QUERY_CACHE_TTL_MS",DEFAULT_QUERY_CACHE_CONFIG.ttlMs),maxInFlight:number("SEARCH_QUERY_CACHE_MAX_IN_FLIGHT",DEFAULT_QUERY_CACHE_CONFIG.maxInFlight)};
 validateQueryCacheConfig(c);return c;
}
