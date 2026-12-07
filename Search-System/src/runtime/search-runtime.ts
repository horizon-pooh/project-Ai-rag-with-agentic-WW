import type {Pool} from "pg";
import {readCategorySemanticConfig} from "../config/category-semantic.config.js";
import {readDatabaseConfig} from "../config/database.config.js";
import {readProductHybridConfig} from "../config/product-hybrid.config.js";
import {readQueryCacheConfig} from "../config/query-cache.config.js";
import {readToolApiConfig,type ToolApiConfig} from "../config/tool-api.config.js";
import {createSearchDatabase,type DatabaseLifecycle} from "../database/postgres.js";
import {createQueryEmbeddingCache,type QueryEmbeddingCache} from "../embeddings/query-embedding-cache.js";
import {createPostgresCatalogRepository} from "../repositories/postgres-catalog.repository.js";
import {createCategorySemanticEngine,type CategorySemanticEngine} from "../services/category-semantic.service.js";
import {createProductHybridEngine,type ProductHybridEngine} from "../services/product-hybrid.service.js";
import {createToolApiService,type CatalogGateway} from "../services/tool-api.service.js";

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

  const queryCache=api?(options.queryCache??createQueryEmbeddingCache(readQueryCacheConfig(env))):null;
  const semanticConfig=api && options.categorySemantic===undefined?readCategorySemanticConfig(env):null;
  const hybridConfig=api && options.productHybrid===undefined?readProductHybridConfig(env):null;
  const categorySemantic=options.categorySemantic??(semanticConfig && queryCache?
    createCategorySemanticEngine(semanticConfig,undefined,{queryCache}):null);
  const productHybrid=options.productHybrid??(hybridConfig && queryCache?
    createProductHybridEngine(hybridConfig,undefined,{queryCache}):null);
  const database=options.database===undefined?(config?createSearchDatabase(config,onIdleError):null):options.database;
  const pool=database?.pool;
  const catalog=api?(options.catalog??(pool?createPostgresCatalogRepository(pool,{categorySemantic,productHybrid}):null)):null;
  const service=catalog?createToolApiService(catalog):null;
  let closing:Promise<void>|undefined;

  return {
    api,
    service,
    async check() { await database?.check(); },
    close() {
      return closing??=(async()=>{
        try { await queryCache?.close(); }
        finally { await database?.close(); }
      })();
    },
  };
}
