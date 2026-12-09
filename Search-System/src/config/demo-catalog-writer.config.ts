import {Pool} from "pg";
import {readDatabaseConfig} from "./database.config.js";
import {databaseErrorCode} from "../database/postgres.js";

const writers={
  priceSync:{flag:"CONSOLE_PRICE_SYNC_DEMO_ENABLED",password:"CONSOLE_PRICE_SYNC_DATABASE_PASSWORD",user:"search_price_sync",application:"search-console-price-sync"},
  documentTransform:{flag:"CONSOLE_DOCUMENT_TRANSFORM_DEMO_ENABLED",password:"CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD",user:"search_document_transform",application:"search-console-document-transform"},
  aliases:{flag:"CONSOLE_ALIASES_DEMO_ENABLED",password:"CONSOLE_ALIASES_DATABASE_PASSWORD",user:"search_alias_admin",application:"search-console-aliases"},
} as const;

export function createDemoCatalogWriter(kind:keyof typeof writers,values:NodeJS.ProcessEnv,onIdleError:(code:string)=>void) {
  const writer=writers[kind];
  const enabled=values[writer.flag]??"false";
  if(enabled==="false")return null;
  const catalog=readDatabaseConfig(values);
  const password=values[writer.password];
  if(enabled!=="true" || values.NODE_ENV!=="development" || !catalog || !password?.trim())
    throw new Error(`${writer.flag} requires an explicit development demo catalog and writer credentials`);
  // Bind the writer to exactly the same catalog endpoint as Search.
  const pool=new Pool({host:catalog.host,port:catalog.port,database:catalog.database,user:writer.user,password,
    ssl:false,max:2,connectionTimeoutMillis:5000,statement_timeout:5000,query_timeout:7500,
    idle_in_transaction_session_timeout:5000,application_name:writer.application,
    options:"-c search_path=pg_catalog -c row_security=on -c lock_timeout=3000"});
  pool.on("error",error=>onIdleError(databaseErrorCode(error)));
  return pool;
}
