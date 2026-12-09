import {readConsoleWorkerDatabaseConfig} from "../config/console-database.config.js";
import {createConsoleDatabase} from "../database/console-postgres.js";
import {databaseErrorCode} from "../database/postgres.js";
import {createWorkerJobs} from "../repositories/console-jobs.repository.js";
import {runConsoleWorker,verifyJob} from "../runtime/console-job-worker.js";

const stop=new AbortController();
const abort=()=>stop.abort();
process.once("SIGINT",abort);
process.once("SIGTERM",abort);
const reportCode=(code:string)=>console.error(JSON.stringify({status:"worker_error",code}));
try {
  const db=createConsoleDatabase(readConsoleWorkerDatabaseConfig(process.env),reportCode,"worker");
  try {
    await runConsoleWorker(createWorkerJobs(db),new Map([["verification",verifyJob]]),stop.signal,error=>reportCode(databaseErrorCode(error)));
  } finally {await db.close();}
} catch(error) {
  reportCode(databaseErrorCode(error));
  process.exitCode=1;
} finally {
  process.removeListener("SIGINT",abort);
  process.removeListener("SIGTERM",abort);
}
