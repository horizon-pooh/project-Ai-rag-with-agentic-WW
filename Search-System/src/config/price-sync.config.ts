import {Pool} from "pg";
import {readDatabaseConfig} from "./database.config.js";
import {databaseErrorCode} from "../database/postgres.js";

export function createDemoPriceSyncPool(values:NodeJS.ProcessEnv,onIdleError:(code:string)=>void) {
  const enabled=values.CONSOLE_PRICE_SYNC_DEMO_ENABLED??"false";
  if(enabled==="false")return null;
  const catalog=readDatabaseConfig(values);
  const password=values.CONSOLE_PRICE_SYNC_DATABASE_PASSWORD;
  if(enabled!=="true" || values.NODE_ENV!=="development" || !catalog || !password?.trim())
    throw new Error("Price Sync requires an explicit development demo catalog and writer credentials");
  // Bind the writer to exactly the same catalog endpoint as Search.
  const pool=new Pool({host:catalog.host,port:catalog.port,database:catalog.database,user:"search_price_sync",password,
    ssl:false,max:2,connectionTimeoutMillis:5000,statement_timeout:5000,query_timeout:7500,
    idle_in_transaction_session_timeout:5000,application_name:"search-console-price-sync",
    options:"-c search_path=pg_catalog -c row_security=on -c lock_timeout=3000"});
  pool.on("error",error=>onIdleError(databaseErrorCode(error)));
  return pool;
}
