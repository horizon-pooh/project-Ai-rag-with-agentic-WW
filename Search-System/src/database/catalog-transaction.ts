import {CATALOG_STATEMENT_TIMEOUT_MS} from "../config/database.config.js";
import type {SearchExecution} from "../runtime/search-deadline.js";
import type {CatalogClient,CatalogPool} from "../types/catalog-read.types.js";
import type {PoolClient,QueryResultRow} from "pg";

function checkout(pool:CatalogPool,execution:SearchExecution):Promise<PoolClient> {
  execution.remainingMs();
  const {signal}=execution;
  // pg bounds its own queue wait. If the HTTP budget expires first, return any
  // late checkout to the pool without starting a transaction.
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener("abort",abort,{once:true});
    Promise.resolve().then(()=>{
      execution.remainingMs();
      return pool.connect();
    }).then(client=>{
      signal.removeEventListener("abort",abort);
      if(signal.aborted)client.release();
      else resolve(client);
    },error=>{
      signal.removeEventListener("abort",abort);
      reject(error);
    });
  });
}

/** One checked-out connection per read snapshot; never hold it across model I/O. */
export async function readCatalogTransaction<T>(pool:CatalogPool,action:(client:CatalogClient)=>Promise<T>,execution?:SearchExecution):Promise<T> {
  const client=await (execution?checkout(pool,execution):pool.connect());
  let released=false,destroy=false;
  const release=(discard:boolean)=>{
    if(!released){released=true;client.release(discard);}
  };
  // pg discards the checked-out socket on abort. Never ROLLBACK on or reuse an
  // interrupted connection. PostgreSQL has disconnect checks and a SQL timeout.
  const abort=()=>release(true);
  execution?.signal.addEventListener("abort",abort,{once:true});
  const db:CatalogClient=execution?{
    async query<R extends QueryResultRow>(text:string,values?:unknown[]){
      const ms=Math.min(CATALOG_STATEMENT_TIMEOUT_MS,execution.remainingMs());
      await client.query("SELECT pg_catalog.set_config('statement_timeout',$1,true)",[`${ms}ms`]);
      execution.remainingMs();
      const result=await client.query<R>(text,values);
      execution.remainingMs();
      return result;
    },
  }:client;
  try {
    execution?.remainingMs();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    execution?.remainingMs();
    const value=await action(db);
    execution?.remainingMs();
    await client.query("COMMIT");
    execution?.remainingMs();
    return value;
  } catch(error) {
    if(!released && !execution?.signal.aborted){
      // pg's client-side read timeout is not a SQL cancel. Discard rather than
      // enqueueing ROLLBACK behind a query the driver has stopped waiting for.
      destroy=error instanceof Error && (error.message==="Query read timeout" ||
        ("code" in error && error.code==="CATALOG_DB_IDENTITY_INVALID"));
      if(!destroy){try {await client.query("ROLLBACK");}catch{destroy=true;}}
    }
    execution?.remainingMs();
    throw error;
  } finally {
    execution?.signal.removeEventListener("abort",abort);
    release(destroy);
  }
}
