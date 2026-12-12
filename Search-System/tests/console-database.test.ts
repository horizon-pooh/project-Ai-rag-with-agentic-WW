import assert from "node:assert/strict";
import {test} from "node:test";
import {readConsoleDatabaseConfig,readConsoleMigrationConfig} from "../console-api/src/config/console-database.config.js";
import {createConsoleDatabase} from "../shared/src/database/console-postgres.js";
import {buildApp} from "../shared/src/app.js";

const runtime=()=>({
  CONSOLE_DATABASE_ENABLED:"true",
  CONSOLE_DATABASE_URL:"postgresql://search_console_api@127.0.0.1:15432/search_console",
  CONSOLE_DATABASE_PASSWORD:"fixture-separate-password",
});
const migration=()=>({
  CONSOLE_MIGRATION_DATABASE_URL:"postgresql://search_console_migrator@127.0.0.1/search_console",
  CONSOLE_MIGRATION_DATABASE_PASSWORD:"fixture-migration-password",
});

test("Console is opt-in and never reads catalog or migration credentials as runtime config",()=>{
  assert.equal(readConsoleDatabaseConfig({}),null);
  assert.equal(readConsoleDatabaseConfig({...migration(),DATA_SOURCE:"postgres",SEARCH_DATABASE_URL:"ignored"}),null);
  assert.throws(()=>readConsoleDatabaseConfig({...migration(),CONSOLE_DATABASE_ENABLED:"true",SEARCH_DATABASE_PASSWORD:"unused"}));
  const cfg=readConsoleDatabaseConfig(runtime())!;
  assert.equal(cfg.user,"search_console_api");
  assert.equal(cfg.database,"search_console");
  assert.equal(cfg.port,15432);
  assert.equal(cfg.password,"fixture-separate-password");
  assert.equal(cfg.max,3);
  assert.equal(cfg.connectionTimeoutMillis,5000);
  assert.equal(cfg.statement_timeout,5000);
  assert.equal(cfg.options,"-c search_path=pg_catalog");
  assert.equal(readConsoleDatabaseConfig({...runtime(),CONSOLE_DATABASE_URL:"postgres://search_console_api@[::1]/search_console",CONSOLE_DATABASE_POOL_MAX:"1"})?.host,"::1");
});

test("Console rejects wrong URL scope, options, credentials and bounds without leaking values",()=>{
  for(const patch of [
    {CONSOLE_DATABASE_ENABLED:"1"},
    {CONSOLE_DATABASE_URL:"postgres://search_api@127.0.0.1/search_console"},
    {CONSOLE_DATABASE_URL:"postgres://search_console_migrator@127.0.0.1/search_console"},
    {CONSOLE_DATABASE_URL:"postgres://search_console_api@127.0.0.1/supabase_db_product"},
    {CONSOLE_DATABASE_URL:"postgres://search_console_api@192.0.2.42/search_console"},
    {CONSOLE_DATABASE_URL:"postgres://search_console_api:never-print@127.0.0.1/search_console"},
    {CONSOLE_DATABASE_URL:"postgres://search_console_api@127.0.0.1/search_console?options=bad"},
    {CONSOLE_DATABASE_URL:"postgres://search_console_api@127.0.0.1/search_console#not-allowed"},
    {CONSOLE_DATABASE_URL:"postgres://search_console_api@127.0.0.1:0/search_console"},
    {CONSOLE_DATABASE_URL:"http://search_console_api@127.0.0.1/search_console"},
    {CONSOLE_DATABASE_PASSWORD:" "},
    {CONSOLE_DATABASE_POOL_MAX:"6"},
    {CONSOLE_DATABASE_POOL_MAX:"1.0"},
  ]){
    assert.throws(()=>readConsoleDatabaseConfig({...runtime(),...patch}),error=>
      error instanceof Error && !error.message.includes("never-print") && !error.message.includes("postgres://"));
  }
});

test("migrator requires a distinct Console role, URL and password",()=>{
  assert.throws(()=>readConsoleMigrationConfig(runtime()));
  assert.throws(()=>readConsoleMigrationConfig({...migration(),CONSOLE_MIGRATION_DATABASE_URL:runtime().CONSOLE_DATABASE_URL}));
  const cfg=readConsoleMigrationConfig(migration());
  assert.equal(cfg.user,"search_console_migrator");
  assert.equal(cfg.port,5432);
  assert.equal(cfg.password,"fixture-migration-password");
  assert.equal(cfg.lock_timeout,5000);
  assert.equal(cfg.statement_timeout,30_000);
});

test("unused Console pool closes once; public app does not require a Console database",async()=>{
  const db=createConsoleDatabase(readConsoleDatabaseConfig(runtime())!);
  assert.equal(db.pool.totalCount,0);
  assert.equal(db.close(),db.close());
  await db.close();
  const previous=process.env.CONSOLE_DATABASE_ENABLED;
  process.env.CONSOLE_DATABASE_ENABLED="false";
  const app=buildApp({database:null,api:null,logger:false});
  try {
    assert.deepEqual((await app.inject({url:"/health"})).json(),{status:"ok",service:"search-system"});
    const disabled=await app.inject({url:"/admin/api/v1/session"});
    assert.equal(disabled.statusCode,404);
    assert.equal(disabled.json().issues[0].code,"route_not_found");
  } finally {
    if(previous===undefined)delete process.env.CONSOLE_DATABASE_ENABLED;
    else process.env.CONSOLE_DATABASE_ENABLED=previous;
    await app.close();
  }
});
