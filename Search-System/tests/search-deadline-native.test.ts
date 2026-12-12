import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {randomBytes} from "node:crypto";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {get} from "node:http";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {promisify} from "node:util";
import {test} from "node:test";
import {Client,Pool} from "pg";
import {buildApp} from "../shared/src/app.js";
import {databasePoolOptions} from "../shared/src/config/database.config.js";
import {readCatalogTransaction} from "../shared/src/database/catalog-transaction.js";
import {createSearchDeadline} from "../shared/src/runtime/search-deadline.js";
import {validateToolSearchResponse} from "../shared/src/validation/tool-search.validation.js";

const exec=promisify(execFile);
const native=process.env.SEARCH_DEADLINE_TEST_NATIVE==="1";
const token="x".repeat(43),headers={authorization:`Bearer ${token}`};

async function pickPort():Promise<number> {
  const server=createServer();
  await new Promise<void>((resolve,reject)=>{
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  const address=server.address();
  await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  assert.ok(address && typeof address!=="string");
  return address.port;
}

async function until(check:()=>Promise<boolean>) {
  const end=performance.now()+2_000;
  while(performance.now()<end){
    if(await check())return;
    await delay(15);
  }
  assert.fail("PostgreSQL did not reach the expected activity state within 2s");
}

test("native PostgreSQL: deadline, disconnect and pool cleanup", {skip:!native,timeout:45_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),"search-deadline-"));
  const data=join(root,"data"),password=randomBytes(20).toString("hex");
  let started=false,admin:Client|undefined,pool:Pool|undefined;
  try {
    const port=await pickPort(),passwordFile=join(root,"password");
    await writeFile(passwordFile,password,{mode:0o600});
    await exec("initdb",["-D",data,"--username=deadline_admin","--auth-local=trust","--auth-host=scram-sha-256",`--pwfile=${passwordFile}`]);
    // Use a separate cluster and a random TCP port; no application env is loaded.
    const socket=root.replace(/'/g,"'\\''");
    await exec("pg_ctl",["-D",data,"-l",join(root,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port} -k '${socket}'`,"-w","start"]);
    started=true;
    admin=new Client({host:root,port,user:"deadline_admin",database:"postgres",connectionTimeoutMillis:2_000});
    await admin.connect();
    await admin.query(`CREATE ROLE search_api LOGIN PASSWORD '${password}'`);
    const db=new Pool({...databasePoolOptions({host:"127.0.0.1",port,user:"search_api",database:"supabase_db_product",password,max:1}),
      database:"postgres"});
    pool=db;
    assert.equal((await db.query("SHOW client_connection_check_interval")).rows[0].client_connection_check_interval,"100ms");
    const pid=(await db.query<{pid:number}>("SELECT pg_backend_pid() pid")).rows[0]!.pid;
    const active=async(label:string)=>{
      const result=await admin!.query("SELECT 1 FROM pg_stat_activity WHERE usename='search_api' AND state='active' AND query LIKE $1",[`%${label}%`]);
      return result.rowCount===1;
    };

    await t.test("SQL statement timeout rolls back and reuses the same connection",async()=>{
      const execution={signal:new AbortController().signal,remainingMs:()=>60};
      await assert.rejects(readCatalogTransaction(db,async client=>{
        await client.query("SELECT pg_sleep(3)");
      },execution),{code:"57014"});
      const next=await db.query("SELECT pg_backend_pid() pid, current_setting('statement_timeout') AS timeout");
      assert.deepEqual(next.rows[0],{pid,timeout:"10s"});
      assert.equal(db.idleCount,1);
    });

    await t.test("a checkout that arrives after the deadline is returned without SQL",async()=>{
      const held=await db.connect(),deadline=createSearchDeadline(90);
      let began=false;
      try{
        await assert.rejects(readCatalogTransaction(db,async()=>{
          began=true;
        },deadline.execution),{code:"SEARCH_DEADLINE_EXCEEDED"});
        assert.equal(db.waitingCount,1);
      } finally {deadline.close();held.release();}
      const next=await db.query("SELECT pg_backend_pid() pid");
      assert.equal(next.rows[0].pid,pid);
      assert.equal(began,false);
      assert.equal(db.waitingCount,0);
      assert.equal(db.idleCount,1);
    });

    await t.test("multiple SQL stages share one HTTP deadline; timed-out request returns v1 503",async()=>{
      const stages:string[]=[];
      const app=buildApp({api:{token},database:null,logger:false,searchDeadlineMs:700,catalog:{
        async search(_input,execution){
          return readCatalogTransaction(db,async client=>{
            await client.query("SELECT pg_sleep(0.15)");
            stages.push("first completed");
            await client.query("SELECT pg_sleep(4) /* deadline-staged */");
            stages.push("second completed");
            throw new Error("deadline fixture ran too far");
          },execution);
        },
        async findDetails(){return null;},
      }});
      try {
        const address=await app.listen({host:"127.0.0.1",port:0});
        const begin=performance.now();
        const response=await fetch(`${address}/api/search`,{method:"POST",
          headers:{...headers,"content-type":"application/json"},body:JSON.stringify({query:"ทีวี"}),
          signal:AbortSignal.timeout(2_000)});
        assert.equal(response.status,503);
        assert.ok(performance.now()-begin<2_000);
        const body=await response.json();
        assert.equal(body.status,"search_unavailable");
        assert.equal(body.request_id,response.headers.get("x-request-id"));
        assert.ok(validateToolSearchResponse(body).valid);
        assert.deepEqual(stages,["first completed"]);
        await until(async()=>!await active("deadline-staged"));
        assert.equal((await db.query("SELECT 1 AS ok")).rows[0].ok,1);
        assert.equal(db.idleCount,1);
      } finally {await app.close();}
    });

    await t.test("disconnect over HTTP stops active SQL before its database timeout and frees the pool",async()=>{
      let nextStage=false;
      const app=buildApp({api:{token},database:null,logger:false,catalog:{
        async search(){throw new Error("unexpected search");},
        async findDetails(article,execution){
          return readCatalogTransaction(db,async client=>{
            if(article===100000){
              await client.query("SELECT pg_sleep(6) /* deadline-disconnected */");
              nextStage=true;
            }
            await client.query("SELECT 1");
            return null;
          },execution);
        },
      }});
      const address=await app.listen({host:"127.0.0.1",port:0});
      const request=get(`${address}/api/products/100000`,{headers});
      request.on("error",()=>{});
      try {
        await until(()=>active("deadline-disconnected"));
        const lostPid=(await admin!.query<{pid:number}>(
          "SELECT pid FROM pg_stat_activity WHERE usename='search_api' AND state='active'")).rows[0]!.pid;
        request.destroy();
        await until(async()=>!await active("deadline-disconnected"));
        const after=await app.inject({url:"/api/products/100001",headers});
        assert.equal(after.statusCode,404);
        assert.equal(after.json().issues[0].code,"product_not_found");
        assert.equal(nextStage,false);
        assert.notEqual((await db.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,lostPid);
        assert.equal(db.idleCount,1);
      } finally {request.destroy();await app.close();}
    });
  } finally {
    try {
      await pool?.end();
      await admin?.end();
    } finally {
      if(started)await exec("pg_ctl",["-D",data,"-m","immediate","-w","stop"]);
      await rm(root,{recursive:true,force:true});
    }
  }
});
