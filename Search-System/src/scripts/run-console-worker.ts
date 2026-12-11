import {config as loadEnv} from "dotenv";
import {readConsoleWorkerDatabaseConfig} from "../config/console-database.config.js";
import {readEmbeddingWorkerConfig} from "../config/embedding-worker.config.js";
import {createConsoleDatabase} from "../database/console-postgres.js";
import {createEmbeddingWorkerDatabase} from "../database/embedding-worker.js";
import {databaseErrorCode} from "../database/postgres.js";
import {readBackfillProfile} from "../embeddings/backfill.cli.js";
import {loadConsoleContainerEnvironment} from "../deployment/console-container-config.js";
import {createLlamaEmbeddingProvider} from "../embeddings/llama-embedding.provider.js";
import {createWorkerJobs,selectedEmbeddingKind} from "../repositories/console-jobs.repository.js";
import {EmbeddingBackfillRepository} from "../repositories/embedding-backfill.repository.js";
import {runConsoleWorker,verifyJob,type JobHandler} from "../runtime/console-job-worker.js";
import {createConsoleEmbeddingJob} from "../runtime/console-embedding-job.js";
import {acknowledgeWorkerConfiguration} from "../repositories/console-configuration.repository.js";

const stop=new AbortController();
const abort=()=>stop.abort();
process.once("SIGINT",abort);
process.once("SIGTERM",abort);
const reportCode=(code:string)=>console.error(JSON.stringify({status:"worker_error",code}));
try {
  const mounted=process.env.CONSOLE_WORKER_CONFIG_FILE;
  const values=mounted?await loadConsoleContainerEnvironment(mounted,"worker"):
    {...loadEnv({path:".env",processEnv:{},quiet:true}).parsed,...process.env};
  const db=createConsoleDatabase(readConsoleWorkerDatabaseConfig(values),reportCode,"worker");
  let catalog:ReturnType<typeof createEmbeddingWorkerDatabase>|undefined;
  try {
    const handlers=new Map<string,JobHandler>([["verification",verifyJob]]);
    if(values.CONSOLE_EMBEDDING_ENABLED==="true"){
      const config=readBackfillProfile(values);
      const database=createEmbeddingWorkerDatabase(readEmbeddingWorkerConfig(values),reportCode);
      catalog=database;
      const embedding=createConsoleEmbeddingJob({
        repo:new EmbeddingBackfillRepository(database.pool),checkDatabase:()=>database.check(),
        provider:createLlamaEmbeddingProvider({...config,bounds:{...config.bounds,maxAttempts:1}}),
        profile:config.profile,artifactSha256:config.sha,
      });
      handlers.set("embedding",embedding);
      handlers.set(selectedEmbeddingKind,embedding);
    }
    await runConsoleWorker(createWorkerJobs(db),handlers,stop.signal,error=>reportCode(databaseErrorCode(error)),{
      beforeClaim:()=>acknowledgeWorkerConfiguration(db),
    });
  } finally {await Promise.all([db.close(),catalog?.close()]);}
} catch(error) {
  reportCode(databaseErrorCode(error));
  process.exitCode=1;
} finally {
  process.removeListener("SIGINT",abort);
  process.removeListener("SIGTERM",abort);
}
