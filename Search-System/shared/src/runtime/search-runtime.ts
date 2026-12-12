import type {Pool} from "pg";
import {readCategorySemanticConfig} from "../config/category-semantic.config.js";
import {CATALOG_POOL_LIMITS,readDatabaseConfig} from "../config/database.config.js";
import {readProductHybridConfig} from "../config/product-hybrid.config.js";
import {DEFAULT_QUERY_CACHE_CONFIG,readQueryCacheConfig,validateQueryCacheConfig,type QueryCacheConfig} from "../config/query-cache.config.js";
import type {ConfigurationValues} from "../../../console-api/src/config/console-configuration.js";
import {readToolApiConfig,type ToolApiConfig} from "../config/tool-api.config.js";
import {createSearchDatabase,type DatabaseLifecycle} from "../database/postgres.js";
import {createQueryEmbeddingCache,type QueryEmbeddingCache} from "../embeddings/query-embedding-cache.js";
import {createPostgresCatalogRepository} from "../repositories/postgres-catalog.repository.js";
import {createCategorySemanticEngine,type CategorySemanticEngine} from "../services/category-semantic.service.js";
import {createProductHybridEngine,type ProductHybridEngine} from "../services/product-hybrid.service.js";
import {createToolApiService,type CatalogGateway} from "../services/tool-api.service.js";
import {createLlamaEmbeddingProvider} from "../embeddings/llama-embedding.provider.js";
import type {DependencyProbe} from "./dependency-readiness.js";
import {createConsoleCatalogReader} from "../../../console-api/src/repositories/console-catalog.repository.js";

export interface SearchRuntimeOptions {
  database?: (DatabaseLifecycle & {pool?:Pool}) | null;
  api?:ToolApiConfig|null;
  catalog?:CatalogGateway;
  categorySemantic?:CategorySemanticEngine|null;
  productHybrid?:ProductHybridEngine|null;
  queryCache?:QueryEmbeddingCache;
}

/** The app owns lifecycle; HTTP plugins borrow the same Search service. */
export function createSearchRuntime(options:SearchRuntimeOptions,env:NodeJS.ProcessEnv,onIdleError:(code:string)=>void) {
  const api=options.api===undefined?readToolApiConfig(env):options.api;
  if(api)readToolApiConfig({SEARCH_API_ENABLED:"true",SEARCH_API_TOKEN:api.token});
  const config=options.database===undefined?readDatabaseConfig(env):null;

  if(api && !options.catalog && !options.database?.pool && !config)
    throw new Error("Enabled Tool API requires PostgreSQL catalog access");

  const cacheConfig=api && !options.queryCache?readQueryCacheConfig(env):null;
  const semanticConfig=api && options.categorySemantic===undefined?readCategorySemanticConfig(env):null;
  const hybridConfig=api && options.productHybrid===undefined?readProductHybridConfig(env):null;
  const managedDatabase=config?createSearchDatabase(config,onIdleError):null;
  const database=options.database===undefined?managedDatabase:options.database;
  const pool=database?.pool;
  function buildService(cache:QueryCacheConfig|null) {
    const queryCache=api?(options.queryCache??createQueryEmbeddingCache(cache!)):null;
    const categorySemantic=options.categorySemantic??(semanticConfig && queryCache?
      createCategorySemanticEngine(semanticConfig,undefined,{queryCache}):null);
    const productHybrid=options.productHybrid??(hybridConfig && queryCache?
      createProductHybridEngine(hybridConfig,undefined,{queryCache}):null);
    const catalog=api?(options.catalog??(pool?createPostgresCatalogRepository(pool,{
      categorySemantic,productHybrid,verify:managedDatabase?.verify,
    }):null)):null;
    let closing:Promise<void>|undefined;
    return {service:catalog?createToolApiService(catalog):null,categorySemantic,productHybrid,
      close(){return closing??=Promise.resolve().then(()=>queryCache?.close());}};
  }
  const initial=buildService(cacheConfig);
  const modelConfig=hybridConfig??semanticConfig;
  const model=modelConfig?createLlamaEmbeddingProvider({...modelConfig,
    bounds:{...modelConfig.bounds,maxAttempts:1,attemptTimeoutMs:3000,totalTimeoutMs:3000}}):null;
  const checkModel:DependencyProbe|undefined=model?signal=>model.embed({
    texts:["ตรวจความพร้อมระบบค้นหาสินค้า"],purpose:"query",signal,
  }):undefined;
  let closing:Promise<void>|undefined;

  return {
    api,
    service:initial.service,
    initial,
    canActivate:Boolean(config && initial.service && cacheConfig && !options.catalog &&
      options.categorySemantic===undefined && options.productHybrid===undefined),
    rebuildCache(values:ConfigurationValues) {
      if(!cacheConfig)throw new Error("Query cache is not managed");
      const next={...cacheConfig,ttlMs:values.query_cache_ttl_ms,maxEntries:values.query_cache_max_entries};
      validateQueryCacheConfig(next);
      return buildService(next);
    },
    configuration:{
      values:{
        catalog_pool_max:config?.max??CATALOG_POOL_LIMITS.defaultValue,
        query_cache_ttl_ms:cacheConfig?.ttlMs??DEFAULT_QUERY_CACHE_CONFIG.ttlMs,
        query_cache_max_entries:cacheConfig?.maxEntries??DEFAULT_QUERY_CACHE_CONFIG.maxEntries,
      },
      search_enabled:Boolean(initial.service),
      product_hybrid_enabled:Boolean(initial.productHybrid),
      category_semantic_enabled:Boolean(initial.categorySemantic),
      managed_catalog:Boolean(config),
      query_cache_enabled:cacheConfig?.enabled??null,
      embedding_profile:modelConfig?{model_id:modelConfig.modelId,dimensions:modelConfig.profile.dimensions}:null,
      credential_status:{
        search_token:api?"configured":"not_configured",
        catalog_password:config?"configured":"not_configured",
        embedding_api_key:modelConfig?.apiKey?"configured":"not_configured",
      } as const,
    },
    catalogReader:managedDatabase?createConsoleCatalogReader(managedDatabase.pool,managedDatabase.verify,{
      product:hybridConfig,category:semanticConfig,
    }):undefined,
    checkModel,
    async checkInjectedDatabase() { await options.database?.check(); },
    checkCatalog:database?async()=>{
      if(!managedDatabase){await database.check();return;}
      const client=await managedDatabase.pool.connect();
      let ready=false;
      try{
        await managedDatabase.verify(client);
        const {rows:[row]}=await client.query<{installed:boolean}>(`SELECT
          to_regprocedure('catalog_search.search_products_keyword(text[],jsonb)') IS NOT NULL
          AND to_regprocedure('catalog_search.category_id_scope(text[])') IS NOT NULL AS installed`);
        if(!row?.installed)throw Object.assign(new Error("Catalog search schema is not installed"),{code:"CATALOG_SCHEMA_UNAVAILABLE"});
        ready=true;
      }finally{client.release(!ready);}
    }:undefined,
    close() {
      return closing??=(async()=>{
        try { await initial.close(); }
        finally { await database?.close(); }
      })();
    },
  };
}
