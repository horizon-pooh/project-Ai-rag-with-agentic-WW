import {execFile,spawn,type ChildProcess} from "node:child_process";
import {randomBytes,randomUUID} from "node:crypto";
import {once} from "node:events";
import {access,mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {promisify} from "node:util";
import Fastify from "fastify";
import {Client,type PoolClient} from "pg";
import {buildApp} from "../../shared/src/app.js";
import {embeddingConfigurationHash,readEmbeddingConfiguration} from "../../shared/src/config/embedding.config.js";
import {applyMigrations,migrateConsoleUp} from "../../shared/src/database/migrations.js";
import {applyConsoleContainerApiEnvironment} from "../../console-api/src/deployment/console-container-config.js";
import {registerEmbeddingModel} from "../../shared/src/repositories/embedding-backfill.repository.js";
import {hashAdminPassword} from "../../console-api/src/services/console-credentials.js";

const exec=promisify(execFile);
const origin="http://127.0.0.1:3192";
const fixtureTemp=await mkdtemp(join(tmpdir(),"search-console-e2e-"));
const directory=join(fixtureTemp,"postgres");
const clients:Client[]=[];
const model=Fastify({logger:false});
const artifact="a".repeat(64);
const writeTools=process.env.CONSOLE_E2E_READ_ONLY==="1"?"false":"true";
const batchDemo=process.env.CONSOLE_E2E_BATCH_DEMO==="1";
const projectPreview=process.env.CONSOLE_E2E_PROJECT_DOCS==="1";
let api:ReturnType<typeof buildApp>|undefined,worker:ChildProcess|undefined,consoleAdmin:Client|undefined;
let postgresStarted=false,workerOperation=Promise.resolve(),ending=false;

async function freePort() {
  const server=createServer();
  await new Promise<void>((done,fail)=>server.once("error",fail).listen(0,"127.0.0.1",done));
  const address=server.address();
  await new Promise<void>((done,fail)=>server.close(error=>error?fail(error):done()));
  if(!address || typeof address==="string")throw new Error("Unable to reserve a fixture port");
  return address.port;
}

function startWorker() {
  worker=spawn(process.execPath,["--import",import.meta.resolve("tsx"),resolve("console-api/src/scripts/run-console-worker.ts")],{
    cwd:fixtureTemp,
    env:{PATH:process.env.PATH,CONSOLE_WORKER_CONFIG_FILE:join(fixtureTemp,"worker.json")},
    stdio:["ignore","inherit","inherit"],
  });
}

async function stopWorker() {
  const running=worker;
  worker=undefined;
  if(!running || running.exitCode!==null || running.signalCode!==null)return;
  const stopped=once(running,"exit");
  running.kill("SIGTERM");
  const force=setTimeout(()=>running.kill("SIGKILL"),4_000);
  try {await stopped;}
  finally {clearTimeout(force);}
}

const stop=new AbortController();
const shutdown=()=>{ending=true;stop.abort();};
process.once("SIGINT",shutdown);
process.once("SIGTERM",shutdown);
const deadline=setTimeout(shutdown,20*60_000).unref();

try {
  await access("frontend/dist/index.html");
  const port=await freePort();
  const password=()=>randomBytes(18).toString("hex");
  const rootPassword=password(),passwordFile=join(fixtureTemp,"postgres-password");
  await writeFile(passwordFile,rootPassword,{mode:0o600});
  await exec("initdb",["-D",directory,"-U","console_fixture_root","--auth-local=trust","--auth-host=scram-sha-256",`--pwfile=${passwordFile}`]);
  await exec("pg_ctl",["-D",directory,"-l",join(fixtureTemp,"postgres.log"),"-o",
    `-h 127.0.0.1 -p ${port} -k '${fixtureTemp.replaceAll("'","'\\''")}'`,"-w","start"]);
  postgresStarted=true;

  const connect=async(database:string,user="console_fixture_root",secret=rootPassword)=>{
    const client=new Client({host:"127.0.0.1",port,user,password:secret,database,connectionTimeoutMillis:5_000});
    clients.push(client);
    await client.connect();
    return client;
  };
  const root=await connect("postgres");
  const rolePasswords={
    search_console_migrator:password(),search_console_api:password(),search_console_worker:password(),
    search_api:password(),embedding_worker:password(),search_price_sync:password(),search_document_transform:password(),
    search_alias_admin:password(),search_telemetry_writer:password(),
  };
  await root.query(`CREATE ROLE search_console_migrator LOGIN; CREATE ROLE search_console_api LOGIN;
    CREATE ROLE search_console_worker LOGIN; CREATE ROLE search_telemetry_writer LOGIN;
    CREATE ROLE search_price_sync LOGIN; CREATE ROLE search_document_transform LOGIN;
    CREATE ROLE search_alias_admin LOGIN`);
  await root.query("CREATE DATABASE search_console OWNER search_console_migrator");
  await root.query("CREATE DATABASE supabase_db_product");
  await root.query(`REVOKE ALL ON DATABASE search_console FROM PUBLIC;
    REVOKE ALL ON DATABASE supabase_db_product FROM PUBLIC;
    GRANT CONNECT ON DATABASE search_console TO search_console_api,search_console_worker,search_telemetry_writer;
    GRANT CONNECT ON DATABASE supabase_db_product TO search_price_sync,search_document_transform,search_alias_admin`);
  for(const role of ["search_console_migrator","search_console_api","search_console_worker","search_telemetry_writer"] as const)
    await root.query(`ALTER ROLE ${role} PASSWORD '${rolePasswords[role]}'`);
  const migrator=await connect("search_console","search_console_migrator",rolePasswords.search_console_migrator);
  await migrateConsoleUp(migrator,resolve("migrations-console"));
  consoleAdmin=await connect("search_console");
  await consoleAdmin.query("INSERT INTO search_console.admin_users(id,username,password_hash) VALUES($1,$2,$3)",
    [randomUUID(),"console-e2e",await hashAdminPassword("console-e2e-fixture-only")]);

  const catalog=await connect("supabase_db_product");
  await catalog.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC; CREATE SCHEMA extensions;
    CREATE EXTENSION vector WITH SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    CREATE EXTENSION pg_trgm WITH SCHEMA extensions`);
  for(const file of ["metadata","category-resolution","typed-filters","keyword-products","catalog-facts","embedding-storage"])
    await catalog.query(await readFile(`tests/fixtures/${file}.sql`,"utf8"));
  await applyMigrations(catalog,resolve("migrations"),"up");
  for(const role of ["search_api","embedding_worker","search_price_sync","search_document_transform","search_alias_admin"] as const)
    await root.query(`ALTER ROLE ${role} PASSWORD '${rolePasswords[role]}'; GRANT CONNECT ON DATABASE supabase_db_product TO ${role}`);
  await root.query("GRANT catalog_search_reader TO search_document_transform,search_alias_admin");
  for(const script of projectPreview?["price-sync","alias"]:["price-sync","document-transform","alias"])
    await catalog.query(await readFile(`docs/${script}-demo-setup.sql`,"utf8"));
  if(projectPreview){
    await catalog.query(`
      CREATE TABLE dataset_admin.product_search_terms(id text PRIMARY KEY,product_id integer NOT NULL,term text NOT NULL);
      ALTER TABLE dataset_admin.product_search_terms ENABLE ROW LEVEL SECURITY;
      INSERT INTO dataset_admin.product_search_terms VALUES('KW000001',100002,'ทีวีทดสอบ');
      UPDATE public.product_search_documents SET template_version='catalog6045-20261009-v1'
        WHERE product_id IN (100001,100002);
      INSERT INTO public.product_content_overrides(product_id,section_type,title,applicability,items,display_order)
      SELECT p.id,key,key,'applicable',jsonb_build_array(jsonb_build_object('text',val)),20+pos
      FROM (VALUES ('uses','สำหรับดูหนัง',1),('ideal_users','ผู้ชมภาพยนตร์',2),
         ('compatibility','ใช้สาย HDMI',3),('limitations','ไม่กันน้ำ',4)) AS input(key,val,pos)
      CROSS JOIN (VALUES (100001),(100002)) AS p(id);`);
    await catalog.query(await readFile("docs/product-v5-document-writer-setup.sql","utf8"));
  }

  model.get("/v1/models",async()=>({data:[{id:"console-e2e-fixture",meta:{n_embd:3,n_ctx:2048}}]}));
  model.get("/props",async()=>({build_info:"fixture-build",model_path:"fixture.gguf",default_generation_settings:{n_ctx:2048}}));
  model.post("/tokenize",async()=>({tokens:[1,2,3,4]}));
  model.post<{Body:{input:string[]}}>("/v1/embeddings",async request=>{
    const data=request.body.input.map((_,index)=>({object:"embedding",index,embedding:[1,0,0]}));
    return {object:"list",model:"console-e2e-fixture",data,usage:{prompt_tokens:4*data.length,total_tokens:4*data.length}};
  });
  const modelOrigin=await model.listen({host:"127.0.0.1",port:0});
  const modelEnv={
    EMBEDDING_PROVIDER:"llama_cpp",EMBEDDING_BASE_URL:`${modelOrigin}/v1`,EMBEDDING_MODEL:"console-e2e-fixture",
    EMBEDDING_ARTIFACT:"fixture.gguf",EMBEDDING_RUNTIME_VERSION:"fixture-build",EMBEDDING_CONFIG_VERSION:"fixture-v1",
    EMBEDDING_DIMENSIONS:"3",EMBEDDING_CONTEXT_TOKENS:"2048",EMBEDDING_DISTANCE_METRIC:"cosine",
    EMBEDDING_POOLING:"last",EMBEDDING_NORMALIZATION:"server_l2",EMBEDDING_ARTIFACT_SHA256:artifact,
  };
  const {profile}=readEmbeddingConfiguration(modelEnv);
  await catalog.query("BEGIN");
  await registerEmbeddingModel(catalog as unknown as PoolClient,"EM0001",profile,artifact);
  await catalog.query("COMMIT");
  // Begin with full vector coverage for TV0108; changing its source later must invalidate the vector.
  await catalog.query(`INSERT INTO product_embeddings(product_id,model_id,embedding,content_hash,template_version,status,embedded_at)
    SELECT d.product_id,'EM0001','[1,0,0]'::extensions.vector,d.content_hash,d.template_version,'ready',now()
    FROM product_search_documents d JOIN products p ON p.id=d.product_id
    WHERE p.category_id='TV0108' AND p.status='published'`);

  const dbUrl=(role:string,db:string)=>`postgresql://${role}@127.0.0.1:${port}/${db}`;
  const catalogUrl=(role:string)=>dbUrl(role,"supabase_db_product");
  const consoleUrl=(role:string)=>dbUrl(role,"search_console");
  const apiToken=randomBytes(32).toString("base64url");
  await writeFile(join(fixtureTemp,"worker.json"),JSON.stringify({
    CONSOLE_WORKER_DATABASE_URL:consoleUrl("search_console_worker"),CONSOLE_WORKER_DATABASE_PASSWORD:rolePasswords.search_console_worker,
    CONSOLE_EMBEDDING_ENABLED:writeTools,EMBEDDING_WORKER_DATABASE_URL:catalogUrl("embedding_worker"),
    EMBEDDING_WORKER_DATABASE_PASSWORD:rolePasswords.embedding_worker,...modelEnv,
    CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED:String(projectPreview),
    CONSOLE_DOCUMENT_BATCH_ENABLED:projectPreview?writeTools:"false",
    CONSOLE_DOCUMENT_TRANSFORM_DATABASE_URL:catalogUrl("search_document_transform"),
    CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD:rolePasswords.search_document_transform,
  }),{mode:0o600});
  await writeFile(join(fixtureTemp,"prices.json"),JSON.stringify({version:1,items:[
    {article_id:100000,category_id:"TV0108",price:"20100.00"},
    {article_id:100001,category_id:"TV0108",price:"30000.00"},
  ]}),{mode:0o600});

  applyConsoleContainerApiEnvironment({
    NODE_ENV:"development",HOST:"127.0.0.1",DATA_SOURCE:"postgres",CONSOLE_ORIGIN:origin,
    CONSOLE_DATABASE_ENABLED:"true",CONSOLE_WEB_ENABLED:"true",CONSOLE_DATABASE_URL:consoleUrl("search_console_api"),
    CONSOLE_DATABASE_PASSWORD:rolePasswords.search_console_api,
    SEARCH_API_ENABLED:"true",SEARCH_API_TOKEN:apiToken,SEARCH_DATABASE_URL:catalogUrl("search_api"),
    SEARCH_DATABASE_PASSWORD:rolePasswords.search_api,SEARCH_PRODUCT_HYBRID_ENABLED:"true",SEARCH_PRODUCT_HYBRID_MODEL_ID:"EM0001",
    CONSOLE_PRICE_SYNC_DEMO_ENABLED:writeTools,CONSOLE_PRICE_SYNC_DATABASE_PASSWORD:rolePasswords.search_price_sync,
    CONSOLE_DOCUMENT_TRANSFORM_DEMO_ENABLED:projectPreview?"false":writeTools,
    CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED:projectPreview?writeTools:"false",
    CONSOLE_DOCUMENT_BATCH_ENABLED:projectPreview?writeTools:"false",
    CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD:rolePasswords.search_document_transform,
    CONSOLE_ALIASES_DEMO_ENABLED:writeTools,CONSOLE_ALIASES_DATABASE_PASSWORD:rolePasswords.search_alias_admin,
    CONSOLE_EMBEDDING_ENABLED:writeTools,...modelEnv,
  });
  api=buildApp({logger:false});
  await api.listen({host:"127.0.0.1",port:3192});
  process.env.SEARCH_TELEMETRY_DATABASE_URL=consoleUrl("search_telemetry_writer");
  process.env.SEARCH_TELEMETRY_DATABASE_PASSWORD=rolePasswords.search_telemetry_writer;
  const publicApi=buildApp({logger:false,consoleAuth:null});
  delete process.env.SEARCH_TELEMETRY_DATABASE_URL;
  delete process.env.SEARCH_TELEMETRY_DATABASE_PASSWORD;
  let seedRequestId:string;
  try {
    const seedRequest=await publicApi.inject({method:"POST",url:"/api/search",headers:{authorization:`Bearer ${apiToken}`},
      payload:{version:"1",filters:{category_ids:["TV0108"]},query:"OLED",limit:5}});
    if(seedRequest.statusCode!==200)throw new Error(`Fixture public search failed: HTTP ${seedRequest.statusCode}`);
    seedRequestId=String(seedRequest.headers["x-request-id"]);
    const deadline=Date.now()+4_000;
    while(true){
      const history=await consoleAdmin.query("SELECT 1 FROM search_console.request_history WHERE request_id=$1 AND source='public'",[seedRequestId]);
      if(history.rowCount===1)break;
      if(Date.now()>=deadline)throw new Error("Fixture did not record external Search request");
      await delay(25);
    }
  } finally {await publicApi.close();}
  if(batchDemo){
    await catalog.query("DELETE FROM public.product_embeddings WHERE product_id=100002");
    await catalog.query("DELETE FROM public.product_search_documents WHERE product_id=100002");
  }
  startWorker();
  process.on("SIGUSR1",()=>{
    workerOperation=workerOperation.then(async()=>{
      if(ending)return;
      if(worker){await stopWorker();console.log("Fixture worker stopped");}
      else {startWorker();console.log("Fixture worker started");}
    }).catch(shutdown);
  });
  process.on("SIGUSR2",()=>{
    void consoleAdmin!.query("UPDATE search_console.admin_sessions SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL")
      .then(()=>console.log("Fixture sessions revoked"),shutdown);
  });
  console.log(JSON.stringify({status:"console_fixture_ready",url:`${origin}/console/`,pid:process.pid,
    priceFile:join(fixtureTemp,"prices.json"),modelId:"EM0001",configurationHash:embeddingConfigurationHash(profile),artifact,seedRequestId}));
  if(!stop.signal.aborted)await once(stop.signal,"abort");
} finally {
  ending=true;
  clearTimeout(deadline);
  await workerOperation;
  await stopWorker();
  try {await Promise.allSettled([api?.close(),model.close(),...clients.map(client=>client.end())]);}
  finally {
    try {if(postgresStarted)await exec("pg_ctl",["-D",directory,"-m","fast","-w","stop"]);}
    finally {await rm(fixtureTemp,{recursive:true,force:true});}
  }
}
