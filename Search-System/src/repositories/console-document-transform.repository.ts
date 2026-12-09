import type {Pool,PoolClient} from "pg";
import {databaseErrorCode} from "../database/postgres.js";
import {buildDemoProductDocument,documentMapping,documentTextLimit,InvalidTransformSelection,sha256,type DemoProductDocument} from
  "../services/demo-product-document.js";
import {createProductFactsRepository} from "./product-facts.repository.js";

export class DocumentTransformConflict extends Error {}
type Database=Pick<Pool,"connect">;
type StoredDocument={product_id:number} & DemoProductDocument;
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
    if(databaseErrorCode(error)==="40001")throw new DocumentTransformConflict();
    throw error;
  } finally {client.release(!reusable);}
}

async function readPlan(client:PoolClient,ids:readonly number[]) {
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
  const {rows:stored}=await client.query<StoredDocument>(`SELECT product_id,keyword_text,embedding_text,content_hash,template_version
    FROM public.product_search_documents WHERE product_id=ANY($1::integer[])`,[ids]);
  const storedById=new Map(stored.map(({product_id,...document})=>[product_id,document]));
  const items=details.map(detail=>{
    const {article_id,category_id}=detail.product;
    const {raw,output}=buildDemoProductDocument(detail,aliasById.get(category_id)??[],adminAliasById.get(category_id)??[]);
    const before=storedById.get(article_id)??null;
    if(before && documentFields.some(field=>Buffer.byteLength(before[field])>documentTextLimit))throw new InvalidTransformSelection();
    const changed_fields=documentFields.filter(field=>before?.[field]!==output[field]);
    const status=before?(changed_fields.length?"changed":"unchanged"):"new";
    return {raw,output,before,changed_fields,status};
  });
  return {
    mapping:documentMapping,items,
    // Include exact text, not just the embedding hash: keyword-only edits must be reviewed too.
    beforeFingerprint:sha256(JSON.stringify(items.map(item=>[item.raw.article_id,item.before]))),
    outputFingerprint:sha256(JSON.stringify(items.map(item=>[item.raw.article_id,item.output]))),
  };
}

export function createDocumentTransformRepository(database:Database) {
  return {
    preview(ids:readonly number[]) {
      const ordered=[...new Set(ids)].sort((a,b)=>a-b);
      if(!ordered.length || ordered.length!==ids.length || ordered.length>10)throw new InvalidTransformSelection();
      return transaction(database,true,client=>readPlan(client,ordered));
    },
    apply(ids:readonly number[],beforeFingerprint:string,outputFingerprint:string) {
      return transaction(database,false,async client=>{
        const plan=await readPlan(client,ids);
        if(plan.outputFingerprint!==outputFingerprint)throw new DocumentTransformConflict();
        const changes=plan.items.filter(item=>item.changed_fields.length);
        if(!changes.length)return {changed:0};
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
        return {changed:changes.length};
      });
    },
  };
}

export type DocumentTransformRepository=ReturnType<typeof createDocumentTransformRepository>;
