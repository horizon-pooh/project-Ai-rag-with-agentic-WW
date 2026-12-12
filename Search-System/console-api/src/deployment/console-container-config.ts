import {readDatabaseConfig} from "../../../shared/src/config/database.config.js";
import {readConsoleDatabaseConfig,readConsoleMigrationConfig,readConsoleWorkerDatabaseConfig} from "../config/console-database.config.js";
import {isTailscaleIPv4,readConsoleAuthConfig} from "../config/console-auth.config.js";
import {readEmbeddingWorkerConfig} from "../../../shared/src/config/embedding-worker.config.js";
import {readToolApiConfig} from "../../../shared/src/config/tool-api.config.js";
import {readProductHybridConfig} from "../../../shared/src/config/product-hybrid.config.js";
import {readCategorySemanticConfig} from "../../../shared/src/config/category-semantic.config.js";
import {readQueryCacheConfig} from "../../../shared/src/config/query-cache.config.js";
import {readBackfillProfile} from "../../../shared/src/embeddings/backfill.cli.js";
import {applyServerEnvironment,readPrivateJson,SERVER_KEYS} from "../../../shared/src/deployment/server-config.js";
import {readFile} from "node:fs/promises";
import {parse} from "dotenv";

const modelKeys=SERVER_KEYS.filter(key=>key.startsWith("EMBEDDING_") || key==="LLAMA_EMBEDDING_API_KEY");
const keys={
  api:[
    ...SERVER_KEYS.filter(key=>!["NODE_ENV","HOST","PORT","DATA_SOURCE","SEARCH_API_ENABLED"].includes(key) && !key.startsWith("SEARCH_TELEMETRY_")),
    "CONSOLE_DATABASE_URL","CONSOLE_DATABASE_PASSWORD","CONSOLE_DATABASE_POOL_MAX","CONSOLE_ORIGIN","CONSOLE_TAILSCALE_HTTP_ENABLED",
    "CONSOLE_EMBEDDING_ENABLED",
    "CONSOLE_PRICE_SYNC_DEMO_ENABLED","CONSOLE_PRICE_SYNC_DATABASE_PASSWORD",
    "CONSOLE_DOCUMENT_TRANSFORM_DEMO_ENABLED","CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED","CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD",
    "CONSOLE_DOCUMENT_BATCH_ENABLED",
    "CONSOLE_ALIASES_DEMO_ENABLED","CONSOLE_ALIASES_DATABASE_PASSWORD",
  ],
  worker:[
    "CONSOLE_WORKER_DATABASE_URL","CONSOLE_WORKER_DATABASE_PASSWORD","CONSOLE_EMBEDDING_ENABLED",
    "CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED",
    "CONSOLE_DOCUMENT_BATCH_ENABLED","CONSOLE_DOCUMENT_TRANSFORM_DATABASE_URL","CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD",
    "EMBEDDING_WORKER_DATABASE_URL","EMBEDDING_WORKER_DATABASE_PASSWORD",...modelKeys,
  ],
  migration:["CONSOLE_MIGRATION_DATABASE_URL","CONSOLE_MIGRATION_DATABASE_PASSWORD"],
} as const;
type Role=keyof typeof keys;

export function createConsoleContainerConfiguration(source:Record<string,string>,role:Role) {
  const values=Object.fromEntries(keys[role].flatMap(key=>source[key]===undefined?[]:[[key,source[key]]]));
  validateConsoleContainerEnvironment(values,role);
  return values;
}

export function validateConsoleContainerEnvironment(raw:unknown,role:Role,behindLocalProxy=false):Record<string,string> {
  if(!raw || typeof raw!=="object" || Array.isArray(raw))throw new Error("Invalid Console container configuration");
  const allowed:readonly string[]=keys[role];
  const entries=Object.entries(raw);
  if(entries.some(([key,value])=>!allowed.includes(key) || typeof value!=="string" || value.length>8192 || value.includes("\0")))
    throw new Error("Invalid Console container configuration");
  const values=Object.fromEntries(entries) as Record<string,string>;
  if(role==="migration")readConsoleMigrationConfig(values);
  if(role==="worker"){
    readConsoleWorkerDatabaseConfig(values);
    const enabled=values.CONSOLE_EMBEDDING_ENABLED??"false";
    if(enabled!=="true" && enabled!=="false")throw new Error("Invalid Console worker mode");
    if(enabled==="true"){
      readBackfillProfile(values);
      readEmbeddingWorkerConfig(values);
    }
  }
  if(role==="api"){
    const vpnEnabled=values.CONSOLE_TAILSCALE_HTTP_ENABLED??"false";
    if(vpnEnabled!=="true" && vpnEnabled!=="false")throw new Error("Invalid Console Tailscale mode");
    let host="127.0.0.1";
    if(vpnEnabled==="true"){
      const origin=new URL(values.CONSOLE_ORIGIN??"");
      if(origin.origin!==values.CONSOLE_ORIGIN || origin.protocol!=="http:" || origin.port!=="3190" || !isTailscaleIPv4(origin.hostname))
        throw new Error("Require a Tailscale IPv4 Console origin with port 3190");
      host=origin.hostname;
    }
    if(behindLocalProxy && vpnEnabled!=="true")throw new Error("Split Console requires a Tailscale origin");
    Object.assign(values,{NODE_ENV:"development",HOST:behindLocalProxy?"127.0.0.1":host,
      PORT:behindLocalProxy?"3191":"3190",DATA_SOURCE:"postgres",
      SEARCH_API_ENABLED:"true",CONSOLE_DATABASE_ENABLED:"true",CONSOLE_WEB_ENABLED:behindLocalProxy?"false":"true"});
    if(behindLocalProxy)values.CONSOLE_LOCAL_PROXY_ENABLED="true";
    const auth=readConsoleAuthConfig(values);
    if(vpnEnabled==="false" && !["http://127.0.0.1:3190","https://localhost:3443"].includes(auth.origin))
      throw new Error("Require the local Console origin");
    readConsoleDatabaseConfig(values);
    readDatabaseConfig(values);
    readToolApiConfig(values);
    readProductHybridConfig(values);
    readCategorySemanticConfig(values);
    readQueryCacheConfig(values);
  }
  return values;
}

export async function loadConsoleContainerEnvironment(path:string,role:Role,behindLocalProxy=false) {
  if(process.getuid?.()===0)throw new Error("Run Console containers as the non-root config owner");
  return validateConsoleContainerEnvironment(await readPrivateJson(path),role,behindLocalProxy);
}

export async function loadConsoleMigrationEnvironment() {
  const mounted=process.env.CONSOLE_MIGRATION_CONFIG_FILE;
  return mounted?loadConsoleContainerEnvironment(mounted,"migration"):parse(await readFile(".env","utf8"));
}

export function applyConsoleContainerApiEnvironment(values:Record<string,string>,target:NodeJS.ProcessEnv=process.env) {
  for(const key of Object.keys(target))if(key.startsWith("CONSOLE_"))delete target[key];
  applyServerEnvironment(values,target);
}
