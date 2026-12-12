import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import Fastify from "fastify";
import {PGlite} from "@electric-sql/pglite";
import {vector} from "@electric-sql/pglite-pgvector";
import {pg_trgm} from "@electric-sql/pglite/contrib/pg_trgm";
import {pgcrypto} from "@electric-sql/pglite/contrib/pgcrypto";
import type {PoolClient} from "pg";
import {consoleAuthPlugin} from "../console-api/src/http/console-auth.routes.js";
import {consoleDocumentTransformPlugin} from "../console-api/src/http/console-document-transform.routes.js";
import {createDocumentTransformRepository} from "../console-api/src/repositories/console-document-transform.repository.js";
import {createConsoleCatalogReader} from "../console-api/src/repositories/console-catalog.repository.js";
import {createConsoleAliasRepository} from "../console-api/src/repositories/console-aliases.repository.js";
import {registerEmbeddingModel} from "../shared/src/repositories/embedding-backfill.repository.js";
import type {EmbeddingProfile} from "../shared/src/embeddings/embedding.types.js";
import {csrfToken,sessionHash} from "../console-api/src/services/console-credentials.js";
import {sha256,type DemoProductDocument} from "../console-api/src/services/demo-product-document.js";
import {embeddingConfigurationHash} from "../shared/src/config/embedding.config.js";
import {TOOL_AJV_OPTIONS} from "../shared/src/validation/tool-search.validation.js";

test("Console Transform reviews documents and administrator aliases stay scoped and audited",async t=>{
  const bootstrap=new PGlite();
  let image:Blob;
  try {
    await bootstrap.exec("CREATE DATABASE supabase_db_product");
    image=await bootstrap.dumpDataDir();
  } finally {await bootstrap.close();}
  const db=new PGlite({database:"supabase_db_product",loadDataDir:image,extensions:{vector,pg_trgm,pgcrypto}});
  let released=Promise.resolve();
  const catalogAs=(role:"search_document_transform"|"search_alias_admin")=>({
    async connect() {
      await released;
      await db.exec(`SET SESSION AUTHORIZATION ${role}`);
      return {
        async query(sql:string,values?:unknown[]) {
          const result=await db.query(sql,values);
          return {rows:result.rows,rowCount:result.affectedRows};
        },
        release(failed:boolean) {
          released=(async()=>{
            if(failed)await db.exec("ROLLBACK");
            await db.exec("SET SESSION AUTHORIZATION postgres");
          })();
        },
      } as unknown as PoolClient;
    },
  });
  const documentTransform=createDocumentTransformRepository(catalogAs("search_document_transform"));
  const aliases=createConsoleAliasRepository(catalogAs("search_alias_admin"));
  const token="a".repeat(43),otherToken="b".repeat(43),origin="http://127.0.0.1:3000";
  const session={admin:{id:randomUUID(),username:"fixture-admin"},expiresAt:new Date(Date.now()+300_000).toISOString()};
  const app=Fastify({ajv:{customOptions:TOOL_AJV_OPTIONS},genReqId:()=>randomUUID()});
  app.register(consoleAuthPlugin,{prefix:"/admin/api/v1",config:{origin,secureCookies:false},documentTransform,aliases,
    readiness:()=>({catalog:{status:"disabled",checked_at:null},console:{status:"disabled",checked_at:null},embedding:{status:"disabled",checked_at:null}}),
    catalogInspection:{deadlineMs:1000},playground:{service:null,deadlineMs:1000},
    store:{async findAdmin(){return null;},async beginSession(){return null;},async endSession(){},async recordFailure(){},
      async findSession(hash){return [token,otherToken].some(value=>sessionHash(value)===hash)?session:null;}},
  });
  const route="/admin/api/v1/transform/documents";
  async function call(path:string,payload:object,sessionToken=token,csrf=csrfToken(sessionToken)){
    const result=await app.inject({method:"POST",url:`${route}/${path}`,payload,
      headers:{origin,cookie:`search_console_dev=${sessionToken}`,"x-csrf-token":csrf}});
    await released;
    return result;
  }
  async function stored(articleId:number) {
    const {rows:[row]}=await db.query<DemoProductDocument>(`SELECT keyword_text,embedding_text,content_hash,template_version
      FROM product_search_documents WHERE product_id=$1`,[articleId]);
    return row;
  }
  async function vectorStatus() {
    const {rows:[row]}=await db.query<{status:string}>("SELECT status FROM product_embeddings WHERE product_id=100000");
    return row?.status;
  }
  async function insertReadyVector() {
    await db.exec(`INSERT INTO product_embeddings(product_id,model_id,embedding,content_hash,template_version,status,embedded_at)
      SELECT product_id,'EM0001','[1,0,0]'::extensions.vector,content_hash,template_version,'ready',now()
      FROM product_search_documents WHERE product_id=100000
      ON CONFLICT(product_id,model_id) DO UPDATE SET embedding=excluded.embedding,content_hash=excluded.content_hash,
        template_version=excluded.template_version,status=excluded.status,embedded_at=excluded.embedded_at`);
  }
  try {
    await db.exec("CREATE SCHEMA extensions;CREATE EXTENSION vector WITH SCHEMA extensions;CREATE EXTENSION pgcrypto WITH SCHEMA extensions;CREATE EXTENSION pg_trgm WITH SCHEMA extensions");
    for(const file of ["metadata.sql","category-resolution.sql","typed-filters.sql","keyword-products.sql","catalog-facts.sql","embedding-storage.sql"])
      await db.exec(await readFile(`tests/fixtures/${file}`,"utf8"));
    for(const file of ["0001_search_reader_access.sql","0002_metadata_helpers.sql","0003_category_resolution.sql",
       "0004_typed_filter_resolution.sql","0007_embedding_storage_access.sql","0011_console_catalog_inspection.sql","0012_administrator_aliases.sql"]){
      const [up]= (await readFile(`migrations/${file}`,"utf8")).split("-- Down Migration");
      await db.exec(up!);
    }
    await db.exec(`CREATE ROLE search_document_transform LOGIN;
      GRANT catalog_search_reader TO search_document_transform;
      CREATE ROLE search_alias_admin LOGIN;
      GRANT catalog_search_reader TO search_alias_admin;
      DELETE FROM product_search_documents WHERE product_id=100001;
      UPDATE products SET is_mock=false WHERE id=100002;
      UPDATE categories SET aliases=ARRAY['แอดมินทดสอบ','ชื่อเดิม'] WHERE id='TV0108';`);
    await db.exec(await readFile("docs/document-transform-demo-setup.sql","utf8"));
    await db.exec(await readFile("docs/alias-demo-setup.sql","utf8"));
    await db.exec("SET SESSION AUTHORIZATION search_document_transform");
    try {
      await assert.rejects(db.exec("UPDATE public.products SET price=0"),{code:"42501"});
      await assert.rejects(db.exec("UPDATE public.categories SET aliases='{}'"),{code:"42501"});
      await assert.rejects(db.exec("UPDATE public.product_embeddings SET status='stale'"),{code:"42501"});
      const denied=await db.exec("UPDATE public.product_search_documents SET keyword_text='hidden' WHERE product_id=100002");
      assert.equal(denied[0]?.affectedRows,0);
    } finally {await db.exec("SET SESSION AUTHORIZATION postgres");}

    const profile:EmbeddingProfile={provider:"llama_cpp",model:"fixture",dimensions:3,distanceMetric:"cosine",version:"fixture-v1",
      pooling:"last",normalization:"server_l2",contextTokens:2048,runtimeVersion:"fixture-build",artifact:"fixture.gguf",
      query:{prefix:""},document:{prefix:""}};
    await db.exec("BEGIN");
    await registerEmbeddingModel(db as unknown as PoolClient,"EM0001",profile,"a".repeat(64));
    await db.exec("COMMIT");
    await insertReadyVector();

    assert.equal((await call("preview",{article_ids:[100000]},token,"wrong")).statusCode,403);
    assert.equal((await call("preview",{article_ids:[100000]}, "c".repeat(43))).statusCode,401);
    for(const ids of [[100000,100000],[100002],[106045],[199999]])assert.equal((await call("preview",{article_ids:ids})).statusCode,400);

    const before=await stored(100000);
    const preview=await call("preview",{article_ids:[100001,100000]});
    assert.equal(preview.statusCode,200,preview.body);
    const reviewed=preview.json();
    const [first,second]=reviewed.items;
    assert.equal(reviewed.mapping.alias_source,"catalog_category");
    assert.equal(first.raw.article_id,100000);
    assert.equal(first.status,"changed");
    assert.equal(second.status,"new");
    assert.equal(second.before,null);
    assert.equal(first.output.content_hash,sha256(first.output.embedding_text));
    assert.match(first.output.keyword_text,/แอดมินทดสอบ/);
    assert.doesNotMatch(first.output.embedding_text,/แอดมินทดสอบ|20000/);
    assert.deepEqual(await stored(100000),before);
    assert.equal(await stored(100001),undefined);
    assert.equal(await vectorStatus(),"ready");
    assert.equal((await call("apply",{preview_token:reviewed.preview_token},otherToken)).statusCode,409);

    // Price can change after preview: raw price is visible, but it does not affect the documents.
    await db.exec("UPDATE products SET price=21990 WHERE id=100000");
    const apply=await call("apply",{preview_token:reviewed.preview_token});
    assert.equal(apply.statusCode,200,apply.body);
    assert.equal(apply.json().changed,2);
    assert.deepEqual(await stored(100000),first.output);
    assert.equal(await vectorStatus(),"stale");
    assert.equal((await call("apply",{preview_token:reviewed.preview_token})).json().changed,0);
    await insertReadyVector();

    await db.exec("UPDATE products SET price=22990 WHERE id=100000");
    const priceOnly=(await call("preview",{article_ids:[100000]})).json();
    assert.equal(priceOnly.items[0].raw.price,22990);
    assert.deepEqual(priceOnly.items[0].changed_fields,[]);
    assert.equal((await call("apply",{preview_token:priceOnly.preview_token})).json().changed,0);
    assert.equal(await vectorStatus(),"ready");

    await db.exec("UPDATE categories SET aliases=array_append(aliases,'ชื่อเพิ่มเติม') WHERE id='TV0108'");
    const aliasOnly=(await call("preview",{article_ids:[100000]})).json();
    assert.deepEqual(aliasOnly.items[0].changed_fields,["keyword_text"]);
    assert.equal((await call("apply",{preview_token:aliasOnly.preview_token})).json().changed,1);
    assert.equal(await vectorStatus(),"ready");
    assert.match(String((await stored(100000))?.keyword_text),/ชื่อเพิ่มเติม/);
    assert.deepEqual((await db.query("SELECT aliases FROM categories WHERE id='TV0108'")).rows[0],
      {aliases:["แอดมินทดสอบ","ชื่อเดิม","ชื่อเพิ่มเติม"]});

    const outdated=(await call("preview",{article_ids:[100000]})).json();
    const previous=await stored(100000);
    await db.exec("UPDATE products SET name_th='ชื่อใหม่' WHERE id=100000");
    assert.equal((await call("apply",{preview_token:outdated.preview_token})).statusCode,409);
    assert.deepEqual(await stored(100000),previous);
    const content=(await call("preview",{article_ids:[100000]})).json();
    assert.ok(content.items[0].changed_fields.includes("content_hash"));
    assert.equal((await call("apply",{preview_token:content.preview_token})).json().changed,1);
    assert.equal(await vectorStatus(),"stale");

    await t.test("alias CRUD merges legacy read-only labels with scoped administrator labels and records revisions",async()=>{
      const base="/admin/api/v1/aliases";
      async function aliasCall(path:string,body?:object,csrf=csrfToken(token)) {
        const result=await app.inject({method:body?"POST":"GET",url:base+path,payload:body,
          headers:{origin,cookie:`search_console_dev=${token}`,"x-csrf-token":csrf}});
        await released;
        return result;
      }
      const scope={category_id:"TV0108",attribute_id:null};
      const listed=await aliasCall("?category_id=TV0108");
      assert.equal(listed.statusCode,200,listed.body);
      assert.deepEqual(listed.json().items,[]);
      assert.ok(listed.json().legacy.some((item:{origin:string;label:string})=>item.origin==="legacy" && item.label==="ชื่อเพิ่มเติม"));
      assert.equal((await aliasCall("",{...scope,label:"คำทดสอบ"},"bad")).statusCode,403);
      assert.equal((await aliasCall("",{...scope,label:"ชื่อเพิ่มเติม"})).statusCode,409);
      assert.equal((await aliasCall("",{...scope,label:"  XY0001 "})).statusCode,400);
      const metadataBefore=(await db.query("SELECT catalog_search.metadata_version() AS version")).rows[0];
      const created=await aliasCall("",{...scope,label:" Demo    Alias "});
      assert.equal(created.statusCode,201,created.body);
      const alias=created.json().alias;
      assert.equal(alias.normalized,"demo alias");
      assert.notDeepEqual((await db.query("SELECT catalog_search.metadata_version() AS version")).rows[0],metadataBefore);
      assert.equal((await aliasCall("",{...scope,label:"demo alias"})).statusCode,409);
      const {rows:[candidate]}=await db.query(`SELECT category_id,match_source,match_kind
        FROM catalog_search.category_candidates('DEMO alias')`);
      assert.deepEqual(candidate,{category_id:"TV0108",match_source:"alias",match_kind:"exact"});

      const keyword=(await call("preview",{article_ids:[100000]})).json().items[0];
      assert.deepEqual(keyword.raw.administrator_aliases,[" Demo    Alias "]);
      assert.ok(keyword.raw.category_aliases.includes("ชื่อเพิ่มเติม"));
      assert.deepEqual(keyword.changed_fields,["keyword_text"]);

      const updated=await aliasCall(`/${alias.id}/edit`,{version:1,label:"ชื่อเรียกใหม่"});
      assert.equal(updated.statusCode,200,updated.body);
      assert.equal(updated.json().alias.version,2);
      assert.equal((await aliasCall(`/${alias.id}/edit`,{version:1,label:"stale edit"})).statusCode,409);
      await db.exec("UPDATE products SET price=1 WHERE id=100000");
      assert.equal((await aliasCall("?category_id=TV0108")).json().items[0].label,"ชื่อเรียกใหม่");
      assert.equal((await aliasCall(`/${alias.id}/deactivate`,{version:2})).json().alias.active,false);
      assert.equal((await db.query("SELECT * FROM catalog_search.category_label_matches('ชื่อเรียกใหม่')")).rows.length,0);
      const history=await aliasCall(`/${alias.id}/events`);
      assert.equal(history.statusCode,200,history.body);
      assert.deepEqual(history.json().events.map(({operation,version}:{operation:string;version:number})=>[operation,version]),
        [["deactivate",3],["edit",2],["create",1]]);
      assert.ok(history.json().events.every((event:{actor_id:string})=>event.actor_id===session.admin.id));

      const attribute=await aliasCall("",{category_id:"TV0108",attribute_id:"AT0048",label:"ขนาดจอทดสอบ"});
      assert.equal(attribute.statusCode,201,attribute.body);
      assert.equal((await aliasCall("",{category_id:"TV0108",attribute_id:"AT0006",label:"ขนาดจอทดสอบ"})).statusCode,409);
      assert.equal((await aliasCall("",{category_id:"TV0108",attribute_id:"AT9999",label:"unknown target"})).statusCode,404);
      const {rows:[match]}=await db.query("SELECT attribute_id FROM catalog_search.attribute_label_matches('TV0108','ขนาดจอทดสอบ')");
      assert.deepEqual(match,{attribute_id:"AT0048"});
      assert.equal((await db.query("SELECT * FROM catalog_search.attribute_label_matches('TV0109','ขนาดจอทดสอบ')")).rows.length,0);
      const {rows:[spec]}=await db.query<{value:{attribute_id:string}}>(`SELECT catalog_search.resolve_spec('TV0108',
        '{"attribute_query":"ขนาดจอทดสอบ","op":"eq","value":55,"unit":"inch"}'::jsonb,0) AS value`);
      assert.equal(spec?.value.attribute_id,"AT0048");
      assert.deepEqual((await db.query("SELECT aliases FROM categories WHERE id='TV0108'")).rows[0],
        {aliases:["แอดมินทดสอบ","ชื่อเดิม","ชื่อเพิ่มเติม"]});
    });
    await t.test("project documents replace only the earlier catalog format and protect v5 on retry",async()=>{
      await db.exec(`DROP POLICY demo_transform_insert ON public.product_search_documents;
        DROP POLICY demo_transform_update ON public.product_search_documents;
        DROP POLICY demo_transform_mock_guard ON public.product_search_documents;
        REVOKE CREATE ON SCHEMA public FROM PUBLIC;
        CREATE TABLE dataset_admin.product_search_terms(id text PRIMARY KEY,product_id integer NOT NULL,term text NOT NULL);
        ALTER TABLE dataset_admin.product_search_terms ENABLE ROW LEVEL SECURITY;
        INSERT INTO dataset_admin.product_search_terms VALUES('KW000001',100000,'คำค้นทดสอบ'),('KW000002',106045,'draft only');
        UPDATE public.product_search_documents SET template_version='catalog6045-20261009-v1' WHERE product_id=100000;
        INSERT INTO public.product_content_overrides(product_id,section_type,title,applicability,items,display_order)
        SELECT 100000,key,key,'applicable',jsonb_build_array(jsonb_build_object('text',val)),20+pos
        FROM (VALUES ('uses','สำหรับดูหนัง',1),('ideal_users','ผู้ชมภาพยนตร์',2),
         ('compatibility','ใช้สาย HDMI',3),('limitations','ไม่กันน้ำ',4)) AS input(key,val,pos);`);
      await db.exec(await readFile("docs/product-v5-document-writer-setup.sql","utf8"));
      await insertReadyVector();
      const project=Fastify({genReqId:()=>randomUUID()});
      project.register(consoleDocumentTransformPlugin,{documentTransform:createDocumentTransformRepository(catalogAs("search_document_transform"),"project"),
        origin,async authorize(){return {token};}});
      async function projectCall(path:string,payload?:object){
        const result=await project.inject({method:payload?"POST":"GET",url:path,payload,headers:{origin,"x-csrf-token":csrfToken(token)}});
        await released;
        return result;
      }
      try {
        const reader=createConsoleCatalogReader(catalogAs("search_document_transform"),async()=>{},{
          product:{modelId:"EM0001",profile,configurationHash:embeddingConfigurationHash(profile),artifactSha256:"a".repeat(64)},
          category:null,
        });
        const execution={signal:new AbortController().signal,remainingMs:()=>5_000};
        assert.deepEqual(await reader.projectEmbeddingCandidates(99999,10,execution),{total:0,ids:[],next_after:null});
        await released;
        assert.equal(await reader.reviewProductEmbeddings([100000],execution,true),null);
        await released;
        assert.deepEqual((await projectCall("/candidates?limit=1")).json().ids,[100000]);
        const run_id=randomUUID();
        const reviewed=await projectCall("/preview",{article_ids:[100000],run_id});
        assert.equal(reviewed.statusCode,200,reviewed.body);
        const item=reviewed.json().items[0];
        assert.equal(item.output.template_version,"product-v5-project-models");
        assert.match(item.output.embedding_text,/^สินค้า: ชื่อใหม่\nหมวด: .+\nการใช้งาน: สำหรับดูหนัง/m);
        assert.match(item.output.keyword_text,/คำค้นทดสอบ$/);
        assert.equal((await stored(100000))?.template_version,"catalog6045-20261009-v1");
        const preview_token=reviewed.json().preview_token;
        const applied=await projectCall("/apply",{preview_token});
        assert.equal(applied.statusCode,200,applied.body);
        assert.equal(applied.json().changed,1);
        assert.equal(await vectorStatus(),"stale");
        assert.equal((await projectCall("/apply",{preview_token})).json().changed,0);
        assert.deepEqual((await projectCall("/history")).json().items.map(({run_id,changed}:{run_id:string;changed:number})=>
          ({run_id,changed})),[{run_id,changed:1}]);
        assert.deepEqual(await reader.projectEmbeddingCandidates(99999,10,execution),{total:1,ids:[100000],next_after:null});
        await released;
        assert.equal((await projectCall("/candidates")).json().total,0);
        await db.exec("SET SESSION AUTHORIZATION search_document_transform");
        try {
          const protectedRow=await db.exec("UPDATE public.product_search_documents SET keyword_text='overwrite' WHERE product_id=100000");
          assert.equal(protectedRow[0]?.affectedRows,0);
          await assert.rejects(db.exec("UPDATE public.products SET name_th='overwrite'"),{code:"42501"});
          assert.deepEqual((await db.query("SELECT term FROM dataset_admin.product_search_terms")).rows,[{term:"คำค้นทดสอบ"}]);
        } finally {await db.exec("SET SESSION AUTHORIZATION postgres");}
      } finally {await project.close();}
    });
  } finally {
    try {await app.close();}
    finally {await released;await db.close();}
  }
});
