import type {Pool} from "pg";
import type {DependencyState} from "../../../shared/src/runtime/dependency-readiness.js";

type Database=Pick<Pool,"connect">;

export async function recordWorkerHeartbeat(database:Database) {
  const client=await database.connect();
  try {
    await client.query(`INSERT INTO search_console.worker_heartbeat (singleton,seen_at) VALUES(true,clock_timestamp())
      ON CONFLICT (singleton) DO UPDATE SET seen_at=clock_timestamp()`);
  } finally {client.release();}
}

export async function readWorkerHeartbeat(database:Database):Promise<DependencyState> {
  const client=await database.connect();
  try {
    const {rows:[row]}=await client.query<{seen_at:Date;fresh:boolean}>(`
      SELECT seen_at,seen_at>clock_timestamp()-interval '20 seconds' AS fresh
      FROM search_console.worker_heartbeat WHERE singleton`);
    const checked_at=(row?.seen_at??new Date()).toISOString();
    return row?.fresh?{status:"ready",checked_at}:{status:"unavailable",reason:"heartbeat_missing",checked_at};
  } finally {client.release();}
}
