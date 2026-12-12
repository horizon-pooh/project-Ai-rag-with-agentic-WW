import type {Pool,PoolClient} from "pg";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";
import {buildDemoProductDocument,documentMapping,documentTextLimit,InvalidTransformSelection,sha256,type DemoProductDocument} from
  "../services/demo-product-document.js";
import {createProductFactsRepository} from "../../../shared/src/repositories/product-facts.repository.js";
import {buildProjectProductDocument,projectDocumentMapping,replaceableProjectTemplate} from "../services/project-product-document.js";

export class DocumentTransformConflict extends Error {}
type Database=Pick<Pool,"connect">;
type StoredDocument={product_id:number} & DemoProductDocument;
export type DocumentTemplate="demo"|"project";
const documentFields=["keyword_text","embedding_text","content_hash","template_version"] as const;

async function transaction<T>(database:Database,readOnly:boolean,work:(client:PoolClient)=>Promise<T>):Promise<T> {
  const client=await database.connect();
  let reusable=false;
  try {
    await client.query(readOnly?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN ISOLATION LEVEL SERIALIZABLE");
    const {rows:[identity]}=await client.query<{ok:boolean}>(`SELECT
      current_database()='supabase_db_product' AND current_user='search_document_transform' AND session_user=current_user
      AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND pg_has_role(current_user,'catalog_search_reader','USAGE')
      AND NOT EXISTS (SELECT 1 FROM pg_roles parent WHERE parent.oid<>r.oid AND parent.rolname<>'catalog_search_reader'
        AND pg_has_role(r.oid,parent.oid,'MEMBER'))
      AND NOT has_schema_privilege(r.oid,'public','CREATE')
      AND row_security_active('public.products'::regclass) AND row_security_active('public.product_search_documents'::regclass)
      AND NOT EXISTS (SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
        WHERE n.nspname='public' AND t.relkind IN ('r','p','v') AND t.relname<>'product_search_documents'
          AND (has_any_column_privilege(r.oid,t.oid,'INSERT,UPDATE') OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE')))
      AS ok FROM pg_roles r WHERE r.rolname=current_user`);
    if(!identity?.ok)throw new Error("Unexpected document transform database identity");
    const result=await work(client);
    await client.query("COMMIT");
    reusable=true;
    return result;
  } catch(error) {
    if(databaseErrorCode(error)==="40001")throw Object.assign(new DocumentTransformConflict(),{code:"40001"});
    throw error;
  } finally {client.release(!reusable);}
}

async function readDemoDocuments(client:PoolClient,ids:readonly number[]){
  const details=await createProductFactsRepository(client).findManyWithEvidence(ids);
  if(details.length!==ids.length || details.some(item=>!item.product.is_mock))throw new InvalidTransformSelection();
  const categories=details.map(item=>item.product.category_id);
  const {rows:aliases}=await client.query<{id:string;aliases:string[]|null}>(`SELECT id,aliases FROM public.categories
    WHERE id=ANY($1::text[])`,[categories]);
  const aliasById=new Map(aliases.map(row=>[row.id,row.aliases??[]]));
  const {rows:[availability]}=await client.query<{available:boolean}>(
    "SELECT to_regclass('catalog_search.administrator_aliases') IS NOT NULL AS available");
  const adminAliases=availability?.available?(await client.query<{category_id:string;labels:string[]}>(`
    SELECT category_id,array_agg(label ORDER BY label COLLATE "C") AS labels FROM catalog_search.administrator_aliases
    WHERE active AND attribute_id IS NULL AND category_id=ANY($1::text[]) GROUP BY category_id`,[categories])).rows:[];
  const adminAliasById=new Map(adminAliases.map(row=>[row.category_id,row.labels]));
  return details.map(detail=>buildDemoProductDocument(detail,aliasById.get(detail.product.category_id)??[],
    adminAliasById.get(detail.product.category_id)??[]));
}

async function readProjectDocuments(client:PoolClient,ids:readonly number[]){
  const details=await createProductFactsRepository(client).findManyWithContent(ids);
  if(details.length!==ids.length)throw new InvalidTransformSelection();
  const {rows}=await client.query<{id:number;path:string[];brand:string;terms:string[]}>(`
    WITH RECURSIVE ancestors AS (
      SELECT p.id,c.parent_id,ARRAY[c.name_th] AS path,1 AS depth
      FROM public.products p JOIN public.categories c ON c.id=p.category_id
      WHERE p.id=ANY($1::integer[]) AND p.status='published'
      UNION ALL
      SELECT a.id,c.parent_id,array_prepend(c.name_th,a.path),a.depth+1
      FROM ancestors a JOIN public.categories c ON c.id=a.parent_id WHERE a.depth<3
    )
    SELECT a.id,a.path,coalesce(nullif(b.name_th,''),b.name) AS brand,
      ARRAY(SELECT t.term FROM dataset_admin.product_search_terms t WHERE t.product_id=a.id ORDER BY t.id COLLATE "C") AS terms
    FROM ancestors a JOIN public.products p ON p.id=a.id JOIN public.brands b ON b.id=p.brand_id
    WHERE a.parent_id IS NULL`,[ids]);
  const context=new Map(rows.map(row=>[row.id,row]));
  const {rows:attributes}=await client.query<{id:string;code:string}>(`SELECT id,code FROM public.attribute_definitions
    WHERE id=ANY($1::text[])`,[[...new Set(details.flatMap(item=>item.specifications.map(spec=>spec.attribute_id)))]]);
  const attributeCodes=new Map(attributes.map(row=>[row.id,row.code]));
  return details.map(detail=>{
    const row=context.get(detail.product.article_id);
    if(!row)throw new InvalidTransformSelection();
    return buildProjectProductDocument(detail,{categoryPath:row.path,brandName:row.brand,terms:row.terms,attributeCodes});
  });
}

async function readPlan(client:PoolClient,ids:readonly number[],template:DocumentTemplate) {
  const documents=await (template==="project"?readProjectDocuments:readDemoDocuments)(client,ids);
  const {rows:stored}=await client.query<StoredDocument>(`SELECT product_id,keyword_text,embedding_text,content_hash,template_version
    FROM public.product_search_documents WHERE product_id=ANY($1::integer[])`,[ids]);
  const storedById=new Map(stored.map(({product_id,...document})=>[product_id,document]));
  const items=documents.map(({raw,output})=>{
    const before=storedById.get(raw.article_id)??null;
    if(before && documentFields.some(field=>Buffer.byteLength(before[field])>documentTextLimit))throw new InvalidTransformSelection();
    const changed_fields=documentFields.filter(field=>before?.[field]!==output[field]);
    const status=before?(changed_fields.length?"changed":"unchanged"):"new";
    return {raw,output,before,changed_fields,status};
  });
  return {
    mapping:template==="project"?projectDocumentMapping:documentMapping,items,
    // Include exact text, not just the embedding hash: keyword-only edits must be reviewed too.
    beforeFingerprint:sha256(JSON.stringify(items.map(item=>[item.raw.article_id,item.before]))),
    outputFingerprint:sha256(JSON.stringify(items.map(item=>[item.raw.article_id,item.output]))),
  };
}

export function createDocumentTransformRepository(database:Database,template:DocumentTemplate="demo") {
  return {
    template,
    history() {
      return transaction(database,true,async client=>{
        const {rows}=await client.query<{run_id:string;changed:number;updated_at:Date}>(`
          SELECT run_id,sum(changed)::int AS changed,max(recorded_at) AS updated_at
          FROM catalog_search.document_transform_receipts GROUP BY run_id
          ORDER BY updated_at DESC,run_id LIMIT 20`);
        return rows;
      });
    },
    receipt(runId:string,requestId:string):Promise<number|null> {
      return transaction(database,true,async client=>{
        const {rows:[row]}=await client.query<{changed:number}>(`
          SELECT changed FROM catalog_search.document_transform_receipts WHERE run_id=$1 AND request_id=$2`,
        [runId,requestId]);
        return row?.changed??null;
      });
    },
    candidates(after:number,limit:number) {
      return transaction(database,true,async client=>{
        const {rows:[row]}=await client.query<{total:number;ids:number[];next_after:number|null}>(`
          WITH eligible AS MATERIALIZED (
            SELECT p.id FROM public.products p
            LEFT JOIN public.product_search_documents d ON d.product_id=p.id
            WHERE p.id BETWEEN 100000 AND 199999 AND p.status='published' AND
              (CASE WHEN $3::boolean THEN d.product_id IS NULL OR d.template_version=$4
                ELSE p.is_mock AND coalesce(d.embedding_text,'') !~ '[^[:space:]]' END)
          ), page AS (
            SELECT id FROM eligible WHERE id>$1 ORDER BY id LIMIT $2
          )
          SELECT (SELECT count(*)::int FROM eligible) AS total,
            ARRAY(SELECT id FROM page ORDER BY id) AS ids,
            CASE WHEN EXISTS(SELECT 1 FROM eligible WHERE id>(SELECT max(id) FROM page))
              THEN (SELECT max(id) FROM page) END AS next_after`,
          [after,limit,template==="project",replaceableProjectTemplate]);
        if(!row)throw new Error("Missing document candidates");
        return row;
      });
    },
    preview(ids:readonly number[]) {
      const ordered=[...new Set(ids)].sort((a,b)=>a-b);
      if(!ordered.length || ordered.length!==ids.length || ordered.length>10)throw new InvalidTransformSelection();
      return transaction(database,true,client=>readPlan(client,ordered,template));
    },
    apply(ids:readonly number[],beforeFingerprint:string,outputFingerprint:string,receipt?:{requestId:string;runId:string}) {
      return transaction(database,false,async client=>{
        const plan=await readPlan(client,ids,template);
        if(plan.outputFingerprint!==outputFingerprint)throw new DocumentTransformConflict();
        const changes=plan.items.filter(item=>item.changed_fields.length);
        if(!changes.length)return {changed:0};
        if(template==="project" && changes.some(item=>item.before && item.before.template_version!==replaceableProjectTemplate))
          throw new DocumentTransformConflict();
        if(plan.beforeFingerprint!==beforeFingerprint)throw new DocumentTransformConflict();
        const result=await client.query(`INSERT INTO public.product_search_documents AS d
          (product_id,keyword_text,embedding_text,content_hash,template_version)
          SELECT product_id,keyword_text,embedding_text,content_hash,template_version
          FROM jsonb_to_recordset($1::jsonb) AS input(product_id int,keyword_text text,embedding_text text,content_hash text,template_version text)
          ORDER BY product_id
          ON CONFLICT(product_id) DO UPDATE SET keyword_text=excluded.keyword_text,embedding_text=excluded.embedding_text,
            content_hash=excluded.content_hash,template_version=excluded.template_version
          WHERE (d.keyword_text,d.embedding_text,d.content_hash,d.template_version) IS DISTINCT FROM
            (excluded.keyword_text,excluded.embedding_text,excluded.content_hash,excluded.template_version)`,
        [JSON.stringify(changes.map(item=>({product_id:item.raw.article_id,...item.output})))]);
        if(result.rowCount!==changes.length)throw new DocumentTransformConflict();
        if(template==="project" && receipt)await client.query(`
          INSERT INTO catalog_search.document_transform_receipts(request_id,run_id,changed) VALUES($1,$2,$3)`,
        [receipt.requestId,receipt.runId,changes.length]);
        return {changed:changes.length};
      });
    },
  };
}

export type DocumentTransformRepository=ReturnType<typeof createDocumentTransformRepository>;
