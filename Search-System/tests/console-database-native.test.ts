import assert from "node:assert/strict";
import {execFile,execFileSync,spawn,type ChildProcess} from "node:child_process";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import {copyFile,mkdir,mkdtemp,rm,writeFile,appendFile,readFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {promisify} from "node:util";
import {Client} from "pg";
import {readConsoleDatabaseConfig,readConsoleMigrationConfig,readConsoleWorkerDatabaseConfig} from "../console-api/src/config/console-database.config.js";
import {checkConsoleIdentity,createConsoleDatabase} from "../shared/src/database/console-postgres.js";
import {migrateConsoleUp,planConsoleMigrations} from "../shared/src/database/migrations.js";
import {buildApp} from "../shared/src/app.js";
import {csrfToken,sessionHash} from "../console-api/src/services/console-credentials.js";
import {createWorkerJobs} from "../console-api/src/repositories/console-jobs.repository.js";
import {acknowledgeWorkerConfiguration} from "../console-api/src/repositories/console-configuration.repository.js";
import {runConsoleWorker,verifyJob} from "../console-api/src/runtime/console-job-worker.js";
import {createSearchDatabase} from "../shared/src/database/postgres.js";
import {createPostgresCatalogRepository} from "../shared/src/repositories/postgres-catalog.repository.js";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID} from "node:crypto";
import {createSearchTelemetryWriter} from "../shared/src/repositories/search-telemetry.repository.js";
import {createConsoleTelemetryReader} from "../console-api/src/repositories/console-telemetry.repository.js";
import type {SearchTelemetryEvent} from "../shared/src/runtime/search-telemetry.js";
import {createDemoCatalogWriter,createProjectDocumentWorker} from "../console-api/src/config/demo-catalog-writer.config.js";
import {AliasConflict,createConsoleAliasRepository} from "../console-api/src/repositories/console-aliases.repository.js";

const exec=promisify(execFile);
const native=process.env.CONSOLE_DB_TEST_NATIVE==="1";
const directory=resolve("migrations-console");
const invalid={code:"CONSOLE_DB_IDENTITY_INVALID"};
const migrationNames=["0001_console_schema","0002_admin_auth","0003_search_telemetry","0004_playground_history_source",
  "0005_search_execution_trace","0006_durable_jobs","0007_embedding_job_options","0008_configuration_drafts","0009_configuration_activation",
  "0010_document_batch_enqueue","0011_monitoring"];

async function freePort() {
  const server=createServer();
  await new Promise<void>((done,fail)=>server.once("error",fail).listen(0,"127.0.0.1",done));
  const address=server.address();
  await new Promise<void>((done,fail)=>server.close(error=>error?fail(error):done()));
  assert.ok(address && typeof address!=="string");
  return address.port;
}

test("native PostgreSQL: Console and catalog identities, migrations and ledgers stay separate",{skip:!native,timeout:45_000},async t=>{
  const temp=await mkdtemp(join(tmpdir(),"console-db-")),data=join(temp,"data");
  const password=()=>randomBytes(16).toString("hex");
  const adminPass=password(),migratorPass=password(),apiPass=password(),catalogPass=password(),workerPass=password();
  const clients:Client[]=[];
  let started=false;
  try {
    const port=await freePort(),passwordFile=join(temp,"password");
    await writeFile(passwordFile,adminPass,{mode:0o600});
    await exec("initdb",["-D",data,"--username=console_test_admin","--auth-local=trust","--auth-host=scram-sha-256",`--pwfile=${passwordFile}`]);
    const socket=temp.replace(/'/g,"'\\''");
    await exec("pg_ctl",["-D",data,"-l",join(temp,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port} -k '${socket}'`,"-w","start"]);
    started=true;
    const tcp={host:"127.0.0.1",port,connectionTimeoutMillis:3000};
    const admin=async(database:string)=>{
      const client=new Client({...tcp,user:"console_test_admin",password:adminPass,database});
      clients.push(client);await client.connect();return client;
    };
    const root=await admin("postgres");
    await root.query(`CREATE ROLE search_console_migrator LOGIN PASSWORD '${migratorPass}';
      CREATE ROLE search_console_api LOGIN PASSWORD '${apiPass}';
      CREATE ROLE search_console_worker LOGIN PASSWORD '${workerPass}';
      CREATE ROLE search_telemetry_writer LOGIN PASSWORD '${password()}';
      CREATE ROLE search_api LOGIN PASSWORD '${catalogPass}'`);
    await root.query("CREATE DATABASE search_console OWNER search_console_migrator");
    await root.query("CREATE DATABASE supabase_db_product");
    await root.query(`REVOKE ALL ON DATABASE search_console FROM PUBLIC;
      REVOKE ALL ON DATABASE supabase_db_product FROM PUBLIC;
      GRANT CONNECT ON DATABASE search_console TO search_console_api,search_console_worker,search_telemetry_writer;
      GRANT CONNECT ON DATABASE supabase_db_product TO search_api`);
    const catalog=await admin("supabase_db_product"),consoleAdmin=await admin("search_console");
    await catalog.query(`CREATE SCHEMA search_migrations;
      CREATE TABLE search_migrations.sentinel(id integer);
      INSERT INTO search_migrations.sentinel VALUES(32);
      CREATE TABLE public.products(id integer);
      INSERT INTO public.products VALUES(123);
      GRANT SELECT ON public.products TO search_api`);

    const vars={
      CONSOLE_MIGRATION_DATABASE_URL:`postgresql://search_console_migrator@127.0.0.1:${port}/search_console`,
      CONSOLE_MIGRATION_DATABASE_PASSWORD:migratorPass,
    };
    const config=readConsoleDatabaseConfig({CONSOLE_DATABASE_ENABLED:"true",
      CONSOLE_DATABASE_URL:`postgresql://search_console_api@127.0.0.1:${port}/search_console`,CONSOLE_DATABASE_PASSWORD:apiPass})!;
    const migrator=new Client(readConsoleMigrationConfig(vars));
    clients.push(migrator);await migrator.connect();
    const runtime=createConsoleDatabase(config);
    const cwd=join(temp,"cli");
    try {
      await t.test("a second document API request leaves one catalog connection for the worker",async()=>{
        const writerPass=password();
        await root.query(`CREATE ROLE search_document_transform LOGIN CONNECTION LIMIT 2 PASSWORD '${writerPass}';
          GRANT CONNECT ON DATABASE supabase_db_product TO search_document_transform`);
        const env={
          DATA_SOURCE:"postgres",
          SEARCH_DATABASE_URL:`postgresql://search_api@127.0.0.1:${port}/supabase_db_product`,
          SEARCH_DATABASE_PASSWORD:catalogPass,
          CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED:"true",
          CONSOLE_DOCUMENT_BATCH_ENABLED:"true",
          CONSOLE_DOCUMENT_TRANSFORM_DATABASE_URL:`postgresql://search_document_transform@127.0.0.1:${port}/supabase_db_product`,
          CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD:writerPass,
        };
        const api=createDemoCatalogWriter("projectDocuments",env,()=>{})!;
        const worker=createProjectDocumentWorker(env,()=>{})!;
        try {
          const first=await api.connect();
          const second=api.query("SELECT 1");
          try {
            assert.equal(api.waitingCount,1);
            await worker.query("SELECT 1");
          } finally {
            first.release();
            await second;
          }
        } finally {await Promise.all([api.end(),worker.end()]);}
      });
      await t.test("planning only reads; runtime requires the migrated schema",async()=>{
        assert.deepEqual((await planConsoleMigrations(migrator,directory)).pending,migrationNames);
        const {rows:[schemas]}=await consoleAdmin.query("SELECT to_regnamespace('search_console') AS app,to_regnamespace('console_migrations') AS ledger");
        assert.deepEqual(schemas,{app:null,ledger:null});
        await assert.rejects(runtime.check(),invalid);
        assert.equal(runtime.pool.totalCount,0);
      });
      await t.test("CLI uses only the private Console migration file; up is idempotent",async()=>{
        await mkdir(join(cwd,"migrations-console"),{recursive:true});
        for(const name of migrationNames)await copyFile(join(directory,`${name}.sql`),join(cwd,"migrations-console",`${name}.sql`));
        await writeFile(join(cwd,".env"),
          Object.entries(vars).map(([k,v])=>`${k}=${v}`).join("\n")+"\n",{mode:0o600});
        const cli=resolve("console-api/src/scripts/migrate-console-database.ts");
        const run=async(action:string)=>{
          const {stdout,stderr}=await exec(process.execPath,["--import",import.meta.resolve("tsx"),cli,action],{
            cwd,env:{...process.env,CONSOLE_MIGRATION_DATABASE_URL:"postgresql://ignored@127.0.0.1/ignored",
              CONSOLE_MIGRATION_DATABASE_PASSWORD:"ignored"},timeout:6000});
          assert.equal(stderr,"");
          assert.ok(!stdout.includes(migratorPass));
          return JSON.parse(stdout);
        };
        assert.deepEqual((await run("plan")).pending,migrationNames);
        assert.deepEqual((await run("up")).applied,migrationNames);
        assert.deepEqual((await run("up")).applied,[]);
        assert.deepEqual((await run("plan")).pending,[]);
        const {rows:[ledger]}=await migrator.query(`SELECT
          (SELECT count(*)::int FROM console_migrations.checksums) AS checksums,
          (SELECT count(*)::int FROM console_migrations.pgmigrations) AS history`);
        assert.deepEqual(ledger,{checksums:migrationNames.length,history:migrationNames.length});
      });
      await t.test("runtime passes identity but cannot migrate, create objects or read the ledger",async()=>{
        assert.deepEqual(await runtime.check(),{database:"search_console",role:"search_console_api",readOnly:false});
        const client=await runtime.pool.connect();
        try {
          assert.equal((await client.query("SELECT 1 AS ok")).rows[0].ok,1);
          await assert.rejects(planConsoleMigrations(client,directory),invalid);
          await assert.rejects(migrateConsoleUp(client,directory),invalid);
          for(const sql of ["CREATE TABLE search_console.denied(id int)","CREATE TEMP TABLE denied(id int)",
            "SELECT * FROM console_migrations.checksums","SELECT * FROM console_migrations.pgmigrations",
            "UPDATE search_console.admin_users SET enabled=false","SELECT * FROM search_console.admin_auth_audit"])
            await assert.rejects(client.query(sql),{code:"42501"});
        } finally {client.release();}
        await consoleAdmin.query("GRANT USAGE ON SCHEMA console_migrations TO search_console_api");
        try {await assert.rejects(runtime.check(),invalid);}
        finally {await consoleAdmin.query("REVOKE USAGE ON SCHEMA console_migrations FROM search_console_api");}
        assert.equal((await runtime.check()).role,"search_console_api");
      });
      await t.test("wrong database, elevated role and changed session role fail before writing",async()=>{
        await assert.rejects(migrateConsoleUp(catalog,directory),invalid);
        await assert.rejects(planConsoleMigrations(consoleAdmin,directory),invalid);
        await consoleAdmin.query("SET ROLE search_console_migrator");
        try {await assert.rejects(migrateConsoleUp(consoleAdmin,directory),invalid);}
        finally {await consoleAdmin.query("RESET ROLE");}
        await migrator.query("SET default_transaction_read_only=on");
        try {await assert.rejects(migrateConsoleUp(migrator,directory),/read-write/);}
        finally {await migrator.query("RESET default_transaction_read_only");}
        await assert.rejects(checkConsoleIdentity(catalog,"runtime"),invalid);
      });
      await t.test("checksum tampering and the catalog migration directory are rejected",async()=>{
        await assert.rejects(migrateConsoleUp(migrator,resolve("migrations")),/baseline/);
        const tampered=join(temp,"tampered");
        await mkdir(tampered);
        const file=join(tampered,"0001_console_schema.sql");
        for(const name of migrationNames)await copyFile(join(directory,`${name}.sql`),join(tampered,`${name}.sql`));
        await appendFile(file,"\n-- fixture change\n");
        await assert.rejects(planConsoleMigrations(migrator,tampered),/checksum/);
        await assert.rejects(migrateConsoleUp(migrator,tampered),/checksum/);
        assert.deepEqual(await migrateConsoleUp(migrator,directory),[]);
      });
      await t.test("real Console pool stores Search history and metrics, including bounded age and count",async()=>{
        const settings={CONSOLE_DATABASE_ENABLED:"true",CONSOLE_ORIGIN:"http://127.0.0.1:3000",NODE_ENV:"development",HOST:"127.0.0.1",
          CONSOLE_DATABASE_URL:`postgresql://search_console_api@127.0.0.1:${port}/search_console`,CONSOLE_DATABASE_PASSWORD:apiPass};
        const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
        Object.assign(process.env,settings);
        const token="a".repeat(43),authorization=`Bearer ${token}`;
        let app:ReturnType<typeof buildApp>|undefined;
        const published:string[]=[];
        const write=createSearchTelemetryWriter(runtime,batch=>published.push(...batch.map(row=>row.request_id)));
        const reader=createConsoleTelemetryReader(runtime);
        const now=Date.now();
        const row=(ms:number):SearchTelemetryEvent=>({
          request_id:randomUUID(),finished_at:new Date(now+ms).toISOString(),
          route:"search",http_status:200,duration_ms:22,outcome:"ok",request_summary:null,
          response_summary:{capture:"redacted",semantic_available:true,returned_count:2},
        });
        try {
          app=buildApp({database:null,api:{token},logger:false,catalog:{
            async search(){throw new Error("unexpected search");},async findDetails(){return null;},
          }});
          const reply=await app.inject({url:"/api/products/100000",headers:{authorization}});
          assert.equal(reply.statusCode,404);
          const end=performance.now()+2500;
          let history;
          while(performance.now()<end){
            history=(await consoleAdmin.query("SELECT route,outcome,response_summary FROM search_console.request_history WHERE request_id=$1",
              [reply.headers["x-request-id"]])).rows[0];
            if(history)break;
            await delay(10);
          }
          assert.deepEqual(history,{route:"details",outcome:"not_found",response_summary:{capture:"redacted",issue_count:1}});

          const entries=Array.from({length:220},(_,i)=>row(-10_000+i));
          await write([row(-86_400_001)]);
          for(let i=0;i<entries.length;i+=16)await write(entries.slice(i,i+16));
          await write([entries.at(-1)!]); // A duplicate that is still in history does not increment metrics.
          const counts=(await consoleAdmin.query(`SELECT count(*)::int AS count,
            min(finished_at) AS earliest FROM search_console.request_history`)).rows[0];
          assert.equal(counts.count,200);
          assert.ok(counts.earliest.getTime()>=now-10_000);
          const metrics=(await consoleAdmin.query(`SELECT sum(request_count)::int AS requests,
            sum(duration_sum_ms)::int AS duration,sum(semantic_count)::int AS semantic
            FROM search_console.search_metric_minutes WHERE route='search' AND status_class=2 AND latency_bucket=1`)).rows[0];
          assert.deepEqual(metrics,{requests:220,duration:4840,semantic:220});
          assert.deepEqual(published,entries.map(entry=>entry.request_id));
          const snapshot=await reader.metrics(60);
          assert.deepEqual(snapshot.totals,{requests:221,semantic_requests:220});
          assert.deepEqual(snapshot.by_route,{search:220,details:1});
          assert.deepEqual(snapshot.by_status_class,[0,0,220,0,1,0]);
          assert.equal(snapshot.latency.buckets[1]!.from_ms,10);
          assert.equal(snapshot.latency.p95_bucket,1);
          assert.equal(snapshot.series.reduce((total,minute)=>total+minute.requests,0),221);

          const [first,last]=entries.slice(-2);
          await consoleAdmin.query(`UPDATE search_console.request_history
            SET finished_at=date_trunc('milliseconds',now()) + CASE WHEN request_id=$1
              THEN interval '1 microsecond' ELSE interval '2 microseconds' END
            WHERE request_id IN ($1,$2)`,[first!.request_id,last!.request_id]);
          const page=await reader.logs({limit:1,route:"search",http_status:200,outcome:"ok"});
          assert.equal(page.items[0]?.request_id,last!.request_id);
          assert.ok(page.next_cursor);
          const more=await reader.logs({limit:1,route:"search",http_status:200,cursor:page.next_cursor});
          assert.equal(more.items[0]?.request_id,first!.request_id);

          // Advance age in the fixture, then run the same maintenance path used during idle time.
          await consoleAdmin.query(`UPDATE search_console.request_history SET finished_at=now()-interval '25 hours';
            UPDATE search_console.search_metric_minutes SET minute=minute-interval '25 hours'`);
          assert.deepEqual(await reader.logs({}),{items:[],next_cursor:null});
          assert.equal((await reader.metrics(1440)).latency.p95_bucket,null);
          await write([]);
          const remaining=(await consoleAdmin.query(`SELECT
            (SELECT count(*)::int FROM search_console.request_history) AS history,
            (SELECT count(*)::int FROM search_console.search_metric_minutes) AS metrics`)).rows[0];
          assert.deepEqual(remaining,{history:0,metrics:0});
        }finally{
          try{await app?.close();}finally{
            for(const [key,value] of Object.entries(previous)){
              if(value===undefined)delete process.env[key];else process.env[key]=value;
            }
          }
        }
      });
      await t.test("owner bootstraps once with a short password; Console login, expiry, logout and audit use the separate DB",async()=>{
        const adminPassphrase=password().slice(0,8),username="fixture-admin",origin="http://127.0.0.1:3000";
        const bootstrap=(name:string)=>execFileSync(process.execPath,
          ["--import",import.meta.resolve("tsx"),resolve("console-api/src/scripts/bootstrap-console-admin.ts"),name],
          {cwd,input:adminPassphrase+"\n",encoding:"utf8",timeout:6000,stdio:["pipe","pipe","pipe"]});
        const output=bootstrap(username);
        assert.equal(JSON.parse(output).status,"created");
        assert.ok(!output.includes(adminPassphrase));
        assert.throws(()=>bootstrap("second-admin"),(error:unknown)=>{
          const child=error as {status:number;stderr:string};
          return child.status===1 && !child.stderr.includes(adminPassphrase);
        });
        const credentials=await consoleAdmin.query("SELECT username,password_hash FROM search_console.admin_users");
        assert.equal(credentials.rowCount,1);
        assert.equal(credentials.rows[0].username,username);
        assert.match(credentials.rows[0].password_hash,/^scrypt-v1:/);
        assert.ok(!credentials.rows[0].password_hash.includes(adminPassphrase));

        const settings={CONSOLE_DATABASE_ENABLED:"true",CONSOLE_ORIGIN:origin,NODE_ENV:"development",HOST:"127.0.0.1",
          CONSOLE_DATABASE_URL:`postgresql://search_console_api@127.0.0.1:${port}/search_console`,CONSOLE_DATABASE_PASSWORD:apiPass};
        const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
        Object.assign(process.env,settings);
        let app:ReturnType<typeof buildApp>|undefined;
        try{
           app=buildApp({database:null,api:{token:"a".repeat(43)},logger:false,catalog:{
             async search(){throw new Error("fixture private catalog failure");},async findDetails(){return null;},
           }});
          const login=(pass:string)=>app!.inject({method:"POST",url:"/admin/api/v1/login",
            payload:{username,password:pass},headers:{origin}});
          assert.equal((await login("not-the-password")).statusCode,401);
          const first=await login(adminPassphrase);
          assert.equal(first.statusCode,200,first.body);
          const cookie=(first.headers["set-cookie"] as string).split(";")[0]!;
          const token=cookie.split("=")[1]!;
          const hash=(await consoleAdmin.query("SELECT token_hash FROM search_console.admin_sessions")).rows[0].token_hash;
          assert.equal(hash,sessionHash(token));
          assert.notEqual(hash,token);
          const active=await app.inject({url:"/admin/api/v1/session",headers:{cookie}});
          assert.equal(active.statusCode,200);
          const get=(path:string)=>app!.inject({url:`/admin/api/v1${path}`,headers:{cookie}});
          const requestId=randomUUID();
          const finishedAt=new Date().toISOString();
          await createSearchTelemetryWriter(runtime)([{
            request_id:requestId,finished_at:finishedAt,route:"search",http_status:503,
            duration_ms:42,outcome:"search_unavailable",request_summary:null,response_summary:{capture:"redacted",issue_count:1},
          }]);
          const logs=await get(`/logs?route=search&http_status=503&limit=1&from=${finishedAt}`);
          assert.equal(logs.statusCode,200,logs.body);
          assert.equal(logs.json().items[0].request_id,requestId);
          assert.equal(logs.json().request_id,logs.headers["x-request-id"]);
          assert.deepEqual((await get(`/logs?to=${finishedAt}`)).json().items,[]);
          assert.deepEqual((await get(`/logs/${requestId}`)).json().item,logs.json().items[0]);
          assert.equal((await get(`/logs/${randomUUID()}`)).statusCode,404);
          const metrics=await get("/metrics?minutes=10");
          assert.equal(metrics.statusCode,200,metrics.body);
          assert.deepEqual(metrics.json().totals,{requests:1,semantic_requests:0});
          assert.equal(metrics.json().series[0].server_errors,1);
          assert.equal(logs.json().items[0].source,"public");
          const playground=await app.inject({method:"POST",url:"/admin/api/v1/playground/search",
            headers:{origin,cookie,"x-csrf-token":first.json().csrf_token},payload:{query:"private playground query"}});
          assert.equal(playground.statusCode,503,playground.body);
          const playgroundId=playground.json().request_id;
          let captured=await get(`/logs/${playgroundId}`);
          const captureDeadline=performance.now()+2500;
          while(captured.statusCode===404 && performance.now()<captureDeadline){
            await delay(10);
            captured=await get(`/logs/${playgroundId}`);
          }
          assert.equal(captured.statusCode,200,captured.body);
          assert.equal(captured.json().item.source,"playground");
          assert.equal(captured.json().item.request_summary.has_query,true);
          assert.doesNotMatch(captured.body,/private playground query|private catalog/);
          assert.equal(captured.json().item.trace,undefined);
          const tracePath=`/logs/${playgroundId}/trace`;
          const trace=await get(tracePath);
          assert.equal(trace.statusCode,200,trace.body);
          assert.equal(trace.json().search_request_id,playgroundId);
          assert.equal(trace.json().request_id,trace.headers["x-request-id"]);
          assert.equal(trace.json().capture,"captured");
          assert.equal(trace.json().trace.engine,null);
          assert.ok(trace.json().trace.stages.some((stage:{stage:string})=>stage.stage==="validation"));
          assert.doesNotMatch(trace.body,/private playground query|private catalog/);
          assert.equal((await get(`/logs/${requestId}/trace`)).json().capture,"not_captured");
          const detailsId=randomUUID();
          await consoleAdmin.query(`INSERT INTO search_console.request_history
            (request_id,finished_at,route,http_status,duration_ms,outcome)
            VALUES ($1,now(),'details',404,0,'not_found')`,[detailsId]);
          assert.equal((await get(`/logs/${detailsId}/trace`)).json().capture,"not_applicable");
          assert.equal((await get(`/logs/${randomUUID()}/trace`)).statusCode,404);
          assert.equal((await app.inject({url:`/admin/api/v1${tracePath}`})).statusCode,401);
          assert.deepEqual((await get("/metrics?minutes=10")).json().totals,{requests:1,semantic_requests:0});
          const unavailable=await (async()=>{
            await consoleAdmin.query("REVOKE SELECT ON search_console.request_history FROM search_console_api");
            try {return await get("/logs");}
            finally {await consoleAdmin.query("GRANT SELECT ON search_console.request_history TO search_console_api");}
          })();
          assert.equal(unavailable.statusCode,503);
          assert.equal(unavailable.json().status,"console_unavailable");
          assert.doesNotMatch(unavailable.body,/permission denied|request_history/);
          await consoleAdmin.query("ALTER ROLE search_console_api BYPASSRLS");
          try {
            const suspended=await app.inject({url:"/admin/api/v1/session",headers:{cookie}});
            assert.equal(suspended.statusCode,503);
            assert.equal(suspended.json().status,"console_unavailable");
            assert.equal((await app.inject({url:"/health"})).statusCode,200);
          }finally{await consoleAdmin.query("ALTER ROLE search_console_api NOBYPASSRLS");}
          assert.equal((await app.inject({url:"/admin/api/v1/session",headers:{cookie}})).statusCode,200);
          await consoleAdmin.query("UPDATE search_console.admin_sessions SET expires_at=now()-interval '1s' WHERE token_hash=$1",[hash]);
          assert.equal((await app.inject({url:"/admin/api/v1/session",headers:{cookie}})).statusCode,401);
          const second=await login(adminPassphrase);
          assert.equal(second.statusCode,200);
          const latest=(second.headers["set-cookie"] as string).split(";")[0]!;
          const logout=await app.inject({method:"POST",url:"/admin/api/v1/logout",
            headers:{origin,cookie:latest,"x-csrf-token":second.json().csrf_token}});
          assert.equal(logout.statusCode,200);
          assert.equal((await app.inject({url:"/admin/api/v1/session",headers:{cookie:latest}})).statusCode,401);
          const audit=await consoleAdmin.query("SELECT event,user_id,request_id FROM search_console.admin_auth_audit ORDER BY id");
          assert.deepEqual(audit.rows.map(row=>row.event),["bootstrap","login_failure","login_success","login_success","logout"]);
          assert.equal(audit.rows[1].user_id,null);
          assert.equal(audit.rows[2].request_id,first.headers["x-request-id"]);
          assert.equal(audit.rows[4].request_id,logout.headers["x-request-id"]);
        }finally{
          try{await app?.close();}finally{
            for(const [key,value] of Object.entries(previous)){
              if(value===undefined)delete process.env[key];else process.env[key]=value;
            }
          }
        }
      });
      await t.test("durable jobs deduplicate, fence scope and recover checkpoint/attempts across workers",async()=>{
        const workerConfig=readConsoleWorkerDatabaseConfig({
          CONSOLE_WORKER_DATABASE_URL:`postgresql://search_console_worker@127.0.0.1:${port}/search_console`,
          CONSOLE_WORKER_DATABASE_PASSWORD:workerPass,
        });
        const firstWorker=createConsoleDatabase(workerConfig,undefined,"worker");
        const secondWorker=createConsoleDatabase(workerConfig,undefined,"worker");
        const first=createWorkerJobs(firstWorker),second=createWorkerJobs(secondWorker);
        const cookieToken=password()+password().slice(0,11),cookie=`search_console_dev=${cookieToken}`;
        const origin="http://127.0.0.1:3000";
        const settings={CONSOLE_DATABASE_ENABLED:"true",CONSOLE_ORIGIN:origin,NODE_ENV:"development",HOST:"127.0.0.1",
          CONSOLE_DATABASE_URL:`postgresql://search_console_api@127.0.0.1:${port}/search_console`,CONSOLE_DATABASE_PASSWORD:apiPass};
        const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
        Object.assign(process.env,settings);
        const app=buildApp({api:null,database:null,logger:false});
        const headers={origin,cookie,"x-csrf-token":csrfToken(cookieToken)};
        const url="/admin/api/v1/jobs";
        const submit=(key:string,scope:string)=>app.inject({method:"POST",url,headers:{...headers,"idempotency-key":key},
          payload:{kind:"verification",scope}});
        const control=(id:string,action:string,attempt:number)=>app.inject({method:"POST",url:`${url}/${id}/${action}`,headers,payload:{attempt}});
        const details=(id:string,query="")=>app.inject({url:`${url}/${id}${query}`,headers:{cookie}});
        const stop=new AbortController();
        let loop:Promise<void>|undefined;
        try {
          await consoleAdmin.query(`INSERT INTO search_console.admin_sessions(token_hash,user_id)
            SELECT $1,id FROM search_console.admin_users WHERE username='fixture-admin'`,[sessionHash(cookieToken)]);
          assert.equal((await app.inject({url,headers:{authorization:"Bearer "+"s".repeat(43)}})).statusCode,401);
          for(const rejected of [{...headers,origin:"https://elsewhere.test"},{...headers,"x-csrf-token":"wrong"}]){
            const reply=await app.inject({method:"POST",url,headers:{...rejected,"content-type":"application/json"},payload:"{broken"});
            assert.equal(reply.statusCode,403,reply.body);
          }
          assert.equal((await firstWorker.check()).role,"search_console_worker");
          const connection=await firstWorker.connect();
          try {
            await assert.rejects(connection.query("SELECT token_hash FROM search_console.admin_sessions"),{code:"42501"});
            await assert.rejects(connection.query("SELECT * FROM console_migrations.checksums"),{code:"42501"});
          } finally {connection.release();}
          const parallel=await Promise.all([submit("same-key","products"),submit("same-key","products")]);
          assert.deepEqual(parallel.map(r=>r.statusCode).sort(),[200,201],parallel.map(r=>r.body).join("\n"));
          const id=parallel[0]!.json().job.id;
          assert.equal(parallel[1]!.json().job.id,id);
          assert.equal((await submit("same-key","categories")).statusCode,409);
          const embeddingOptions={mode:"dry_run",model_id:"EM0001",configuration_hash:"a".repeat(64),artifact_sha256:"b".repeat(64),
            max_documents:2,max_tokens:12,max_seconds:30};
          const submitEmbedding=(options:unknown)=>app.inject({method:"POST",url,headers:{...headers,"idempotency-key":"embedding-key"},
            payload:{kind:"embedding",scope:"categories",options}});
          assert.equal((await submitEmbedding({...embeddingOptions,max_tokens:0})).statusCode,400);
          assert.equal((await submitEmbedding({...embeddingOptions,max_tokens:"12"})).statusCode,400);
          assert.equal((await submitEmbedding({...embeddingOptions,unexpected:true})).statusCode,400);
          const embedding=await submitEmbedding(embeddingOptions);
          assert.equal(embedding.statusCode,201,embedding.body);
          assert.deepEqual(embedding.json().job.options,embeddingOptions);
          const duplicate=await submitEmbedding(Object.fromEntries(Object.entries(embeddingOptions).reverse()));
          assert.equal(duplicate.statusCode,200,duplicate.body);
          assert.equal(duplicate.json().job.id,embedding.json().job.id);
          assert.equal((await submitEmbedding({...embeddingOptions,mode:"write"})).statusCode,409);
          const sameScope=(await submit("blocked-scope","products")).json().job.id;
          const otherScope=(await submit("other-scope","categories")).json().job.id;
          const claims=await Promise.all([first.claim(["verification"]),second.claim(["verification"])]);
          assert.deepEqual(new Set(claims.map(claim=>claim?.id)),new Set([id,otherScope]));
          const original=claims.find(claim=>claim?.id===id)!;
          const other=claims.find(claim=>claim?.id===otherScope)!;
          assert.equal(await first.save(original,{step:"started"}),true);
          assert.equal(await second.claim(["verification"]),null);
          assert.equal((await control(sameScope,"cancel",0)).json().job.state,"cancel_requested");
          assert.equal((await details(sameScope)).json().job.state,"cancel_requested");

          // Simulate a dead process without waiting on wall-clock lease expiry.
          await consoleAdmin.query("UPDATE search_console.jobs SET lease_until=now()-interval '1s' WHERE id=$1",[id]);
          await firstWorker.close();
          assert.equal(await second.claim(["verification"]),null);
          assert.equal((await details(sameScope)).json().job.state,"cancelled");
          assert.equal(await second.save(original,{step:"stale"}),false);
          assert.equal(await second.finish(original,"completed"),false);
          const interrupted=(await details(id)).json();
          assert.equal(interrupted.job.state,"interrupted");
          assert.deepEqual(interrupted.job.checkpoint,{step:"started"});
          assert.equal(interrupted.attempts[0].error_code,"lease_expired");
          assert.equal((await control(id,"retry",1)).statusCode,409);
          assert.equal((await control(id,"resume",1)).json().job.state,"queued");
          const resumed=await second.claim(["verification"]);
          assert.equal(resumed?.id,id);
          assert.equal(resumed?.attempt,2);
          assert.equal((await control(id,"cancel",1)).statusCode,409);
          assert.equal(await second.finish(resumed!,"failed","handler_failed"),true);
          assert.equal((await control(id,"resume",2)).statusCode,409);
          assert.equal((await control(id,"retry",2)).json().job.state,"queued");
          assert.equal(await second.finish(other,"completed"),true);

          const failures:unknown[]=[];
          loop=runConsoleWorker(second,new Map([["verification",verifyJob]]),stop.signal,error=>failures.push(error),{pollMs:10});
          const deadline=performance.now()+2500;
          let complete=(await details(id)).json();
          while(complete.job?.state!=="completed" && performance.now()<deadline){
            await delay(10);complete=(await details(id)).json();
          }
          assert.equal(complete.job?.state,"completed",JSON.stringify(complete));
          assert.deepEqual(complete.job.checkpoint,{step:"verified"});
          assert.deepEqual(complete.attempts.map((attempt:{state:string})=>attempt.state),["completed","failed","interrupted"]);
          assert.ok(complete.events.some((event:{kind:string})=>event.kind==="resumed"));
          assert.ok(complete.events.some((event:{kind:string})=>event.kind==="retried"));
          assert.equal(complete.job.lease_token,undefined);
          assert.equal(failures.length,0);
          const timeline=(await details(id,"?limit=1")).json();
          assert.equal(timeline.events.length,1);
          assert.equal((await details(id,`?before=${timeline.next_event_before}`)).json().events[0].kind,"checkpoint");
          assert.ok((await app.inject({url:`${url}?limit=1`,headers:{cookie}})).json().next_after);

          stop.abort();
          await loop;
          const cancelId=(await submit("running-cancel","products")).json().job.id;
          const stopCancel=new AbortController();
          let release!:()=>void;
          const allowExit=new Promise<void>(resolve=>{release=resolve;});
          const cancelLoop=runConsoleWorker(second,new Map([["verification",async ({signal,save})=>{
            await save({step:"started"});
            await delay(10_000,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
            await allowExit;
          }]]),stopCancel.signal,error=>failures.push(error),{pollMs:10,heartbeatMs:20});
          async function waitJob(state:string,step?:string) {
            const deadline=performance.now()+2500;
            let result;
            do {
              result=(await details(cancelId)).json();
              if(result.job?.state===state && (step===undefined || result.job.checkpoint?.step===step))return result;
              await delay(10);
            } while(performance.now()<deadline);
            assert.fail(`Job did not enter ${state}: ${JSON.stringify(result)}`);
          }
          try {
            await waitJob("running","started");
            assert.equal((await control(cancelId,"cancel",1)).json().job.state,"cancel_requested");
            assert.equal((await details(cancelId)).json().job.state,"cancel_requested");
            release();
            const cancelled=await waitJob("cancelled");
            assert.equal(cancelled.attempts[0].state,"cancelled");
            assert.deepEqual(cancelled.job.checkpoint,{step:"started"});
            assert.equal(failures.length,0);
          } finally {release();stopCancel.abort();await cancelLoop;}
          const embeddingClaim=await second.claim(["embedding"]);
          assert.equal(embeddingClaim?.id,embedding.json().job.id);
          assert.deepEqual(embeddingClaim?.options,embeddingOptions);
          assert.equal(await second.finish(embeddingClaim!,"completed"),true);
          const write=await app.inject({method:"POST",url,headers:{...headers,"idempotency-key":"embedding-write-history"},
            payload:{kind:"embedding",scope:"products",options:{...embeddingOptions,mode:"write"}}});
          assert.equal(write.statusCode,201,write.body);
          await submit("newer-verification-is-not-embedding-history","products");
          const history=await app.inject({url:`${url}?view=embedding_writes&limit=1`,headers:{cookie}});
          assert.equal(history.statusCode,200,history.body);
          assert.deepEqual(history.json().items.map((item:{id:string})=>item.id),[write.json().job.id]);
          assert.equal(history.json().next_after,null);
        } finally {
          stop.abort();
          try {await loop;}
          finally {
            await Promise.all([app.close(),firstWorker.close(),secondWorker.close()]);
            for(const [key,value] of Object.entries(previous)){
              if(value===undefined)delete process.env[key];else process.env[key]=value;
            }
          }
        }
      });
      await t.test("Console can start before its DB accepts connections and resume session checks without restart",async()=>{
        const settings={CONSOLE_DATABASE_ENABLED:"true",CONSOLE_ORIGIN:"http://127.0.0.1:3000",NODE_ENV:"development",HOST:"127.0.0.1",
          CONSOLE_DATABASE_URL:`postgresql://search_console_api@127.0.0.1:${port}/search_console`,CONSOLE_DATABASE_PASSWORD:apiPass};
        const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
        Object.assign(process.env,settings);
        let app:ReturnType<typeof buildApp>|undefined;
        await root.query("REVOKE CONNECT ON DATABASE search_console FROM search_console_api");
        try {
          app=buildApp({database:null,api:null,logger:false});
          const session=()=>app!.inject({url:"/admin/api/v1/session",headers:{cookie:"search_console_dev="+"s".repeat(43)}});
          assert.equal((await app.inject({url:"/health"})).statusCode,200);
          assert.equal((await session()).statusCode,503);
          await root.query("GRANT CONNECT ON DATABASE search_console TO search_console_api");
          assert.equal((await session()).statusCode,401); // DB recovered; fixture token is not registered.
        } finally {
          try{await root.query("GRANT CONNECT ON DATABASE search_console TO search_console_api");await app?.close();}
          finally {
            for(const [key,value] of Object.entries(previous)){
              if(value===undefined)delete process.env[key];else process.env[key]=value;
            }
          }
        }
      });
      await t.test("catalog rejects a wrong live identity before product SQL and recovers after DB access returns",async()=>{
        const token="a".repeat(43);
        const dbConfig={host:"127.0.0.1",port,user:"search_api" as const,database:"supabase_db_product" as const,password:catalogPass,max:1};
        const db=createSearchDatabase(dbConfig);
        const repo=createPostgresCatalogRepository(db.pool,{verify:db.verify});
        await assert.rejects(repo.findDetails(100000),{code:"CATALOG_DB_IDENTITY_INVALID"});
        await db.close();
        await root.query("CREATE ROLE catalog_search_reader; GRANT catalog_search_reader TO search_api");
         await catalog.query(`CREATE SCHEMA catalog_search;
          CREATE FUNCTION catalog_search.search_products_keyword(text[],jsonb) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
          CREATE FUNCTION catalog_search.category_id_scope(text[]) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
          GRANT USAGE ON SCHEMA catalog_search TO search_api;
           REVOKE CREATE ON SCHEMA public FROM PUBLIC;
           CREATE TABLE public.categories (id text PRIMARY KEY,parent_id text,level integer,name_th text,name_en text);
           INSERT INTO public.categories VALUES ('TV0000',NULL,1,'fixture category',NULL);
           GRANT SELECT ON public.categories TO catalog_search_reader`);
        const settings={DATA_SOURCE:"postgres",SEARCH_DATABASE_URL:`postgresql://search_api@127.0.0.1:${port}/supabase_db_product`,
          SEARCH_DATABASE_PASSWORD:catalogPass};
        const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
        Object.assign(process.env,settings);
        let app:ReturnType<typeof buildApp>|undefined,now=0;
        const waitForReadiness=async(status:"ready"|"not_ready")=>{
          const end=performance.now()+2_000;
          while(performance.now()<end){
            if((await app!.inject({url:"/ready"})).json().status===status)return;
            await delay(15);
            now+=5_001;
          }
          assert.fail(`Catalog readiness did not become ${status}`);
        };
        try {
          await root.query("REVOKE CONNECT ON DATABASE supabase_db_product FROM search_api");
           const consoleToken="c".repeat(43);
           app=buildApp({api:{token},logger:false,readinessNow:()=>now,consoleAuth:{
             config:{origin:"http://127.0.0.1:3000",secureCookies:false},store:{
               async findAdmin(){return null;},async beginSession(){return null;},async endSession(){},async recordFailure(){},
               async findSession(hash){return hash===sessionHash(consoleToken)?{
                 admin:{id:"f401e5d8-7930-4831-8a11-3538c0b02850",username:"fixture-admin"},
                 expiresAt:new Date(Date.now()+60_000).toISOString(),
               }:null;},
             },
           }});
           const categories=()=>app!.inject({url:"/admin/api/v1/catalog/categories",headers:{cookie:`search_console_dev=${consoleToken}`}});
          assert.equal((await app.inject({url:"/health"})).statusCode,200);
          assert.equal((await app.inject({url:"/ready"})).statusCode,503);
          // An actual Search request while CONNECT is denied must be sanitized.
          const details=()=>app!.inject({url:"/api/products/100000",headers:{authorization:`Bearer ${token}`}});
           assert.equal((await details()).json().status,"search_unavailable");
           assert.equal((await categories()).json().status,"catalog_unavailable");
          await root.query("GRANT CONNECT ON DATABASE supabase_db_product TO search_api");
          now=10_000;
          // Let any first-flight result finish before advancing the probe clock again.
           await waitForReadiness("ready");
           assert.equal((await categories()).json().items[0].id,"TV0000");
           await root.query("ALTER ROLE search_api BYPASSRLS");
           try {
             assert.equal((await details()).json().status,"search_unavailable");
             assert.equal((await categories()).json().status,"catalog_unavailable");
           }
          finally {await root.query("ALTER ROLE search_api NOBYPASSRLS");}
          await root.query("REVOKE CONNECT ON DATABASE supabase_db_product FROM search_api");
          await root.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
            WHERE datname='supabase_db_product' AND usename='search_api'`);
          assert.equal((await details()).statusCode,503);
          now+=16_000;
          await waitForReadiness("not_ready");
          await root.query("GRANT CONNECT ON DATABASE supabase_db_product TO search_api");
          now+=10_000;
           await waitForReadiness("ready");
           assert.equal((await categories()).json().items[0].id,"TV0000");
        } finally {
          await root.query("GRANT CONNECT ON DATABASE supabase_db_product TO search_api");
          try{await app?.close();}finally{
            for(const [key,value] of Object.entries(previous)){
              if(value===undefined)delete process.env[key];else process.env[key]=value;
            }
          }
        }
      });
      await t.test("the two PostgreSQL databases remain isolated and catalog data is unchanged",async()=>{
        for(const bad of [
          {user:"search_console_api",password:apiPass,database:"supabase_db_product"},
           {user:"search_console_migrator",password:migratorPass,database:"supabase_db_product"},
           {user:"search_console_worker",password:workerPass,database:"supabase_db_product"},
          {user:"search_api",password:catalogPass,database:"search_console"},
        ]){
          const client=new Client({...tcp,...bad});
          try {await assert.rejects(client.connect(),{code:"42501"});}
          finally {await client.end();}
        }
        const reader=new Client({...tcp,user:"search_api",password:catalogPass,database:"supabase_db_product"});
        clients.push(reader);await reader.connect();
        assert.deepEqual((await reader.query("SELECT id FROM public.products")).rows,[{id:123}]);
        assert.deepEqual((await catalog.query("SELECT id FROM search_migrations.sentinel")).rows,[{id:32}]);
        assert.equal((await catalog.query("SELECT to_regnamespace('console_migrations') AS ledger")).rows[0].ledger,null);
        assert.equal((await consoleAdmin.query("SELECT to_regnamespace('search_migrations') AS ledger")).rows[0].ledger,null);
      });
      await t.test("price sync previews without writes and atomically applies only reviewed mock prices",async()=>{
        const syncPass=password();
        await root.query(`CREATE ROLE search_price_sync LOGIN PASSWORD '${syncPass}';
          GRANT CONNECT ON DATABASE supabase_db_product TO search_price_sync`);
        await catalog.query(`ALTER TABLE public.products ADD PRIMARY KEY(id),
          ADD COLUMN category_id text, ADD COLUMN price numeric,
          ADD COLUMN currency text, ADD COLUMN status text, ADD COLUMN is_mock boolean, ADD COLUMN name_th text;
          ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
          CREATE POLICY search_api_prices ON public.products FOR SELECT TO search_api USING(status='published');
          INSERT INTO public.products VALUES
            (100000,'PT0101',1890,'THB','published',true,'fixture'),
            (100001,'PT0101',2490,'THB','published',true,'fixture'),
            (100002,'PT0101',3290,'THB','published',true,'fixture'),
            (100003,'PT0101',15,'THB','draft',true,'fixture'),
            (100004,'PT0101',16,'THB','published',false,'fixture'),
            (100005,'PT0101',17,'USD','published',true,'fixture')`);
        await catalog.query(await readFile("docs/price-sync-demo-setup.sql","utf8"));
        const writer=new Client({...tcp,user:"search_price_sync",password:syncPass,database:"supabase_db_product"});
        clients.push(writer);await writer.connect();
        const reader=new Client({...tcp,user:"search_api",password:catalogPass,database:"supabase_db_product"});
        clients.push(reader);await reader.connect();
        await assert.rejects(writer.query("UPDATE public.products SET name_th='unauthorized'"),{code:"42501"});
        await assert.rejects(reader.query("UPDATE public.products SET price=0"),{code:"42501"});
        assert.equal((await writer.query("UPDATE public.products SET price=0 WHERE id IN (100003,100004,100005)")).rowCount,0);

        const token="a".repeat(43),alternate="b".repeat(43),origin="http://127.0.0.1:3000";
        const admin={id:randomUUID(),username:"fixture-admin"};
        const expiresAt=new Date(Date.now()+60_000).toISOString();
        const settings={NODE_ENV:"development",DATA_SOURCE:"postgres",CONSOLE_PRICE_SYNC_DEMO_ENABLED:"true",
          SEARCH_DATABASE_URL:`postgresql://search_api@127.0.0.1:${port}/supabase_db_product`,SEARCH_DATABASE_PASSWORD:catalogPass,
          CONSOLE_PRICE_SYNC_DATABASE_PASSWORD:syncPass};
        const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
        Object.assign(process.env,settings);
        let app:ReturnType<typeof buildApp>|undefined;
        try {
          app=buildApp({api:null,logger:false,consoleAuth:{config:{origin,secureCookies:false},store:{
            async findAdmin(){return null;},async beginSession(){return null;},async endSession(){},async recordFailure(){},
            async findSession(hash){return [token,alternate].some(value=>sessionHash(value)===hash)?{admin,expiresAt}:null;},
          }}});
          const send=(path:string,payload:object,session=token,csrf=csrfToken(session),site=origin)=>app!.inject({
            method:"POST",url:`/admin/api/v1/sync/prices/${path}`,payload,
            headers:{origin:site,cookie:`search_console_dev=${session}`,"x-csrf-token":csrf},
          });
          const fixture=JSON.parse(await readFile("tests/fixtures/sync-price-demo.json","utf8"));
          assert.equal((await send("preview",fixture,token,"bad")).statusCode,403);
          assert.equal((await send("preview",fixture,token,csrfToken(token),"https://wrong.test")).statusCode,403);
          assert.equal((await send("preview",fixture,"c".repeat(43))).statusCode,401);
          const testItem=(patch:object)=>({version:1,items:[{...fixture.items[0],...patch}]});
          for(const patch of [{price:0},{price:"-1.00"},{price:null},{price:false},{category_id:"TV0108"},
            {article_id:100003},{article_id:100004},{article_id:100005},{article_id:199999},{is_mock:false}]){
            assert.equal((await send("preview",testItem(patch))).statusCode,400,JSON.stringify(patch));
          }
          assert.equal((await send("preview",{version:1,items:[fixture.items[0],fixture.items[0]]})).statusCode,400);
          const preview=await send("preview",fixture);
          assert.equal(preview.statusCode,200,preview.body);
          assert.equal(preview.json().changes[0].previous_price,"1890.00");
          const prices=async()=>(await catalog.query("SELECT price::text FROM public.products WHERE id>=100000 ORDER BY id")).rows.map(row=>Number(row.price));
          assert.deepEqual(await prices(),[1890,2490,3290,15,16,17]);
          assert.equal((await catalog.query("SELECT count(*)::integer AS n FROM catalog_price_sync.applied_previews")).rows[0].n,0);
          const approval=preview.json().preview_token as string;
          assert.equal((await send("apply",{preview_token:approval},alternate)).statusCode,409);
          const tampered=`${approval[0]==="A"?"B":"A"}${approval.slice(1)}`;
          assert.equal((await send("apply",{preview_token:tampered})).statusCode,409);
          const parallel=await Promise.all([send("apply",{preview_token:approval}),send("apply",{preview_token:approval})]);
          assert.deepEqual(parallel.map(r=>r.statusCode),[200,200],parallel.map(r=>r.body).join("\n"));
          assert.deepEqual(parallel.map(r=>r.json().replayed).sort(),[false,true]);
          assert.ok(parallel.every(r=>r.json().changed===1));
          assert.deepEqual(await prices(),[1990,2490,3290,15,16,17]);
          assert.equal(Number((await reader.query("SELECT price FROM public.products WHERE id=100000")).rows[0].price),1990);

          const next=await send("preview",{version:1,items:[{...fixture.items[0],price:"0.00"},fixture.items[1]]});
          assert.equal(next.statusCode,200,next.body);
          // Even a row listed as unchanged must still match the reviewed state.
          await catalog.query("UPDATE public.products SET price=2500 WHERE id=100001");
          const stale=await send("apply",{preview_token:next.json().preview_token});
          assert.equal(stale.statusCode,409,stale.body);
          assert.deepEqual(await prices(),[1990,2500,3290,15,16,17]);
          assert.equal((await catalog.query("SELECT count(*)::integer AS n FROM catalog_price_sync.applied_previews")).rows[0].n,1);
          const fresh=await send("preview",testItem({price:"0.00"}));
          assert.equal((await send("apply",{preview_token:fresh.json().preview_token})).statusCode,200);
          assert.deepEqual(await prices(),[0,2500,3290,15,16,17]);
          const noChange=await send("preview",testItem({price:"0.00"}));
          assert.equal((await send("apply",{preview_token:noChange.json().preview_token})).json().changed,0);
        } finally {
          try {await app?.close();}
          finally {
            for(const [key,value] of Object.entries(previous)){
              if(value===undefined)delete process.env[key];else process.env[key]=value;
            }
          }
        }
      });
      await t.test("concurrent administrator alias requests serialize duplicates and stale edits",async()=>{
        await catalog.query(`DROP FUNCTION catalog_search.search_products_keyword(text[],jsonb),catalog_search.category_id_scope(text[]);
          DROP SCHEMA catalog_search;
          DROP TABLE public.categories`);
        const metadata=await readFile("tests/fixtures/metadata.sql","utf8");
        await catalog.query(metadata.replace("CREATE ROLE catalog_search_reader NOLOGIN;","").replace("CREATE ROLE search_api LOGIN;",""));
        await catalog.query("CREATE SCHEMA extensions; CREATE EXTENSION pg_trgm WITH SCHEMA extensions;");
        await catalog.query(`GRANT USAGE ON SCHEMA public,extensions TO catalog_search_reader;
          GRANT SELECT ON public.categories,public.attribute_definitions,public.category_attributes,
            public.unit_conversion_rules,public.category_search_catalog,public.category_attribute_search_catalog TO catalog_search_reader`);
        const migration=async(name:string)=>(
          await readFile(resolve("migrations",`${name}.sql`),"utf8")
        ).split("-- Down Migration") as [string,string];
        for(const name of ["0002_metadata_helpers","0003_category_resolution"]){
          await catalog.query((await migration(name))[0]);
        }
        const [up,down]=await migration("0012_administrator_aliases");
        await catalog.query(up);
        await catalog.query(down);
        assert.equal((await catalog.query("SELECT count(*)::integer AS n FROM catalog_search.category_candidates('TV0108')")).rows[0].n,1);
        await catalog.query(up);
        const aliasPass=password();
        await root.query(`CREATE ROLE search_alias_admin LOGIN PASSWORD '${aliasPass}';
          GRANT catalog_search_reader TO search_alias_admin;
          GRANT CONNECT ON DATABASE supabase_db_product TO search_alias_admin`);
        await catalog.query(await readFile("docs/alias-demo-setup.sql","utf8"));
        const pool=createDemoCatalogWriter("aliases",{
          NODE_ENV:"development",DATA_SOURCE:"postgres",CONSOLE_ALIASES_DEMO_ENABLED:"true",CONSOLE_ALIASES_DATABASE_PASSWORD:aliasPass,
          SEARCH_DATABASE_URL:`postgresql://search_api@127.0.0.1:${port}/supabase_db_product`,SEARCH_DATABASE_PASSWORD:catalogPass,
        },()=>{})!;
        const repo=createConsoleAliasRepository(pool);
        const actor=()=>({id:randomUUID(),requestId:randomUUID()});
        async function oneChange<T>(attempts:[Promise<T>,Promise<T>]){
          const results=await Promise.allSettled(attempts);
          const saved=results.filter(result=>result.status==="fulfilled");
          const conflicts=results.filter(result=>result.status==="rejected");
          assert.equal(saved.length,1);
          assert.equal(conflicts.length,1);
          assert.ok(conflicts[0]!.reason instanceof AliasConflict);
          return saved[0]!.value;
        }
        try {
          const scope={category_id:"TV0108",attribute_id:null};
          const alias=await oneChange([repo.create(scope,"demo duplicate",actor()),repo.create(scope,"DEMO  DUPLICATE",actor())]);
          assert.ok(alias);
          const edited=await oneChange([repo.edit(alias.id,1,"first edit",actor()),repo.edit(alias.id,1,"second edit",actor())]);
          assert.equal(edited?.version,2);
          assert.deepEqual((await repo.audit(alias.id,null))?.events.map(event=>event.version),[2,1]);
          assert.equal((await repo.list(scope,null))?.items.length,1);
        } finally {await pool.end();}
      });
      await t.test("configuration versions are masked, immutable and restored only as drafts",async configurationTests=>{
        const origin="http://127.0.0.1:3000",cookieToken=randomBytes(32).toString("base64url");
        const apiToken=randomBytes(32).toString("base64url"),unusedModelSecret=randomBytes(20).toString("hex");
        const settings={CONSOLE_DATABASE_ENABLED:"true",CONSOLE_ORIGIN:origin,NODE_ENV:"development",HOST:"127.0.0.1",
          CONSOLE_DATABASE_URL:`postgresql://search_console_api@127.0.0.1:${port}/search_console`,CONSOLE_DATABASE_PASSWORD:apiPass,
          SEARCH_API_ENABLED:"true",SEARCH_API_TOKEN:apiToken,DATA_SOURCE:"postgres",
          SEARCH_DATABASE_URL:`postgresql://search_api@127.0.0.1:${port}/supabase_db_product`,SEARCH_DATABASE_PASSWORD:catalogPass,
          SEARCH_DATABASE_POOL_MAX:"4",SEARCH_QUERY_CACHE_TTL_MS:"45000",SEARCH_QUERY_CACHE_MAX_ENTRIES:"96",
          SEARCH_CATEGORY_SEMANTIC_ENABLED:"false",SEARCH_PRODUCT_HYBRID_ENABLED:"false",LLAMA_EMBEDDING_API_KEY:unusedModelSecret};
        const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
        Object.assign(process.env,settings);
        let app:ReturnType<typeof buildApp>|undefined,other:ReturnType<typeof buildApp>|undefined;
        try {
          await consoleAdmin.query(`INSERT INTO search_console.admin_sessions(token_hash,user_id)
            SELECT $1,id FROM search_console.admin_users WHERE username='fixture-admin'`,[sessionHash(cookieToken)]);
          app=buildApp({logger:false});
          const path="/admin/api/v1/configuration";
          const headers={origin,cookie:`search_console_dev=${cookieToken}`,"x-csrf-token":csrfToken(cookieToken)};
          const send=(suffix:string,payload?:object)=>app!.inject({
            url:path+suffix,method:payload?"POST":"GET",headers,payload,
          });
          assert.equal((await app.inject({url:path,headers:{authorization:`Bearer ${apiToken}`}})).statusCode,401);
          assert.equal((await app.inject({method:"POST",url:`${path}/drafts`,headers:{...headers,"x-csrf-token":"wrong"},payload:{}})).statusCode,403);
          assert.equal((await app.inject({method:"POST",url:`${path}/drafts`,headers:{...headers,origin:"https://wrong.test"},payload:{}})).statusCode,403);
          const initial=await send("");
          assert.equal(initial.statusCode,200,initial.body);
          const values={catalog_pool_max:4,query_cache_ttl_ms:45_000,query_cache_max_entries:96};
          assert.deepEqual(initial.json().effective.values,values);
          assert.deepEqual(initial.json().effective.credential_status,{
            search_token:"configured",catalog_password:"configured",console_password:"configured",embedding_api_key:"not_configured",
          });
          for(const secret of [cookieToken,apiToken,apiPass,catalogPass,unusedModelSecret])assert.ok(!initial.body.includes(secret));
          assert.equal(initial.json().active,null);
          assert.equal((await send("/versions")).json().items.length,0);

          const create=await send("/drafts",{});
          assert.equal(create.statusCode,200,create.body);
          const state=create.json(),draft=state.draft;
          assert.deepEqual(state.active.settings,values);
          assert.equal(state.active.kind,"baseline");
          assert.equal(draft.revision,1);
          assert.equal((await send("/drafts",{})).statusCode,409);
          const action=(name:string,payload:object)=>send(`/drafts/${draft.id}/${name}`,payload);
          assert.deepEqual((await action("validate",{revision:1})).json().draft.validation.issues,[{field:null,code:"no_changes"}]);
          const unexpected=await action("edit",{revision:1,settings:{...values,token:apiToken,password:apiPass}});
          assert.equal(unexpected.statusCode,400,unexpected.body);
          assert.ok(!unexpected.body.includes(apiPass) && !unexpected.body.includes(apiToken));
          assert.equal((await action("edit",{revision:1,settings:{...values,query_cache_ttl_ms:"100"}})).statusCode,400);
          const invalid=await action("edit",{revision:1,settings:{...values,catalog_pool_max:6,query_cache_ttl_ms:0}});
          assert.equal(invalid.statusCode,200,invalid.body);
          assert.equal(invalid.json().draft.validation,null);
          const checked=(await action("validate",{revision:2})).json();
          assert.deepEqual(checked.draft.validation,{ok:false,version_id:null,issues:[
            {field:"catalog_pool_max",code:"out_of_range"},{field:"query_cache_ttl_ms",code:"out_of_range"},
          ]});
          const candidate={...values,catalog_pool_max:3};
          const edited=(await action("edit",{revision:2,settings:candidate})).json();
          assert.deepEqual(edited.diff,[{field:"catalog_pool_max",before:4,after:3,apply_mode:"controlled_restart"}]);
          assert.equal(edited.draft.validation,null);
          const validated=(await action("validate",{revision:3})).json();
          assert.equal(validated.draft.validation.ok,true);
          const saved=validated.draft.validation.version_id;
          assert.equal((await action("validate",{revision:3})).json().draft.validation.version_id,saved);
          const versions=(await send("/versions")).json().items;
          assert.deepEqual(versions.map((item:{kind:string})=>item.kind),["validated","baseline"]);
          assert.equal((await send(`/versions?before=${versions[0].number}`)).json().items[0].id,state.active.id);
          await assert.rejects(runtime.pool.query("UPDATE search_console.configuration_versions SET kind='baseline'"),{code:"42501"});

          process.env.SEARCH_QUERY_CACHE_MAX_ENTRIES="64";
          other=buildApp({logger:false});
          const drift=(await other.inject({url:path,headers})).json();
          assert.equal(drift.matches_effective,false);
          assert.equal(drift.effective.values.query_cache_max_entries,64);
          assert.equal(drift.draft.validation,null);
          const driftValidation=(await other.inject({method:"POST",url:`${path}/drafts/${draft.id}/validate`,headers,
            payload:{revision:3}})).json();
          assert.deepEqual(driftValidation.draft.validation.issues,[{field:null,code:"effective_drift"}]);
          assert.equal((await action("validate",{revision:3})).json().draft.validation.version_id,saved);

          const overlapping=await Promise.all([
            action("edit",{revision:3,settings:{...candidate,query_cache_max_entries:68}}),
            action("edit",{revision:3,settings:{...candidate,query_cache_max_entries:72}}),
          ]);
          assert.deepEqual(overlapping.map(r=>r.statusCode).sort(),[200,409]);
          assert.equal(overlapping.find(r=>r.statusCode===200)!.json().draft.validation,null);
          assert.equal((await send(`/versions/${saved}/restore`,{})).statusCode,409);
          assert.equal((await action("discard",{revision:4})).json().draft,null);
          assert.equal((await send(`/versions/${randomUUID()}/restore`,{})).statusCode,404);
          const restored=(await send(`/versions/${saved}/restore`,{})).json();
          assert.notEqual(restored.draft.id,draft.id);
          assert.equal(restored.draft.restored_from,saved);
          assert.equal(restored.draft.validation,null);
          assert.deepEqual(restored.draft.settings,candidate);
          assert.equal(restored.active.id,state.active.id);
          assert.deepEqual((await send("")).json().effective.values,values);
          await other.close();
          other=undefined;
          process.env.SEARCH_QUERY_CACHE_MAX_ENTRIES=settings.SEARCH_QUERY_CACHE_MAX_ENTRIES;

          await configurationTests.test("runtime activation drains the worker, pins jobs and survives a controlled restart",async()=>{
            const workerDb=createConsoleDatabase(readConsoleWorkerDatabaseConfig({
              CONSOLE_WORKER_DATABASE_URL:`postgresql://search_console_worker@127.0.0.1:${port}/search_console`,
              CONSOLE_WORKER_DATABASE_PASSWORD:workerPass,
            }),undefined,"worker");
            const stopWorker=new AbortController(),failures:unknown[]=[];
            let release!:()=>void;
            const hold=new Promise<void>(resolve=>{release=resolve;});
            let runningVersion:string|null|undefined;
            const worker=runConsoleWorker(createWorkerJobs(workerDb),new Map([["verification",async({job,save})=>{
              runningVersion=job.configuration_version;
              await save({step:"started"});
              await hold;
              await save({step:"verified"});
            }]]),stopWorker.signal,error=>failures.push(error),{
              pollMs:35,beforeClaim:()=>acknowledgeWorkerConfiguration(workerDb),
            });
            async function waitFor<T>(load:()=>Promise<T>,accept:(result:T)=>boolean) {
              const deadline=performance.now()+5_000;
              do {
                const result=await load();
                if(accept(result))return result;
                await delay(30);
              } while(performance.now()<deadline);
              assert.fail("Configuration or job did not reach the expected state");
            }
            try {
              const jobs="/admin/api/v1/jobs";
              const submit=async(key:string)=>{
                const result=await app!.inject({url:jobs,method:"POST",headers:{...headers,"idempotency-key":key},
                  payload:{kind:"verification",scope:"products"}});
                assert.equal(result.statusCode,201,result.body);
                return result.json().job;
              };
              const prior=await submit("before-configuration-activation");
              assert.equal(prior.configuration_version,state.active.id);
              await waitFor(async()=>(await app!.inject({url:`${jobs}/${prior.id}`,headers})).json().job,
                job=>job?.checkpoint?.step==="started");

              const hot={...values,query_cache_ttl_ms:34_000};
              const restoredPath=`/drafts/${restored.draft.id}`;
              assert.equal((await send(`${restoredPath}/edit`,{revision:1,settings:hot})).statusCode,200);
              const hotId=(await send(`${restoredPath}/validate`,{revision:2})).json().draft.validation.version_id;
              const activate={revision:2,version_id:hotId,mode:"runtime_rebuild",confirm:true};
              assert.equal((await send(`${restoredPath}/activate`,{...activate,confirm:false})).statusCode,400);
              assert.equal((await send(`${restoredPath}/activate`,{...activate,mode:"controlled_restart"})).statusCode,409);
              const accepted=await send(`${restoredPath}/activate`,activate);
              assert.equal(accepted.statusCode,200,accepted.body);
              assert.equal(accepted.json().activation.completed_at,null);
              assert.equal((await send(`${restoredPath}/discard`,{revision:2})).statusCode,409);
              assert.equal((await send(`${restoredPath}/activate`,activate)).statusCode,409);

              // This fixture dropped the readiness function for the Aliases test. A failed candidate must keep the old values.
              await delay(1_200);
              const failed=(await send("")).json();
              assert.equal(failed.activation.api_ack_at,null);
              assert.deepEqual(failed.effective.values,values);
              await catalog.query(`CREATE FUNCTION catalog_search.search_products_keyword(text[],jsonb)
                RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
                CREATE FUNCTION catalog_search.category_id_scope(text[]) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb'`);
              const get=async()=>(await send("")).json();
              const apiReady=await waitFor(get,result=>!!result.activation?.api_ack_at);
              assert.equal(apiReady.active.id,state.active.id);
              assert.equal(apiReady.effective.version_id,hotId);
              assert.equal(apiReady.activation.worker_ack_at,null);
              assert.equal(runningVersion,state.active.id);
              release();
              const applied=await waitFor(get,result=>!!result.activation?.completed_at);
              assert.equal(applied.active.id,hotId);
              assert.equal(applied.draft,null);
              assert.deepEqual(applied.effective.values,hot);
              assert.equal((await submit("after-configuration-activation")).configuration_version,hotId);
              const oldJob=(await app!.inject({url:`${jobs}/${prior.id}`,headers})).json().job;
              assert.equal(oldJob.configuration_version,state.active.id);

              const restartDraft=(await send("/drafts",{})).json().draft;
              const restartPath=`/drafts/${restartDraft.id}`,restartValues={...hot,catalog_pool_max:3};
              assert.equal((await send(`${restartPath}/edit`,{revision:1,settings:restartValues})).statusCode,200);
              const restartId=(await send(`${restartPath}/validate`,{revision:2})).json().draft.validation.version_id;
              assert.equal((await send(`${restartPath}/activate`,{revision:2,version_id:restartId,
                mode:"controlled_restart",confirm:true})).statusCode,200);
              await waitFor(get,result=>!!result.activation?.worker_ack_at);
              await delay(1_100);
              const waiting=await get();
              assert.equal(waiting.activation.api_ack_at,null);
              assert.equal(waiting.active.id,hotId);
              assert.deepEqual(waiting.effective.values,hot);
              await app!.close();
              app=buildApp({logger:false});
              const restarted=await waitFor(get,result=>!!result.activation?.completed_at);
              assert.equal(restarted.active.id,restartId);
              assert.equal(restarted.effective.version_id,restartId);
              assert.deepEqual(restarted.effective.values,restartValues);
              await app.close();
              app=buildApp({logger:false});
              assert.deepEqual((await get()).effective.values,restartValues);
              await assert.rejects(workerDb.pool.query("UPDATE search_console.configuration_state SET active_version=active_version"),{code:"42501"});
              assert.deepEqual(failures,[]);
            } finally {release();stopWorker.abort();await worker;await workerDb.close();}
          });
        } finally {
          try {await Promise.all([app?.close(),other?.close()]);}
          finally {
            for(const [key,value] of Object.entries(previous)){
              if(value===undefined)delete process.env[key];else process.env[key]=value;
            }
          }
        }
      });
      await t.test("mounted Console entrypoints keep credentials separate and recover queued work",async()=>{
        const apiToken=randomBytes(32).toString("base64url"),cookieToken=randomBytes(32).toString("base64url");
        const origin="http://127.0.0.1:3190";
        const paths={
          api:join(cwd,"console-api.json"),worker:join(cwd,"console-worker.json"),migration:join(cwd,"console-migration.json"),
        };
        const endpoint=(role:string,db:string)=>`postgresql://${role}@127.0.0.1:${port}/${db}`;
        const file=(path:string,value:object)=>writeFile(path,JSON.stringify(value),{mode:0o600});
        await Promise.all([
          file(paths.api,{CONSOLE_ORIGIN:origin,CONSOLE_DATABASE_URL:endpoint("search_console_api","search_console"),
            CONSOLE_DATABASE_PASSWORD:apiPass,SEARCH_DATABASE_URL:endpoint("search_api","supabase_db_product"),
            SEARCH_DATABASE_PASSWORD:catalogPass,SEARCH_API_TOKEN:apiToken}),
          file(paths.worker,{CONSOLE_WORKER_DATABASE_URL:endpoint("search_console_worker","search_console"),
            CONSOLE_WORKER_DATABASE_PASSWORD:workerPass}),
          file(paths.migration,{CONSOLE_MIGRATION_DATABASE_URL:endpoint("search_console_migrator","search_console"),
            CONSOLE_MIGRATION_DATABASE_PASSWORD:migratorPass}),
        ]);
        await consoleAdmin.query(`INSERT INTO search_console.admin_sessions(token_hash,user_id)
          SELECT $1,id FROM search_console.admin_users WHERE username='fixture-admin'`,[sessionHash(cookieToken)]);
        const cleanEnv={PATH:process.env.PATH};
        const script=(name:string,...args:string[])=>["--import",import.meta.resolve("tsx"),resolve(`console-api/src/scripts/${name}.ts`),...args];
        const plan=await exec(process.execPath,script("migrate-console-database","plan"),{
          cwd,env:{...cleanEnv,CONSOLE_MIGRATION_CONFIG_FILE:paths.migration},timeout:6_000,
        });
        assert.deepEqual(JSON.parse(plan.stdout).pending,[]);
        await assert.rejects(exec(process.execPath,script("migrate-console-database","plan"),{
          cwd,env:{...cleanEnv,CONSOLE_MIGRATION_CONFIG_FILE:paths.worker},timeout:6_000,
        }),{code:1});
        await assert.rejects(exec(process.execPath,script("run-console-worker"),{
          cwd,env:{...cleanEnv,CONSOLE_WORKER_CONFIG_FILE:paths.api},timeout:6_000,
        }),{code:1});

        let api:ChildProcess|undefined,worker:ChildProcess|undefined,logs="";
        function start(name:string,variable:string,path:string) {
          const child=spawn(process.execPath,script(name),{cwd,env:{...cleanEnv,[variable]:path},stdio:["ignore","pipe","pipe"]});
          child.stdout.on("data",chunk=>{logs+=String(chunk);});
          child.stderr.on("data",chunk=>{logs+=String(chunk);});
          return child;
        }
        async function stop(child:ChildProcess|undefined){
          if(!child || child.exitCode!==null || child.signalCode!==null)return;
          const exited=once(child,"exit",{signal:AbortSignal.timeout(7_000)});
          child.kill("SIGTERM");
          try {await exited;} catch(error){child.kill("SIGKILL");throw error;}
        }
        async function until(check:()=>Promise<boolean>){
          const end=performance.now()+5_000;
          do {
            if(await check())return;
            await delay(40);
          } while(performance.now()<end);
          assert.fail("Mounted Console entrypoint did not reach the expected state");
        }
        const call=(path:string,init?:RequestInit)=>fetch(origin+path,{...init,signal:AbortSignal.timeout(2_000)});
        const ready=()=>until(async()=>call("/health").then(r=>r.ok,()=>false));
        const headers={cookie:`search_console_dev=${cookieToken}`,"x-csrf-token":csrfToken(cookieToken),origin};
        const jobs="/admin/api/v1/jobs";
        const submit=async(key:string)=>{
          const response=await call(jobs,{method:"POST",headers:{...headers,"content-type":"application/json","idempotency-key":key},
            body:JSON.stringify({kind:"verification",scope:"products"})});
          assert.equal(response.status,201);
          return (await response.json()).job.id as string;
        };
        const state=async(id:string)=>(await (await call(`${jobs}/${id}`,{headers})).json()).job?.state;
        try {
          api=start("start-console-container","CONSOLE_API_CONFIG_FILE",paths.api);
          await ready();
          const id=await submit("mounted-worker-first");
          assert.equal(await state(id),"queued");
          worker=start("run-console-worker","CONSOLE_WORKER_CONFIG_FILE",paths.worker);
          await until(async()=>await state(id)==="completed");
          await stop(worker);
          worker=undefined;
          const second=await submit("mounted-worker-after-stop");
          assert.equal(await state(second),"queued");
          await stop(api);
          api=start("start-console-container","CONSOLE_API_CONFIG_FILE",paths.api);
          await ready();
          assert.equal(await state(id),"completed");
          assert.equal(await state(second),"queued");
          worker=start("run-console-worker","CONSOLE_WORKER_CONFIG_FILE",paths.worker);
          await until(async()=>await state(second)==="completed");
          for(const secret of [apiToken,cookieToken,apiPass,workerPass,migratorPass,catalogPass])
            assert.ok(!logs.includes(secret));
        } finally {await Promise.all([stop(api),stop(worker)]);}
      });
    } finally {await runtime.close();}
  } finally {
    try {await Promise.allSettled(clients.map(client=>client.end()));}
    finally {
      if(started)await exec("pg_ctl",["-D",data,"-m","immediate","-w","stop"]);
      await rm(temp,{recursive:true,force:true});
    }
  }
});
