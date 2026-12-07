import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {randomBytes} from "node:crypto";
import {copyFile,mkdir,mkdtemp,rm,writeFile,appendFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {promisify} from "node:util";
import {Client} from "pg";
import {readConsoleDatabaseConfig,readConsoleMigrationConfig} from "../src/config/console-database.config.js";
import {checkConsoleIdentity,createConsoleDatabase} from "../src/database/console-postgres.js";
import {migrateConsoleUp,planConsoleMigrations} from "../src/database/migrations.js";

const exec=promisify(execFile);
const native=process.env.CONSOLE_DB_TEST_NATIVE==="1";
const directory=resolve("migrations-console");
const invalid={code:"CONSOLE_DB_IDENTITY_INVALID"};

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
  const adminPass=password(),migratorPass=password(),apiPass=password(),catalogPass=password();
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
      CREATE ROLE search_api LOGIN PASSWORD '${catalogPass}'`);
    await root.query("CREATE DATABASE search_console OWNER search_console_migrator");
    await root.query("CREATE DATABASE supabase_db_product");
    await root.query(`REVOKE ALL ON DATABASE search_console FROM PUBLIC;
      REVOKE ALL ON DATABASE supabase_db_product FROM PUBLIC;
      GRANT CONNECT ON DATABASE search_console TO search_console_api;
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
    try {
      await t.test("planning only reads; runtime requires the migrated schema",async()=>{
        assert.deepEqual((await planConsoleMigrations(migrator,directory)).pending,["0001_console_schema"]);
        const {rows:[schemas]}=await consoleAdmin.query("SELECT to_regnamespace('search_console') AS app,to_regnamespace('console_migrations') AS ledger");
        assert.deepEqual(schemas,{app:null,ledger:null});
        await assert.rejects(runtime.check(),invalid);
        assert.equal(runtime.pool.totalCount,0);
      });
      await t.test("CLI uses only the private Console migration file; up is idempotent",async()=>{
        const cwd=join(temp,"cli");
        await mkdir(join(cwd,"migrations-console"),{recursive:true});
        await copyFile(join(directory,"0001_console_schema.sql"),join(cwd,"migrations-console","0001_console_schema.sql"));
        await writeFile(join(cwd,".env.console-migration.local"),
          Object.entries(vars).map(([k,v])=>`${k}=${v}`).join("\n")+"\n",{mode:0o600});
        const cli=resolve("src/scripts/migrate-console-database.ts");
        const run=async(action:string)=>{
          const {stdout,stderr}=await exec(process.execPath,["--import",import.meta.resolve("tsx"),cli,action],{
            cwd,env:{...process.env,CONSOLE_MIGRATION_DATABASE_URL:"postgresql://ignored@127.0.0.1/ignored",
              CONSOLE_MIGRATION_DATABASE_PASSWORD:"ignored"},timeout:6000});
          assert.equal(stderr,"");
          assert.ok(!stdout.includes(migratorPass));
          return JSON.parse(stdout);
        };
        assert.deepEqual((await run("plan")).pending,["0001_console_schema"]);
        assert.deepEqual((await run("up")).applied,["0001_console_schema"]);
        assert.deepEqual((await run("up")).applied,[]);
        assert.deepEqual((await run("plan")).pending,[]);
        const {rows:[ledger]}=await migrator.query(`SELECT
          (SELECT count(*)::int FROM console_migrations.checksums) AS checksums,
          (SELECT count(*)::int FROM console_migrations.pgmigrations) AS history`);
        assert.deepEqual(ledger,{checksums:1,history:1});
      });
      await t.test("runtime passes identity but cannot migrate, create objects or read the ledger",async()=>{
        assert.deepEqual(await runtime.check(),{database:"search_console",role:"search_console_api",readOnly:false});
        const client=await runtime.pool.connect();
        try {
          assert.equal((await client.query("SELECT 1 AS ok")).rows[0].ok,1);
          await assert.rejects(planConsoleMigrations(client,directory),invalid);
          await assert.rejects(migrateConsoleUp(client,directory),invalid);
          for(const sql of ["CREATE TABLE search_console.denied(id int)","CREATE TEMP TABLE denied(id int)",
            "SELECT * FROM console_migrations.checksums","SELECT * FROM console_migrations.pgmigrations"])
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
        await copyFile(join(directory,"0001_console_schema.sql"),file);
        await appendFile(file,"\n-- fixture change\n");
        await assert.rejects(planConsoleMigrations(migrator,tampered),/checksum/);
        await assert.rejects(migrateConsoleUp(migrator,tampered),/checksum/);
        assert.deepEqual(await migrateConsoleUp(migrator,directory),[]);
      });
      await t.test("the two PostgreSQL databases remain isolated and catalog data is unchanged",async()=>{
        for(const bad of [
          {user:"search_console_api",password:apiPass,database:"supabase_db_product"},
          {user:"search_console_migrator",password:migratorPass,database:"supabase_db_product"},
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
    } finally {await runtime.close();}
  } finally {
    try {await Promise.allSettled(clients.map(client=>client.end()));}
    finally {
      if(started)await exec("pg_ctl",["-D",data,"-m","immediate","-w","stop"]);
      await rm(temp,{recursive:true,force:true});
    }
  }
});
