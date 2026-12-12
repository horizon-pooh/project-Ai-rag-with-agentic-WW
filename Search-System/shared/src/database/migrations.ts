import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runner } from "node-pg-migrate";
import type { ClientBase } from "pg";
import {checkConsoleIdentity} from "./console-postgres.js";

interface MigrationFile { name: string; sha256: string }
interface HistoryRow { name: string }
interface ChecksumRow extends HistoryRow { sha256: string }
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
// Fixed identifiers and lock keys, never interpolated from environment or CLI input.
const ledgers={catalog:{schema:"search_migrations",lock:10},console:{schema:"console_migrations",lock:32}} as const;
type MigrationTarget=keyof typeof ledgers;

export async function migrationFiles(directory: string): Promise<MigrationFile[]> {
  const names = (await readdir(directory)).filter(n => !n.startsWith("."));
  if (names.some(n => !/^\d+_[a-z0-9_-]+\.sql$/.test(n))) throw new Error("Unexpected file in migrations directory");
  const files = await Promise.all(names.map(async file => ({
    name: file.slice(0,-4), sha256: createHash("sha256").update(await readFile(join(directory,file))).digest("hex"),
  })));
  files.sort((a,b) => Number(a.name.split("_")[0])-Number(b.name.split("_")[0]));
  const prefixes = files.map(f => Number(f.name.split("_")[0]));
  if (new Set(prefixes).size !== prefixes.length) throw new Error("Duplicate migration index");
  return files;
}

async function inspect(client:ClientBase,directory:string,target:MigrationTarget) {
  const {schema}=ledgers[target];
  const files = await migrationFiles(directory);
  if(target==="console" && files[0]?.name!=="0001_console_schema")throw new Error("Console migration baseline missing");
  const exists = (await client.query<{ ledger: string | null; history: string | null }>(
    `SELECT to_regclass('${schema}.checksums')::text AS ledger,to_regclass('${schema}.pgmigrations')::text AS history`
  )).rows[0];
  const pinned = exists.ledger ? (await client.query<ChecksumRow>(`SELECT name,sha256 FROM ${schema}.checksums`)).rows : [];
  const history = exists.history ? (await client.query<HistoryRow>(`SELECT name FROM ${schema}.pgmigrations ORDER BY id`)).rows : [];
  const byName = new Map(files.map(f => [f.name,f.sha256]));
  const byPinned = new Map(pinned.map(f => [f.name,f.sha256]));
  for (const row of pinned) if (byName.get(row.name) !== row.sha256) throw new Error("Migration checksum mismatch or pinned file missing");
  for (const row of history) if (!byName.has(row.name) || !byPinned.has(row.name)) throw new Error("Migration history has no verified source checksum");
  const applied = history.map(r => r.name);
  if (applied.some((name,index) => files[index]?.name !== name)) throw new Error("Migration history is not an ordered prefix");
  return { files, applied, pending: files.filter(f => !applied.includes(f.name)).map(f => f.name) };
}

async function apply(client:ClientBase,directory:string,direction:"up"|"down",target:MigrationTarget) {
  const {schema,lock:lockKey}=ledgers[target];
  const lock = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(18000,${lockKey}) AS locked`);
  if (!lock.rows[0].locked) throw new Error("Another migration command is running");
  try {
    const plan = await inspect(client,directory,target);
    if ((direction === "up" && !plan.pending.length) || (direction === "down" && !plan.applied.length)) return [];
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema};
      REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC;
      CREATE TABLE IF NOT EXISTS ${schema}.checksums (
        name text PRIMARY KEY, sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
        pinned_at timestamptz NOT NULL DEFAULT now());`);
    // Persist before execution so a crash after a successful COMMIT cannot lose source identity.
    // Pinned files are immutable, even after a failed or rolled-back attempt.
    for (const file of plan.files) await client.query(
      `INSERT INTO ${schema}.checksums(name,sha256) VALUES($1,$2) ON CONFLICT(name) DO NOTHING`, [file.name,file.sha256]);
    const results = await runner({ dbClient: client, dir: directory, direction,
      migrationsSchema: schema, migrationsTable: "pgmigrations", schema: "public",
      singleTransaction: true, checkOrder: true, noLock: true, count: direction === "down" ? 1 : undefined,
      logger: quiet,
    });
    return results.map(r => r.name);
  } finally { await client.query(`SELECT pg_advisory_unlock(18000,${lockKey})`); }
}

/** Catalog callers keep their existing ledger, lock and owner verification. */
export const inspectMigrations=(client:ClientBase,directory:string)=>inspect(client,directory,"catalog");
export const applyMigrations=(client:ClientBase,directory:string,direction:"up"|"down")=>apply(client,directory,direction,"catalog");

export async function planConsoleMigrations(client:ClientBase,directory:string) {
  await client.query("BEGIN READ ONLY");
  try {
    await checkConsoleIdentity(client,"migrator");
    return await inspect(client,directory,"console");
  } finally { await client.query("ROLLBACK"); }
}

export async function migrateConsoleUp(client:ClientBase,directory:string) {
  const identity=await checkConsoleIdentity(client,"migrator");
  if(identity.readOnly)throw new Error("Console migrator requires a read-write session");
  return apply(client,directory,"up","console");
}
