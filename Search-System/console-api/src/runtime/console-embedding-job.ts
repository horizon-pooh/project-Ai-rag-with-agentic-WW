import {embeddingConfigurationHash} from "../../../shared/src/config/embedding.config.js";
import {runEmbeddingBackfill,type BackfillProgress,type BackfillProvider} from "../../../shared/src/embeddings/backfill.runner.js";
import type {EmbeddingProfile} from "../../../shared/src/embeddings/embedding.types.js";
import {reviewedProductLimit,type SourceDocument} from "../../../shared/src/embeddings/backfill.types.js";
import type {EmbeddingBackfillRepository} from "../../../shared/src/repositories/embedding-backfill.repository.js";
import {selectedEmbeddingKind} from "../repositories/console-jobs.repository.js";
import type {JobHandler} from "./console-job-worker.js";

type Reservation=Pick<SourceDocument,"id"|"hash"|"template">;
type Progress=BackfillProgress & {unconfirmed:number};
type EmbeddingCheckpoint={
  deadline_ms:number;
  after:string|null;
  progress:Progress;
  pending:Reservation|null;
  stopped:string|null;
};

function addProgress(base:Progress,delta:BackfillProgress):Progress {
  return {
    scanned:base.scanned+delta.scanned,total_tokens:base.total_tokens+delta.total_tokens,
    eligible:base.eligible+delta.eligible,ready:base.ready+delta.ready,failed:base.failed+delta.failed,
    lost_lease:base.lost_lease+delta.lost_lease,claim_skipped:base.claim_skipped+delta.claim_skipped,
    invalid_source:base.invalid_source+delta.invalid_source,invalid_input:base.invalid_input+delta.invalid_input,
    over_context:base.over_context+delta.over_context,unconfirmed:base.unconfirmed,
  };
}

export function createConsoleEmbeddingJob(input:{
  repo:EmbeddingBackfillRepository;provider:BackfillProvider;profile:EmbeddingProfile;artifactSha256:string;
  checkDatabase:()=>Promise<unknown>;
}):JobHandler {
  const {repo,provider,profile,artifactSha256}=input;
  const configurationHash=embeddingConfigurationHash(profile);
  return async({job,signal,save})=>{
    const options=job.options;
    if(!options || options.configuration_hash!==configurationHash || options.artifact_sha256!==artifactSha256)
      throw new Error("Embedding job profile does not match worker");
    const kind=job.scope==="products"?"product":"category";
    const products=options.products;
    if((job.kind===selectedEmbeddingKind)!==(products!==undefined))throw new Error("Reviewed selection does not match job kind");
    if(job.kind===selectedEmbeddingKind && (kind!=="product" || !Array.isArray(products) || !products.length ||
      products.length>reviewedProductLimit || products.length!==options.max_documents ||
      products.some(item=>!Number.isInteger(item.article_id) || item.article_id<100000 || item.article_id>199999 ||
        !/^[a-f0-9]{64}$/.test(item.fingerprint)) || new Set(products.map(item=>item.article_id)).size!==products.length))
      throw new Error("Invalid reviewed product selection");
    const modelId=options.model_id;
    // Checkpoints are only authored by this handler, with no document text or vectors.
    let checkpoint=(job.checkpoint as EmbeddingCheckpoint|null)??{
      deadline_ms:Date.now()+options.max_seconds*1000,after:null,pending:null,stopped:null,
      progress:{scanned:0,total_tokens:0,eligible:0,ready:0,failed:0,lost_lease:0,claim_skipped:0,
        invalid_source:0,invalid_input:0,over_context:0,unconfirmed:0},
    };
    async function persist(next:EmbeddingCheckpoint) {
      await save(next);
      checkpoint=next;
    }
    async function reconcileReservation() {
      if(!checkpoint.pending)return;
      signal.throwIfAborted();
      // A catalog transaction may have committed even though the Console checkpoint did not.
      const ready=await repo.reservationIsReady(kind,checkpoint.pending,modelId);
      const progress={...checkpoint.progress};
      if(ready)progress.ready++;
      else progress.unconfirmed++;
      await persist({...checkpoint,progress,pending:null});
    }
    if(!job.checkpoint)await persist(checkpoint);
    await input.checkDatabase();
    await repo.assertModel(modelId,profile,artifactSha256);
    await reconcileReservation();
    signal.throwIfAborted();

    const base=checkpoint.progress;
    const limit=options.max_documents-base.scanned;
    const maxTokens=options.max_tokens-base.total_tokens;
    const budgetStop=Date.now()>=checkpoint.deadline_ms?"time_budget":limit<=0?"document_limit":maxTokens<=0?"token_budget":null;
    if(budgetStop){await persist({...checkpoint,stopped:budgetStop});return;}

    const report=await runEmbeddingBackfill({
      repo,provider,profile,configurationHash,artifactSha256,signal,deadlineMs:checkpoint.deadline_ms,
       write:options.mode==="write",products,options:{kind,modelId,limit,maxTokens,maxSeconds:options.max_seconds,
        after:checkpoint.after,maxAttempts:3,leaseSeconds:120},
      durable:{
        async reserve({id,hash,template},progress){
          await persist({...checkpoint,after:id,progress:addProgress(base,progress),pending:{id,hash,template},stopped:null});
        },
        async completed({id},progress){
          await persist({...checkpoint,after:id,progress:addProgress(base,progress),pending:null,stopped:null});
        },
      },
    });
    await reconcileReservation();
    await persist({...checkpoint,stopped:report.stopped});
    if(["model_mismatch","invalid_configuration","invalid_response"].includes(report.stopped))
      throw new Error("Embedding runtime rejected the job");
  };
}
