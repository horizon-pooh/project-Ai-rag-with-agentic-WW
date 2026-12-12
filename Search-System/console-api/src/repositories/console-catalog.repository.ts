import {readCatalogTransaction} from "../../../shared/src/database/catalog-transaction.js";
import type {SearchExecution} from "../../../shared/src/runtime/search-deadline.js";
import type {CatalogClient,CatalogPool,ProductReadinessState} from "../../../shared/src/types/catalog-read.types.js";
import {createProductFactsRepository} from "../../../shared/src/repositories/product-facts.repository.js";
import {reviewedProductLimit,type ReviewedProduct} from "../../../shared/src/embeddings/backfill.types.js";
import type {EmbeddingJobOptions} from "./console-jobs.repository.js";
import {projectProductTemplate} from "../services/project-product-document.js";

export interface ProductListQuery {
  q?:string;category_id?:string;include_descendants?:boolean;brand_id?:string;
  min_price?:string;max_price?:string;after?:number;limit:number;
}
export interface CategoryListQuery {q?:string;parent_id?:string;after?:string;limit:number}
export interface InspectionProfile {modelId:string;configurationHash:string;artifactSha256:string;profile:{dimensions:number}}
export type CatalogEntity="product"|"category";

const categoryFields="id,parent_id,level,name_th,name_en";
interface Category {
  id:string;parent_id:string|null;level:number;name_th:string;name_en:string|null;
}
interface ProductRow {
  article_id:number;name_th:string;name_en:string|null;model:string;category_id:string;brand_id:string;
  brand_name:string;price_decimal:string;currency:string;is_mock:boolean;mock_notice:string|null;
}
interface DocumentRow {
  keyword_text:string|null;embedding_text:string;document_hash:string;template_version:string;updated_at:Date;truncated:boolean;
}

export function createConsoleCatalogReader(pool:CatalogPool,verify:(client:CatalogClient)=>Promise<unknown>,
  profiles:{product:InspectionProfile|null;category:InspectionProfile|null}) {
  const read=<T>(execution:SearchExecution,action:(client:CatalogClient)=>Promise<T>)=>
    readCatalogTransaction(pool,async client=>{await verify(client);return action(client);},execution);
  return {
    async embeddingBatchOptions():Promise<EmbeddingJobOptions|null> {
      const profile=profiles.product;
      return profile && {mode:"write",model_id:profile.modelId,configuration_hash:profile.configurationHash,
        artifact_sha256:profile.artifactSha256,max_documents:reviewedProductLimit,max_tokens:100_000,max_seconds:120};
    },
    reviewProductEmbeddings(ids:readonly number[],execution:SearchExecution,projectOnly=false):Promise<EmbeddingJobOptions|null> {
      const profile=profiles.product;
      if(!profile || !ids.length || ids.length>reviewedProductLimit)return Promise.resolve(null);
      return read(execution,async client=>{
        const {rows:products}=await client.query<ReviewedProduct>(`
          SELECT p.id AS article_id,encode(sha256(convert_to(d.content_hash||':'||d.template_version,'UTF8')),'hex') AS fingerprint
          FROM public.products p JOIN public.product_search_documents d ON d.product_id=p.id
          WHERE p.status='published' AND p.id=ANY($1::integer[]) AND d.embedding_text ~ '[^[:space:]]'
            AND (NOT $2::boolean OR d.template_version=$3)
          ORDER BY p.id`,[ids,projectOnly,projectProductTemplate]);
        if(products.length!==ids.length)return null;
        return {mode:"dry_run",model_id:profile.modelId,configuration_hash:profile.configurationHash,
          artifact_sha256:profile.artifactSha256,max_documents:ids.length,max_tokens:100_000,max_seconds:120,products};
      });
    },
    projectEmbeddingCandidates(after:number,limit:number,execution:SearchExecution) {
      const profile=profiles.product;
      if(!profile)return Promise.resolve({total:null,ids:[],next_after:null});
      return read(execution,async client=>{
        const {rows:[row]}=await client.query<{total:number|null;ids:number[];next_after:number|null}>(`
          WITH pending AS MATERIALIZED (
            SELECT p.id, catalog_search.inspect_embedding_v1('product',p.id::text,$3,$4,$5,$6)->>'status' AS status
            FROM public.products p JOIN public.product_search_documents d ON d.product_id=p.id
            WHERE p.status='published' AND p.id BETWEEN 100000 AND 199999 AND d.template_version=$7
              AND d.embedding_text ~ '[^[:space:]]'
          ), candidates AS MATERIALIZED (
            SELECT id FROM pending WHERE status IN ('missing','stale','failed','pending')
          ), page AS (
            SELECT id FROM candidates WHERE id>$1 ORDER BY id LIMIT $2
          )
          SELECT CASE WHEN EXISTS(SELECT 1 FROM pending WHERE status='model_unavailable') THEN NULL
            ELSE (SELECT count(*)::int FROM candidates) END AS total,
            ARRAY(SELECT id FROM page ORDER BY id) AS ids,
            CASE WHEN EXISTS(SELECT 1 FROM candidates WHERE id>(SELECT max(id) FROM page))
              THEN (SELECT max(id) FROM page) END AS next_after`,
          [after,limit,profile.modelId,profile.configurationHash,profile.artifactSha256,profile.profile.dimensions,projectProductTemplate]);
        if(!row)throw new Error("Missing embedding candidates");
        return row;
      });
    },
    productReadiness(state:ProductReadinessState,after:number,limit:number,execution:SearchExecution) {
      const profile=profiles.product;
      if(!profile)return Promise.resolve({model_status:"not_configured",counts:null,items:[],next_after:null});
      return read(execution,async client=>{
        const {rows:[row]}=await client.query<{readiness:Record<string,unknown>}>(
          "SELECT catalog_search.product_readiness_v1($1,$2,$3,$4,$5,$6,$7) AS readiness",
          [profile.modelId,profile.configurationHash,profile.artifactSha256,profile.profile.dimensions,state,after,limit]);
        if(!row)throw new Error("Missing product readiness result");
        return row.readiness;
      });
    },
    products(query:ProductListQuery,execution:SearchExecution) {
      return read(execution,async client=>{
        const rows=(await client.query<ProductRow>(`
          WITH scope AS MATERIALIZED (
            SELECT leaf.category_id FROM public.categories c
            CROSS JOIN LATERAL catalog_search.category_leaf_scopes(ARRAY[c.id]) leaf
            WHERE c.id=$3 AND $4::boolean
          )
          SELECT p.id AS article_id,p.name_th,p.name_en,p.model,p.category_id,p.brand_id,
            coalesce(nullif(b.name_th,''),b.name) AS brand_name,p.price::text AS price_decimal,p.currency,p.is_mock,p.mock_notice
          FROM public.products p JOIN public.brands b ON b.id=p.brand_id
          WHERE p.status='published' AND p.id>$1
            AND ($2::text IS NULL OR strpos(lower(concat_ws(' ',p.id,p.name_th,p.name_en,p.model)),lower($2))>0)
            AND ($3::text IS NULL OR (NOT $4::boolean AND p.category_id=$3)
              OR ($4::boolean AND p.category_id IN (SELECT category_id FROM scope)))
            AND ($5::text IS NULL OR p.brand_id=$5)
            AND ($6::numeric IS NULL OR p.price >= $6) AND ($7::numeric IS NULL OR p.price <= $7)
          ORDER BY p.id LIMIT $8`,[
          query.after??99999,query.q,query.category_id,query.include_descendants??false,query.brand_id,
          query.min_price,query.max_price,query.limit+1,
        ])).rows;
        const items=rows.slice(0,query.limit);
        return {items,next_after:rows.length>query.limit?items.at(-1)!.article_id:null};
      });
    },
    product(article:number,execution:SearchExecution) {
      return read(execution,client=>createProductFactsRepository(client).findDetails(article));
    },
    categories(query:CategoryListQuery,execution:SearchExecution) {
      return read(execution,async client=>{
        const rows=(await client.query<Category>(`SELECT ${categoryFields} FROM public.categories
          WHERE id COLLATE "C">$1
            AND ($2::text IS NULL OR strpos(lower(concat_ws(' ',id,name_th,name_en)),lower($2))>0)
            AND ($3::text IS NULL OR parent_id=$3 OR ($3='root' AND parent_id IS NULL))
          ORDER BY id COLLATE "C" LIMIT $4`,[query.after??"",query.q,query.parent_id,query.limit+1])).rows;
        const items=rows.slice(0,query.limit);
        return {items,next_after:rows.length>query.limit?items.at(-1)!.id:null};
      });
    },
    category(id:string,execution:SearchExecution) {
      return read(execution,async client=>{
        const item=(await client.query<Category & {description:string|null}>(`SELECT ${categoryFields},description
          FROM public.categories WHERE id=$1`,[id])).rows[0];
        if(!item)return null;
        const {rows:[counts]}=await client.query<{direct_products:number;scoped_products:number;leaf_categories:number;children:number}>(`
          WITH scope AS MATERIALIZED (SELECT category_id FROM catalog_search.category_leaf_scopes(ARRAY[$1::text]))
          SELECT (SELECT count(*)::int FROM public.products WHERE status='published' AND category_id=$1) AS direct_products,
            (SELECT count(*)::int FROM public.products WHERE status='published'
              AND category_id IN (SELECT category_id FROM scope)) AS scoped_products,
            (SELECT count(*)::int FROM scope) AS leaf_categories,
            (SELECT count(*)::int FROM public.categories WHERE parent_id=$1) AS children`,[id]);
        const path=(await client.query<Category>(`WITH RECURSIVE path AS (
          SELECT ${categoryFields} FROM public.categories WHERE id=$1
          UNION ALL
          SELECT c.id,c.parent_id,c.level,c.name_th,c.name_en FROM public.categories c
          JOIN path p ON c.id=p.parent_id AND c.level=p.level-1
        ) SELECT * FROM path ORDER BY level`,[id])).rows;
        return {...item,...counts!,path};
      });
    },
    document(kind:CatalogEntity,id:string,execution:SearchExecution) {
      return read(execution,async client=>{
        const visible=kind==="product"?
          await client.query(`SELECT id FROM public.products WHERE status='published' AND id=$1::integer`,[id]):
          await client.query("SELECT id FROM public.categories WHERE id=$1",[id]);
        if(!visible.rows.length)return null;
        const {rows:[document]}=kind==="product"?await client.query<DocumentRow>(`
          SELECT left(d.keyword_text,16000) AS keyword_text,left(d.embedding_text,16000) AS embedding_text,
            d.content_hash AS document_hash,d.template_version,d.updated_at,
            greatest(char_length(d.keyword_text),char_length(d.embedding_text))>16000 AS truncated
          FROM public.product_search_documents d WHERE d.product_id=$1::integer`,[id]):
          await client.query<DocumentRow>("SELECT NULL::text AS keyword_text,d.* FROM catalog_search.inspect_category_document_v1($1) d",[id]);
        return {document:document?{...document,updated_at:document.updated_at.toISOString()}:null};
      });
    },
    embedding(kind:CatalogEntity,id:string,execution:SearchExecution) {
      return read(execution,async client=>{
        const expected=profiles[kind];
        const {rows:[row]}=await client.query<{inspection:Record<string,unknown>|null}>(`
          SELECT catalog_search.inspect_embedding_v1($1,$2,$3,$4,$5,$6) AS inspection`,
        [kind,id,expected?.modelId??null,expected?.configurationHash??null,expected?.artifactSha256??null,
          expected?.profile.dimensions??null]);
        if(!row?.inspection)return null;
        return {embedding:{...row.inspection,expected_profile:expected?{
          model_id:expected.modelId,dimensions:expected.profile.dimensions,
          configuration_hash:expected.configurationHash,artifact_sha256:expected.artifactSha256,
        }:null}};
      });
    },
  };
}

export type ConsoleCatalogReader=ReturnType<typeof createConsoleCatalogReader>;
