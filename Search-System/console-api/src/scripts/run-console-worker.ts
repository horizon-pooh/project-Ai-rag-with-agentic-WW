import {config as loadEnv} from "dotenv";
import {readConsoleWorkerDatabaseConfig} from "../config/console-database.config.js";
import {readEmbeddingWorkerConfig} from "../../../shared/src/config/embedding-worker.config.js";
import {createConsoleDatabase} from "../../../shared/src/database/console-postgres.js";
import {createEmbeddingWorkerDatabase} from "../../../shared/src/database/embedding-worker.js";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";
import {readBackfillProfile} from "../../../shared/src/embeddings/backfill.cli.js";
import {loadConsoleContainerEnvironment} from "../deployment/console-container-config.js";
import {createLlamaEmbeddingProvider} from "../../../shared/src/embeddings/llama-embedding.provider.js";
import {createWorkerJobs,documentBatchKind,embeddingBatchKind,selectedEmbeddingKind} from "../repositories/console-jobs.repository.js";
import {EmbeddingBackfillRepository} from "../../../shared/src/repositories/embedding-backfill.repository.js";
import {runConsoleWorker,verifyJob,type JobHandler} from "../runtime/console-job-worker.js";
import {createConsoleEmbeddingJob} from "../runtime/console-embedding-job.js";
import {acknowledgeWorkerConfiguration} from "../repositories/console-configuration.repository.js";
import {createProjectDocumentWorker} from "../config/demo-catalog-writer.config.js";
import {createDocumentTransformRepository} from "../repositories/console-document-transform.repository.js";
import {createConsoleDocumentBatchJob} from "../runtime/console-document-batch-job.js";
import {createConsoleEmbeddingBatchJob} from "../runtime/console-embedding-batch-job.js";
import {recordWorkerHeartbeat} from "../repositories/console-worker-heartbeat.repository.js";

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
  let documents:ReturnType<typeof createProjectDocumentWorker>|undefined;
  try {
    const handlers=new Map<string,JobHandler>([["verification",verifyJob]]);
    documents=createProjectDocumentWorker(values,reportCode);
    if(documents)handlers.set(documentBatchKind,createConsoleDocumentBatchJob(createDocumentTransformRepository(documents,"project")));
    if(values.CONSOLE_EMBEDDING_ENABLED==="true"){
      const config=readBackfillProfile(values);
      const database=createEmbeddingWorkerDatabase(readEmbeddingWorkerConfig(values),reportCode);
      catalog=database;
      const embeddingOptions={
        repo:new EmbeddingBackfillRepository(database.pool),checkDatabase:()=>database.check(),
        provider:createLlamaEmbeddingProvider({...config,bounds:{...config.bounds,maxAttempts:1}}),
        profile:config.profile,artifactSha256:config.sha,
      };
      const embedding=createConsoleEmbeddingJob(embeddingOptions);
      if(values.CONSOLE_DOCUMENT_TRANSFORM_V5_ENABLED!=="true")handlers.set("embedding",embedding);
      else handlers.set(embeddingBatchKind,createConsoleEmbeddingBatchJob(embeddingOptions));
      handlers.set(selectedEmbeddingKind,embedding);
    }
    let heartbeat:Promise<void>|undefined;
    function pulse(){
      heartbeat??=recordWorkerHeartbeat(db).catch(error=>reportCode(databaseErrorCode(error))).finally(()=>{heartbeat=undefined;});
    }
    pulse();
    const timer=setInterval(pulse,5_000);
    try {
      await runConsoleWorker(createWorkerJobs(db),handlers,stop.signal,error=>reportCode(databaseErrorCode(error)),{
        beforeClaim:()=>acknowledgeWorkerConfiguration(db),
      });
    } finally {
      clearInterval(timer);
      await heartbeat;
    }
  } finally {await Promise.all([db.close(),catalog?.close(),documents?.end()]);}
} catch(error) {
  reportCode(databaseErrorCode(error));
  process.exitCode=1;
} finally {
  process.removeListener("SIGINT",abort);
  process.removeListener("SIGTERM",abort);
}
