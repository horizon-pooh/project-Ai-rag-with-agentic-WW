import {randomUUID} from "node:crypto";
import type {Pool,PoolClient} from "pg";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";

export type AliasScope={category_id:string;attribute_id:string|null};
type Actor={id:string;requestId:string};
type AliasRow=AliasScope & {id:string;label:string;normalized:string;active:boolean;version:number;updated_at:Date};
const columns="id,category_id,attribute_id,label,normalized,active,version,updated_at";
const pageSize=50;

export class AliasConflict extends Error {}
export class InvalidAliasLabel extends Error {}

async function transaction<T>(database:Pick<Pool,"connect">,readOnly:boolean,work:(client:PoolClient)=>Promise<T>) {
  const client=await database.connect();
  let reusable=false;
  try {
    await client.query(readOnly?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN");
    const {rows:[identity]}=await client.query<{ok:boolean}>(`SELECT
      current_database()='supabase_db_product' AND current_user='search_alias_admin' AND session_user=current_user
      AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND pg_has_role(current_user,'catalog_search_reader','USAGE')
      AND NOT EXISTS(SELECT 1 FROM pg_roles p WHERE p.oid<>r.oid AND p.rolname<>'catalog_search_reader'
        AND pg_has_role(r.oid,p.oid,'MEMBER'))
      AND NOT has_schema_privilege(r.oid,'public','CREATE')
      AND NOT EXISTS(SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
        WHERE n.nspname='public' AND t.relkind IN ('r','p','v')
        AND (has_any_column_privilege(r.oid,t.oid,'INSERT,UPDATE') OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE')))
      AS ok FROM pg_roles r WHERE r.rolname=current_user`);
    if(!identity?.ok)throw new Error("Unexpected alias database identity");
    // Keep duplicate checks against legacy names and all administrator writes in one order.
    if(!readOnly)await client.query("SELECT pg_advisory_xact_lock(18000,53)");
    const result=await work(client);
    await client.query("COMMIT");
    reusable=true;
    return result;
  } catch(error) {
    if(databaseErrorCode(error)==="23505")throw new AliasConflict();
    throw error;
  } finally {client.release(!reusable);}
}

async function target(client:PoolClient,scope:AliasScope) {
  const {rows:[row]}=scope.attribute_id===null?
    await client.query<{name:string;aliases:string[]}>(`SELECT name_th AS name,coalesce(aliases,'{}') AS aliases
      FROM public.category_search_catalog WHERE category_id=$1`,[scope.category_id]):
    await client.query<{name:string;aliases:string[]}>(`SELECT name_th AS name,coalesce(aliases,'{}') AS aliases
      FROM public.category_attribute_search_catalog WHERE category_id=$1 AND attribute_id=$2`,
    [scope.category_id,scope.attribute_id]);
  return row??null;
}

async function checkLabel(client:PoolClient,scope:AliasScope,label:string) {
  const {rows:[row]}=await client.query<{normalized:string}>("SELECT catalog_search.normalize_label($1) AS normalized",[label]);
  if(!row?.normalized || /^[a-z]{2}[0-9]{4}$/.test(row.normalized))throw new InvalidAliasLabel();
  const legacy=scope.attribute_id===null?
    await client.query("SELECT 1 FROM catalog_search.category_label_matches_before_admin_aliases($1) LIMIT 1",[label]):
    await client.query("SELECT 1 FROM catalog_search.attribute_label_matches_before_admin_aliases($1,$2) LIMIT 1",[scope.category_id,label]);
  if(legacy.rows.length)throw new AliasConflict();
}

async function recordEvent(client:PoolClient,operation:"create"|"edit"|"deactivate",row:AliasRow,previousLabel:string|null,actor:Actor) {
  await client.query(`INSERT INTO catalog_search.administrator_alias_events(alias_id,operation,version,previous_label,label,actor_id,request_id)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[row.id,operation,row.version,previousLabel,row.label,actor.id,actor.requestId]);
}

export function createConsoleAliasRepository(database:Pick<Pool,"connect">) {
  return {
    list(scope:AliasScope,after:string|null) {
      return transaction(database,true,async client=>{
        const metadata=await target(client,scope);
        if(!metadata)return null;
        const {rows}=await client.query<AliasRow>(`SELECT ${columns} FROM catalog_search.administrator_aliases
          WHERE category_id=$1 AND attribute_id IS NOT DISTINCT FROM $2::text AND ($3::uuid IS NULL OR id>$3)
          ORDER BY id LIMIT $4`,[scope.category_id,scope.attribute_id,after,pageSize+1]);
        const items=rows.slice(0,pageSize).map(row=>({...row,origin:"administrator" as const}));
        return {target:{...scope,name:metadata.name},legacy:metadata.aliases.slice(0,200).map(label=>({label,origin:"legacy" as const})),
          legacy_truncated:metadata.aliases.length>200,items,next_after:rows.length>pageSize?items.at(-1)!.id:null};
      });
    },
    create(scope:AliasScope,label:string,actor:Actor) {
      return transaction(database,false,async client=>{
        if(!await target(client,scope))return null;
        await checkLabel(client,scope,label);
        const {rows:[row]}=await client.query<AliasRow>(`INSERT INTO catalog_search.administrator_aliases(id,category_id,attribute_id,label)
          VALUES($1,$2,$3,$4) RETURNING ${columns}`,[randomUUID(),scope.category_id,scope.attribute_id,label]);
        await recordEvent(client,"create",row!,null,actor);
        return row!;
      });
    },
    edit(id:string,version:number,label:string|null,actor:Actor) {
      return transaction(database,false,async client=>{
        const {rows:[current]}=await client.query<AliasRow>(`SELECT ${columns} FROM catalog_search.administrator_aliases WHERE id=$1`,[id]);
        if(!current)return null;
        if(current.version!==version || !current.active)throw new AliasConflict();
        if(label===current.label)return current;
        if(label!==null){
          if(!await target(client,current))throw new AliasConflict();
          await checkLabel(client,current,label);
        }
        const {rows:[row]}=await client.query<AliasRow>(`UPDATE catalog_search.administrator_aliases
          SET label=coalesce($3,label),active=($3::text IS NOT NULL),version=version+1,updated_at=clock_timestamp()
          WHERE id=$1 AND version=$2 AND active RETURNING ${columns}`,[id,version,label]);
        if(!row)throw new AliasConflict();
        await recordEvent(client,label===null?"deactivate":"edit",row,current.label,actor);
        return row;
      });
    },
    audit(id:string,before:number|null) {
      return transaction(database,true,async client=>{
        if(!(await client.query("SELECT id FROM catalog_search.administrator_aliases WHERE id=$1",[id])).rows.length)return null;
        const {rows}=await client.query<{version:number}>(`SELECT operation,version,previous_label,label,actor_id,request_id,created_at
          FROM catalog_search.administrator_alias_events WHERE alias_id=$1 AND ($2::integer IS NULL OR version<$2)
          ORDER BY version DESC LIMIT $3`,[id,before,pageSize+1]);
        return {events:rows.slice(0,pageSize),next_before:rows.length>pageSize?rows[pageSize-1]!.version:null};
      });
    },
  };
}

export type ConsoleAliasRepository=ReturnType<typeof createConsoleAliasRepository>;
