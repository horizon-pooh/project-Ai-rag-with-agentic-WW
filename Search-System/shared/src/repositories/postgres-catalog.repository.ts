import type {ProductHybridEngine} from "../services/product-hybrid.service.js";
import type {CategorySemanticEngine} from "../services/category-semantic.service.js";
import {resolveCategoryFilters} from "../services/category-selector.service.js";
import {parseToolSearchRequest} from "../validation/tool-search.validation.js";
import {CatalogInputError,CatalogDataError,type CatalogPool,type CatalogClient,type CatalogSearchSnapshot} from "../types/catalog-read.types.js";
import type {KeywordSearchEnvelope} from "../types/keyword-search.types.js";
import {assertArticle,createProductFactsRepository} from "./product-facts.repository.js";
import {readCatalogTransaction} from "../database/catalog-transaction.js";
import type {SearchExecution} from "../runtime/search-deadline.js";
import {traceStage} from "../runtime/search-trace.js";

/** One checked-out client, one snapshot; the caller owns pool creation, identity check and shutdown. */
export function createPostgresCatalogRepository(pool: CatalogPool,options:{
  categorySemantic?:CategorySemanticEngine|null;productHybrid?:ProductHybridEngine|null;
  verify?:(client:CatalogClient)=>Promise<unknown>;
}={}) {
  function read<T>(action:(client:CatalogClient)=>Promise<T>,execution?:SearchExecution) {
    return readCatalogTransaction(pool,async client=>{
      await options.verify?.(client);
      return action(client);
    },execution);
  }
  return {
    async search(input:unknown,execution?:SearchExecution):Promise<CatalogSearchSnapshot> {
      const snapshot=<T>(action:(client:CatalogClient)=>Promise<T>)=>read(action,execution);
      execution?.remainingMs();
      const parsed=parseToolSearchRequest(input);if(!parsed.valid)throw new CatalogInputError(parsed.issues);
      const semantic=options.categorySemantic;
      const trace=execution?.trace;
      const probe=semantic && !parsed.value.filters.category_ids ? await traceStage(trace,"category_probe",()=>snapshot(async client=>{
        const lexical=await resolveCategoryFilters(client,parsed.value.filters);
        return semantic.hasWork(lexical)?{lexical,state:await semantic.readiness(client)}:null;
      })):null;
      // Release the snapshot/connection BEFORE any model HTTP request, then revalidate in the final snapshot.
      const prepared=probe && semantic?await traceStage(trace,"category_preparation",()=>semantic.prepare(probe.lexical,probe.state,execution)):null;
      const hybrid=options.productHybrid;
      const hybridProbe=hybrid?.requested(parsed.value)?await traceStage(trace,"product_probe",()=>snapshot(async client=>{
        let scope=await resolveCategoryFilters(client,parsed.value.filters);
        if(prepared && semantic)scope=await semantic.resolve(client,scope,prepared);
        if(scope.status!=="resolved")return {scope,state:null};
        return {scope,state:await hybrid.readiness(client,scope.category_ids,parsed.value)};
      })):null;
      if(hybridProbe && !hybridProbe.state)return {request:parsed.value,category_resolution:hybridProbe.scope,search:null,products:[]};
      const state=hybridProbe?.state;
      const productPrepared=state && hybrid?await traceStage(trace,"product_preparation",()=>hybrid.prepare(
        hybridProbe.scope.category_ids,parsed.value,state,execution)):null;
      return snapshot(async client=>{
        const category_resolution=await traceStage(trace,"category_resolution",async()=>{
          const lexical=await resolveCategoryFilters(client,parsed.value.filters);
          return prepared && semantic?semantic.resolve(client,lexical,prepared):lexical;
        });
        if(category_resolution.status!=="resolved")return {request:parsed.value,category_resolution,search:null,products:[]};
        const search=await traceStage(trace,"ranking",async()=>{
          if(hybrid && productPrepared)return hybrid.search(client,category_resolution.category_ids,parsed.value,productPrepared,trace);
          trace?.rankingFunction("search_products_keyword");
          return (await client.query<{result:KeywordSearchEnvelope}>(
            "SELECT catalog_search.search_products_keyword($1::text[],$2::jsonb) AS result",
            [category_resolution.category_ids,JSON.stringify(parsed.value)])).rows[0]?.result;
        });
        if(!search || (search.semantic_available && !["hybrid-v1","hybrid-v2"].includes(search.engine_version)) || !Array.isArray(search.results) || search.results.length>parsed.value.limit)throw new CatalogDataError();
        const ids=search.results.map(hit=>hit.article_id);
        if(new Set(ids).size!==ids.length)throw new CatalogDataError();
        const products=await traceStage(trace,"product_facts",()=>createProductFactsRepository(client).findMany(ids));
        // Same snapshot: a missing published fact is corruption, not permission to drop/reorder results.
        if(products.length!==ids.length || products.some((p,index)=>p.article_id!==ids[index] ||
          p.category_id!==search.results[index]!.category_id || p.is_mock!==search.results[index]!.is_mock))throw new CatalogDataError();
        return {request:parsed.value,category_resolution,search,products};
      });
    },
    async findDetails(article:number,execution?:SearchExecution) {
      assertArticle(article);return read(client=>createProductFactsRepository(client).findDetails(article),execution);
    },
  };
}
