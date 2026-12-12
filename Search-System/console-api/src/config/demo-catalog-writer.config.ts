import {Pool} from "pg";
import {readDatabaseConfig} from "../../../shared/src/config/database.config.js";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";

const writers={
  priceSync:{flag:"CONSOLE_PRICE_SYNC_DEMO_ENABLED",password:"CONSOLE_PRICE_SYNC_DATABASE_PASSWORD",user:"search_price_sync",application:"search-console-price-sync"},
  documentTransform:{flag:"CONSOLE_DOCUMENT_TRANSFORM_DEMO_ENABLED",password:"CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD",user:"search_document_transform",application:"search-console-document-transform"},
  projectDocuments:{flag:"CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED",password:"CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD",user:"search_document_transform",application:"search-console-project-documents"},
  aliases:{flag:"CONSOLE_ALIASES_DEMO_ENABLED",password:"CONSOLE_ALIASES_DATABASE_PASSWORD",user:"search_alias_admin",application:"search-console-aliases"},
} as const;

export function createDemoCatalogWriter(kind:keyof typeof writers,values:NodeJS.ProcessEnv,onIdleError:(code:string)=>void) {
  const writer=writers[kind];
  const enabled=values[writer.flag]??"false";
  if(enabled==="false")return null;
  const catalog=readDatabaseConfig(values);
  const password=values[writer.password];
  if(enabled!=="true" || (kind!=="projectDocuments" && values.NODE_ENV!=="development") || !catalog || !password?.trim())
    throw new Error(`${writer.flag} requires a configured catalog and separate writer credentials`);
  // Bind the writer to exactly the same catalog endpoint as Search.
  // The project API and worker share a role with a two-connection limit.
  const max=kind==="projectDocuments" && values.CONSOLE_DOCUMENT_BATCH_ENABLED==="true"?1:2;
  return catalogWriterPool(catalog.host,catalog.port,writer.user,password,writer.application,max,onIdleError);
}

export function createProjectDocumentWorker(values:NodeJS.ProcessEnv,onIdleError:(code:string)=>void) {
  const enabled=values.CONSOLE_DOCUMENT_BATCH_ENABLED??"false";
  if(enabled==="false")return null;
  const url=new URL(values.CONSOLE_DOCUMENT_TRANSFORM_DATABASE_URL??"");
  const password=values.CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD;
  const port=Number(url.port||5432);
  if(enabled!=="true" || values.CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED!=="true" ||
    !["postgresql:","postgres:"].includes(url.protocol) || !["127.0.0.1","localhost","[::1]"].includes(url.hostname) ||
    url.username!==writers.projectDocuments.user || url.pathname!=="/supabase_db_product" ||
    url.password || url.search || url.hash || !Number.isInteger(port) || port<1 || port>65535 || !password?.trim())
    throw new Error("Invalid private Console document worker database configuration");
  const host=url.hostname==="[::1]"?"::1":url.hostname;
  return catalogWriterPool(host,port,url.username,password,"search-console-document-worker",1,onIdleError);
}

function catalogWriterPool(host:string,port:number,user:string,password:string,application_name:string,max:number,onIdleError:(code:string)=>void) {
  const pool=new Pool({host,port,database:"supabase_db_product",user,password,
    ssl:false,max,connectionTimeoutMillis:5000,statement_timeout:5000,query_timeout:7500,
    idle_in_transaction_session_timeout:5000,application_name,
    options:"-c search_path=pg_catalog -c row_security=on -c lock_timeout=3000"});
  pool.on("error",error=>onIdleError(databaseErrorCode(error)));
  return pool;
}
