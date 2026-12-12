import type {ClientConfig,PoolConfig} from "pg";

export const CONSOLE_DATABASE="search_console";
export const CONSOLE_API_ROLE="search_console_api";
export const CONSOLE_MIGRATOR_ROLE="search_console_migrator";
export const CONSOLE_WORKER_ROLE="search_console_worker";
export const SEARCH_TELEMETRY_ROLE="search_telemetry_writer";

function connection(raw:string|undefined,password:string|undefined,user:string,applicationName:string):ClientConfig {
  let url:URL;
  try { url=new URL(raw??""); }
  catch { throw new Error("Invalid Console database URL"); }
  if(!["postgres:","postgresql:"].includes(url.protocol) || !["127.0.0.1","localhost","[::1]"].includes(url.hostname) ||
     url.username!==user || url.pathname!==`/${CONSOLE_DATABASE}` || url.password || url.href.includes("?") || url.href.includes("#") ||
     !password?.trim())throw new Error("Invalid Console database credentials or endpoint");
  const port=Number(url.port||"5432");
  if(!Number.isInteger(port) || port<1 || port>65535)throw new Error("Invalid Console database port");
  return {host:url.hostname==="[::1]"?"::1":url.hostname,port,database:CONSOLE_DATABASE,user,password,ssl:false,
    connectionTimeoutMillis:5000,application_name:applicationName,options:"-c search_path=pg_catalog"};
}

export function readConsoleDatabaseConfig(values:NodeJS.ProcessEnv):PoolConfig|null {
  const enabled=values.CONSOLE_DATABASE_ENABLED??"false";
  if(enabled==="false")return null;
  if(enabled!=="true")throw new Error("CONSOLE_DATABASE_ENABLED must be true or false");
  const max=values.CONSOLE_DATABASE_POOL_MAX??"3";
  if(!/^[1-5]$/.test(max))throw new Error("CONSOLE_DATABASE_POOL_MAX must be an integer from 1 to 5");
  return {...connection(values.CONSOLE_DATABASE_URL,values.CONSOLE_DATABASE_PASSWORD,CONSOLE_API_ROLE,"search-console-api"),
    max:Number(max),idleTimeoutMillis:30_000,statement_timeout:5000,query_timeout:7500,idle_in_transaction_session_timeout:5000};
}

export function readConsoleMigrationConfig(values:NodeJS.ProcessEnv):ClientConfig {
  return {...connection(values.CONSOLE_MIGRATION_DATABASE_URL,values.CONSOLE_MIGRATION_DATABASE_PASSWORD,
    CONSOLE_MIGRATOR_ROLE,"search-console-migration"),statement_timeout:30_000,lock_timeout:5000};
}

export function readConsoleWorkerDatabaseConfig(values:NodeJS.ProcessEnv):PoolConfig {
  return {...connection(values.CONSOLE_WORKER_DATABASE_URL,values.CONSOLE_WORKER_DATABASE_PASSWORD,
    CONSOLE_WORKER_ROLE,"search-console-worker"),max:2,statement_timeout:5000,query_timeout:7500,
    idle_in_transaction_session_timeout:5000};
}

export function readSearchTelemetryDatabaseConfig(values:NodeJS.ProcessEnv):PoolConfig|null {
  if(values.SEARCH_TELEMETRY_DATABASE_URL===undefined && values.SEARCH_TELEMETRY_DATABASE_PASSWORD===undefined)return null;
  return {...connection(values.SEARCH_TELEMETRY_DATABASE_URL,values.SEARCH_TELEMETRY_DATABASE_PASSWORD,
    SEARCH_TELEMETRY_ROLE,"search-public-telemetry"),max:1,connectionTimeoutMillis:1000,statement_timeout:1500,
    query_timeout:2000,idle_in_transaction_session_timeout:2000};
}
