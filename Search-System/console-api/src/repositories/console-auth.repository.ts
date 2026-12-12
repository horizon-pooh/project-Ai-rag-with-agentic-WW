import {randomUUID} from "node:crypto";
import type {ClientBase,Pool,PoolClient} from "pg";
import {checkConsoleIdentity} from "../../../shared/src/database/console-postgres.js";

export interface ConsoleAdmin {id:string;username:string}
export interface ConsoleSession {admin:ConsoleAdmin;expiresAt:string}
export interface ConsoleAuthStore {
  findAdmin(username:string):Promise<(ConsoleAdmin & {passwordHash:string})|null>;
  findSession(hash:string):Promise<ConsoleSession|null>;
  beginSession(userId:string,hash:string,previousHash:string|null,requestId:string):Promise<ConsoleSession|null>;
  endSession(hash:string,requestId:string):Promise<void>;
  recordFailure(requestId:string):Promise<void>;
}

type QueryClient=Pick<ClientBase,"query">;
type AuditEvent="bootstrap"|"login_success"|"login_failure"|"logout";
async function audit(client:QueryClient,event:AuditEvent,userId:string|null,requestId:string) {
  await client.query("INSERT INTO search_console.admin_auth_audit(event,user_id,request_id) VALUES($1,$2,$3)",
    [event,userId,requestId]);
}

export function createConsoleAuthStore(pool:Pick<Pool,"connect">):ConsoleAuthStore {
  async function read<T>(work:(client:PoolClient)=>Promise<T>):Promise<T> {
    const client=await pool.connect();
    let success=false;
    try {const result=await work(client);success=true;return result;}
    finally {client.release(!success);}
  }
  async function transaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T> {
    const client=await pool.connect();
    let discard=false;
    try {
      await client.query("BEGIN");
      const result=await work(client);
      await client.query("COMMIT");
      return result;
    } catch(error) {
      discard=error instanceof Error && error.message==="Query read timeout";
      if(!discard){try {await client.query("ROLLBACK");}catch{discard=true;}}
      throw error;
    } finally {client.release(discard);}
  }

  return {
    async findAdmin(username) {
      return read(async client=>(await client.query<ConsoleAdmin & {passwordHash:string}>(
        'SELECT id,username,password_hash AS "passwordHash" FROM search_console.admin_users WHERE username=$1 AND enabled',
        [username])).rows[0]??null);
    },
    findSession:hash=>read(async client=>{
      const row=(await client.query<ConsoleAdmin & {expires_at:Date}>(`
        SELECT a.id,a.username,s.expires_at FROM search_console.admin_sessions s
        JOIN search_console.admin_users a ON a.id=s.user_id
        WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND a.enabled`,[hash])).rows[0];
      return row?{admin:{id:row.id,username:row.username},expiresAt:row.expires_at.toISOString()}:null;
    }),
    beginSession(userId,hash,previousHash,requestId) {
      return transaction(async client=>{
        const admin=(await client.query<ConsoleAdmin>(
          "SELECT id,username FROM search_console.admin_users WHERE id=$1 AND enabled",[userId])).rows[0];
        if(!admin)return null;
        if(previousHash)await client.query(`UPDATE search_console.admin_sessions SET revoked_at=now()
          WHERE token_hash=$1 AND revoked_at IS NULL`,[previousHash]);
        const row=(await client.query<{expires_at:Date}>(`INSERT INTO search_console.admin_sessions(token_hash,user_id)
          VALUES($1,$2) RETURNING expires_at`,[hash,userId])).rows[0]!;
        await audit(client,"login_success",userId,requestId);
        return {admin,expiresAt:row.expires_at.toISOString()};
      });
    },
    async endSession(hash,requestId) {
      await transaction(async client=>{
        const row=(await client.query<{user_id:string}>(`UPDATE search_console.admin_sessions SET revoked_at=now()
          WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now() RETURNING user_id`,[hash])).rows[0];
        if(row)await audit(client,"logout",row.user_id,requestId);
      });
    },
    recordFailure(requestId){return read(client=>audit(client,"login_failure",null,requestId));},
  };
}

/** Owner-only creation; attempts after the first account do not replace credentials. */
export async function bootstrapConsoleAdmin(client:ClientBase,username:string,passwordHash:string) {
  const identity=await checkConsoleIdentity(client,"migrator");
  if(identity.readOnly)throw new Error("Console bootstrap requires a read-write session");
  await client.query("BEGIN");
  try {
    await client.query("LOCK TABLE search_console.admin_users IN SHARE ROW EXCLUSIVE MODE");
    const row=(await client.query<ConsoleAdmin>(`INSERT INTO search_console.admin_users(id,username,password_hash)
      SELECT $1,$2,$3 WHERE NOT EXISTS(SELECT 1 FROM search_console.admin_users) RETURNING id,username`,
      [randomUUID(),username,passwordHash])).rows[0];
    if(!row)throw new Error("Console administrator already exists");
    await audit(client,"bootstrap",row.id,randomUUID());
    await client.query("COMMIT");
    return row;
  } catch(error){await client.query("ROLLBACK");throw error;}
}
