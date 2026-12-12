import assert from "node:assert/strict";
import {mkdtemp,rm,symlink,writeFile,chmod} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {applyConsoleContainerApiEnvironment,loadConsoleContainerEnvironment,validateConsoleContainerEnvironment}
  from "../console-api/src/deployment/console-container-config.js";

const api={
  CONSOLE_ORIGIN:"http://127.0.0.1:3190",
  CONSOLE_DATABASE_URL:"postgresql://search_console_api@127.0.0.1:55450/search_console",
  CONSOLE_DATABASE_PASSWORD:"fixture-api-password",
  SEARCH_DATABASE_URL:"postgresql://search_api@127.0.0.1:55450/supabase_db_product",
  SEARCH_DATABASE_PASSWORD:"fixture-catalog-password",SEARCH_API_TOKEN:"a".repeat(43),
};
const worker={
  CONSOLE_WORKER_DATABASE_URL:"postgresql://search_console_worker@127.0.0.1:55450/search_console",
  CONSOLE_WORKER_DATABASE_PASSWORD:"fixture-worker-password",
};
const migration={
  CONSOLE_MIGRATION_DATABASE_URL:"postgresql://search_console_migrator@127.0.0.1:55450/search_console",
  CONSOLE_MIGRATION_DATABASE_PASSWORD:"fixture-migration-password",
};

test("each Console container accepts only its own credentials and local endpoints",()=>{
  for(const [role,config] of [["api",api],["worker",worker],["migration",migration]] as const){
    assert.doesNotThrow(()=>validateConsoleContainerEnvironment(config,role));
    for(const [other,secret] of [["api",api],["worker",worker],["migration",migration]] as const){
      if(other!==role)assert.throws(()=>validateConsoleContainerEnvironment({...config,...secret},role),/Invalid Console container configuration/);
    }
  }
  assert.equal(validateConsoleContainerEnvironment({...api,CONSOLE_ORIGIN:"https://localhost:3443"},"api").CONSOLE_ORIGIN,
    "https://localhost:3443");
  assert.throws(()=>validateConsoleContainerEnvironment({...api,HOST:"0.0.0.0"},"api"),/Invalid Console container configuration/);
  assert.throws(()=>validateConsoleContainerEnvironment({...worker,
    CONSOLE_WORKER_DATABASE_URL:migration.CONSOLE_MIGRATION_DATABASE_URL},"worker"),/Invalid Console database/);
  assert.throws(()=>validateConsoleContainerEnvironment({...worker,CONSOLE_EMBEDDING_ENABLED:"true"},"worker"));
});

test("explicit Tailscale HTTP uses only the exact VPN IPv4 binding and matching origin",()=>{
  const origin="http://100.116.20.59:3190",environment:NodeJS.ProcessEnv={};
  assert.throws(()=>validateConsoleContainerEnvironment({...api,CONSOLE_ORIGIN:origin},"api"));
  const vpn={...api,CONSOLE_ORIGIN:origin,CONSOLE_TAILSCALE_HTTP_ENABLED:"true"};
  applyConsoleContainerApiEnvironment(validateConsoleContainerEnvironment(vpn,"api"),environment);
  assert.equal(environment.CONSOLE_ORIGIN,origin);
  assert.equal(environment.HOST,"100.116.20.59");
  assert.equal(environment.PORT,"3190");
  for(const CONSOLE_ORIGIN of [
    "http://0.0.0.0:3190","http://192.168.1.2:3190","http://100.128.0.1:3190",
    "http://100.116.20.59:3100","http://100.116.20.59:3190/console/","https://bplutonix.example.ts.net",
  ])assert.throws(()=>validateConsoleContainerEnvironment({...vpn,CONSOLE_ORIGIN},"api"));
});

test("mounted Console API config erases inherited settings and fixes the local binding",()=>{
  const environment={
    HOST:"0.0.0.0",PORT:"5000",NODE_ENV:"production",DATA_SOURCE:"mock",HOME:"fixture",
    CONSOLE_WORKER_DATABASE_PASSWORD:"external-worker",SEARCH_PRODUCT_HYBRID_ENABLED:"true",
    CONSOLE_PRICE_SYNC_DEMO_ENABLED:"true",LLAMA_EMBEDDING_API_KEY:"external-embedding",
  };
  applyConsoleContainerApiEnvironment(validateConsoleContainerEnvironment(api,"api"),environment);
  assert.deepEqual(environment,{...api,HOME:"fixture",HOST:"127.0.0.1",PORT:"3190",NODE_ENV:"development",DATA_SOURCE:"postgres",
    CONSOLE_DATABASE_ENABLED:"true",CONSOLE_WEB_ENABLED:"true",SEARCH_API_ENABLED:"true"});
});

test("split Console backend serves only on loopback with the existing browser origin",()=>{
  const origin="http://100.116.20.59:3190";
  const vpn={...api,CONSOLE_ORIGIN:origin,CONSOLE_TAILSCALE_HTTP_ENABLED:"true"};
  const config=validateConsoleContainerEnvironment(vpn,"api",true);
  assert.equal(config.HOST,"127.0.0.1");
  assert.equal(config.PORT,"3191");
  assert.equal(config.CONSOLE_ORIGIN,origin);
  assert.equal(config.CONSOLE_WEB_ENABLED,"false");
  assert.equal(config.CONSOLE_LOCAL_PROXY_ENABLED,"true");
  assert.throws(()=>validateConsoleContainerEnvironment(api,"api",true),/requires a Tailscale origin/);
});

test("Console mount rejects files readable by others and symbolic links",{skip:process.getuid?.()===0},async()=>{
  const dir=await mkdtemp(join(tmpdir(),"console-container-config-"));
  try {
    const file=join(dir,"worker.json"),alias=join(dir,"link.json");
    await writeFile(file,JSON.stringify(worker),{mode:0o600});
    assert.deepEqual(await loadConsoleContainerEnvironment(file,"worker"),worker);
    await symlink(file,alias);
    await assert.rejects(loadConsoleContainerEnvironment(alias,"worker"),/private configuration file/);
    await chmod(file,0o644);
    await assert.rejects(loadConsoleContainerEnvironment(file,"worker"),/private configuration file/);
  } finally {await rm(dir,{recursive:true,force:true});}
});
