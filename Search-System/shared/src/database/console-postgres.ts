import {Pool,type ClientBase,type PoolClient,type PoolConfig} from "pg";
import {CONSOLE_API_ROLE,CONSOLE_DATABASE,CONSOLE_MIGRATOR_ROLE,CONSOLE_WORKER_ROLE,SEARCH_TELEMETRY_ROLE} from "../../../console-api/src/config/console-database.config.js";
import {databaseErrorCode} from "./postgres.js";

class ConsoleIdentityError extends Error {
  readonly code="CONSOLE_DB_IDENTITY_INVALID";
  constructor() { super("Console database identity or permissions do not match this operation"); }
}

type Mode="runtime"|"migrator"|"worker"|"telemetry";
type QueryClient=Pick<ClientBase,"query">;

/** Verify the live session, not just the URL. No elevated or shared account is accepted. */
export async function checkConsoleIdentity(client:QueryClient,mode:Mode) {
  const {rows:[identity]}=await client.query<{
    database:string; role:string; session_role:string; database_owner:string; restricted:boolean;
    catalog_role:boolean; read_only:boolean; runtime_scope:boolean; worker_scope:boolean;
  }>(`
    SELECT d.datname AS database,r.rolname AS role,session_user AS session_role,pg_get_userbyid(d.datdba) AS database_owner,
      NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
        AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS restricted,
      EXISTS(SELECT 1 FROM pg_roles c WHERE c.rolname IN ('search_api','catalog_search_reader','embedding_worker')
        AND pg_has_role(r.oid,c.oid,'MEMBER')) AS catalog_role,
      current_setting('default_transaction_read_only')='on' AS read_only,
      NOT has_database_privilege(r.oid,d.oid,'CREATE,TEMP')
        AND NOT coalesce(has_schema_privilege(r.oid,p.oid,'CREATE'),false)
        AND n.nspowner=d.datdba AND has_schema_privilege(r.oid,n.oid,'USAGE') AND NOT has_schema_privilege(r.oid,n.oid,'CREATE')
        AND l.nspowner=d.datdba AND NOT has_schema_privilege(r.oid,l.oid,'USAGE,CREATE')
        AND (SELECT count(*) FROM pg_class t WHERE t.relnamespace=l.oid AND t.relkind='r'
          AND t.relname IN ('checksums','pgmigrations') AND t.relowner=d.datdba
          AND NOT has_table_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES'))=2
       AS runtime_scope,
       (SELECT count(*) FROM pg_class t WHERE t.relnamespace=n.oid AND t.relname IN ('admin_users','admin_sessions','admin_auth_audit')
         AND NOT has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES')
         AND NOT has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER'))=3 AS worker_scope
    FROM pg_database d JOIN pg_roles r ON r.rolname=current_user
    LEFT JOIN pg_namespace p ON p.nspname='public'
    LEFT JOIN pg_namespace n ON n.nspname='search_console'
    LEFT JOIN pg_namespace l ON l.nspname='console_migrations'
    WHERE d.datname=current_database()
  `);
   const role=mode==="runtime"?CONSOLE_API_ROLE:mode==="worker"?CONSOLE_WORKER_ROLE:
     mode==="telemetry"?SEARCH_TELEMETRY_ROLE:CONSOLE_MIGRATOR_ROLE;
  if(!identity || identity.database!==CONSOLE_DATABASE || identity.role!==role || identity.session_role!==role ||
     identity.database_owner!==CONSOLE_MIGRATOR_ROLE || !identity.restricted || identity.catalog_role ||
      (mode!=="migrator" && (!identity.runtime_scope || identity.read_only)) ||
       ((mode==="worker" || mode==="telemetry") && !identity.worker_scope))throw new ConsoleIdentityError();
  return {database:CONSOLE_DATABASE,role,readOnly:identity.read_only};
}

/** Separate from the catalog pool, and not registered in the Public Search app. */
export function createConsoleDatabase(config:PoolConfig,onIdleError:(code:string)=>void=()=>{},mode:"runtime"|"worker"|"telemetry"="runtime") {
  const pool=new Pool(config);
  pool.on("error",error=>onIdleError(databaseErrorCode(error)));
  let closing:Promise<void>|undefined;
  const verify=(client:PoolClient)=>checkConsoleIdentity(client,mode);
  return {
    pool,
    async connect() {
      const client=await pool.connect();
      try {await verify(client);return client;}
      catch(error){client.release(true);throw error;}
    },
    async check() {
      const client=await pool.connect();
      // Reject before handing an unverified identity back to the pool.
      let verified=false;
      try { const identity=await verify(client);verified=true;return identity; }
      finally { client.release(!verified); }
    },
    close() { return closing??=pool.end(); },
  };
}

export async function checkConsoleAuthDatabase(database:Pick<ReturnType<typeof createConsoleDatabase>,"connect">) {
  const client=await database.connect();
  let ready=false;
  try {
    const result=await client.query<{installed:boolean}>(`SELECT to_regclass('search_console.admin_users') IS NOT NULL
      AND to_regclass('search_console.admin_sessions') IS NOT NULL
      AND to_regclass('search_console.admin_auth_audit') IS NOT NULL AS installed`);
    if(!result.rows[0]?.installed)throw Object.assign(new Error("Apply Console auth migrations"),{code:"CONSOLE_SCHEMA_UNAVAILABLE"});
    ready=true;
  } finally {client.release(!ready);}
}
