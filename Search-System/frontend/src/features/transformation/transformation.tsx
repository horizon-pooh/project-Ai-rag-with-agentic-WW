import {useCallback,useEffect,useRef,useState} from "react";
import {Link,useNavigate,useSearchParams} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";
import {ConsoleAuthError} from "../auth/console-auth-api.ts";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {availableJobAction,canWriteReviewedProducts,createConsoleJobsApi,JobActionError,reviewedWrite,
  type BatchKind,type ConsoleJob,type JobAction} from "./console-jobs-api.ts";
import {createConsoleTransformationApi} from "./console-transformation-api.ts";
import {ProductBatch} from "./product-batch.tsx";
import {readProjectEmbeddingCandidates,readProductReadiness,readinessStates} from "./product-readiness-api.ts";
import {BatchSkeleton,BatchStatusRow,EmbeddingHistory,HistoryRowContent,JobDetail} from "./transformation-jobs.tsx";
import {transformationHref,transformationLocation} from "./transformation-location.ts";
import {PriceSyncPanel} from "./transformation-review.tsx";

const jobsApi=createConsoleJobsApi();
const documentsApi=createConsoleTransformationApi();
const tabs={readiness:"batchOverview",transform:"batchDocuments",embeddings:"batchEmbeddings"} as const;
const labels={document_missing:"productDocumentMissing",embedding_missing:"productEmbeddingMissing",
  stale:"productEmbeddingStale",ready:"productReady"} as const;
const isActive=(job:ConsoleJob)=>job.state==="queued" || job.state==="running" || job.state==="cancel_requested";

export function Transformation({locale,t,csrf,recheck,authBusy}:{locale:Locale;t:Translate;csrf:string;recheck:()=>void;authBusy:boolean}){
  const [params]=useSearchParams();
  const location=transformationLocation(params);
  const navigate=useNavigate();
  const [sending,setSending]=useState(false);
  const [error,setError]=useState<MessageKey|null>(null);
  const [refreshVersion,setRefreshVersion]=useState(0);
  const mutation=useRef(false);
  const submissions=useRef<Partial<Record<BatchKind,{total:number;size:number;key:string}>>>({});
  const overview=location.step==="readiness" || location.step==="jobs";
  const batch=location.step==="transform" || location.step==="embeddings"?location.step:null;
  const showBatches=overview || batch!==null;

  const readJobs=useCallback((signal:AbortSignal)=>showBatches?jobsApi.batchActivity(signal):Promise.resolve(null),[showBatches]);
  const {value:jobValue,refresh:refreshJobs}=useSnapshot(readJobs,showBatches?2_000:undefined,recheck);
  const rounds="data" in jobValue?jobValue.data:null;
  const documentJob=rounds?.transform;
  const embeddingJob=rounds?.embeddings;
  const showDocumentData=overview || batch==="transform";
  const showEmbeddingData=batch==="embeddings";
  const readDocuments=useCallback((signal:AbortSignal)=>showDocumentData?
    documentsApi.documentCandidates(signal,null,1):Promise.resolve(null),[showDocumentData]);
  const readHistory=useCallback((signal:AbortSignal)=>showDocumentData?documentsApi.documentHistory(signal):Promise.resolve(null),[showDocumentData]);
  const readEmbeddings=useCallback((signal:AbortSignal)=>showEmbeddingData?readProjectEmbeddingCandidates(signal):Promise.resolve(null),[showEmbeddingData]);
  const readReadiness=useCallback((signal:AbortSignal)=>overview || showEmbeddingData?
    readProductReadiness(signal,"document_missing",null,{limit:1}):Promise.resolve(null),[overview,showEmbeddingData]);
  const {value:documentValue,refresh:refreshDocuments}=useSnapshot(readDocuments,undefined,recheck);
  const {value:historyValue,refresh:refreshHistory}=useSnapshot(readHistory,undefined,recheck);
  const {value:embeddingValue,refresh:refreshEmbeddings}=useSnapshot(readEmbeddings,undefined,recheck);
  const {value:readinessValue,refresh:refreshReadiness}=useSnapshot(readReadiness,undefined,recheck);
  const documents="data" in documentValue?documentValue.data:null;
  const history="data" in historyValue?historyValue.data:null;
  const embeddings="data" in embeddingValue?embeddingValue.data:null;
  const readiness="data" in readinessValue?readinessValue.data:null;
  const documentsLoading=documentValue.kind==="loading" || documentValue.kind==="current" && !documents;
  const historyLoading=historyValue.kind==="loading" || historyValue.kind==="current" && !history;
  const readinessLoading=readinessValue.kind==="loading" || readinessValue.kind==="current" && !readiness;

  const docRevision=documentJob?.updatedAt;
  const embedRevision=embeddingJob?.updatedAt;
  useEffect(()=>{
    if(docRevision && showDocumentData){refreshDocuments();refreshHistory();}
  },[docRevision,showDocumentData,refreshDocuments,refreshHistory]);
  useEffect(()=>{
    if(embedRevision && overview)refreshReadiness();
    if((docRevision || embedRevision) && showEmbeddingData)refreshEmbeddings();
  },[docRevision,embedRevision,overview,showEmbeddingData,refreshEmbeddings,refreshReadiness]);

  async function mutate(action:(signal:AbortSignal)=>Promise<unknown>,refresh?:()=>void){
    if(mutation.current || authBusy)return;
    mutation.current=true;
    setSending(true);
    setError(null);
    try {await action(AbortSignal.timeout(12_000));}
    catch(error){
      if(error instanceof ConsoleAuthError && error.kind==="unauthorized"){recheck();return;}
      const messages={conflict:"jobConflict",forbidden:"authForbidden",rejected:"jobRejected"} as const;
      setError(error instanceof JobActionError?messages[error.reason]:"jobUnconfirmedAction");
    } finally {
      mutation.current=false;
      setSending(false);
      refreshJobs();
      refresh?.();
      setRefreshVersion(version=>version+1);
    }
  }

  function startBatch(kind:BatchKind,total:number,size:number){
    void mutate(async signal=>{
      let request=submissions.current[kind];
      if(!request || request.total!==total || request.size!==size){
        const key=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,"0")).join("");
        request={total,size,key};
        submissions.current[kind]=request;
      }
      await jobsApi.submitBatch(kind,total,size,request.key,csrf,signal);
      delete submissions.current[kind];
    });
  }

  function startReviewedWrite(preview:ConsoleJob){
    const input=reviewedWrite(preview);
    if(!input && !canWriteReviewedProducts(preview))return;
    void mutate(async signal=>{
      const job=input?await jobsApi.submit(input,`write-${preview.id}`,csrf,signal):await jobsApi.writeReviewedProducts(preview,csrf,signal);
      navigate(transformationHref(location,{step:"jobs",jobId:job.id,after:null,before:null}));
    });
  }

  function control(job:ConsoleJob,action:JobAction,refresh?:()=>void){
    void mutate(signal=>jobsApi.control(job,action,csrf,signal),refresh);
  }

  const busy=sending || authBusy;
  const common={location,t,locale,recheck};
  const visibleJobs=(overview?[documentJob,embeddingJob]:batch?[rounds?.[batch]]:[]).filter(job=>job?.batch);
  const loadingForm=batch==="transform"?documentsLoading:
    embeddingValue.kind==="loading" || embeddingValue.kind==="current" && !embeddings || readinessLoading;
  const batchError=batch==="transform"?(documentValue.kind==="unknown" || documentValue.kind==="lastKnown"?
    "batchDocumentCandidatesUnavailable":documents && !documents.background?"batchDocumentWorkerDisabled":null):
    embeddingValue.kind==="unknown" || embeddingValue.kind==="lastKnown"?"batchEmbeddingCandidatesUnavailable":
      embeddings && (!embeddings.project || readiness?.kind==="configured" && !readiness.actions.embeddings)?"productWriteDisabled":null;
  const count=batch==="transform"?documents?.template==="project"?documents.total:null:embeddings?.project?embeddings.total:null;
  const canSubmit=jobValue.kind==="current" && !!rounds && (batch==="transform"?
    documentValue.kind==="current" && !!documents?.background:
    embeddingValue.kind==="current" && embeddings?.project===true && readinessValue.kind==="current" &&
      readiness?.kind==="configured" && readiness.actions.embeddings);
  const counts=readiness?.kind==="configured"?readiness.counts:null;
  const readinessError=readinessValue.kind==="unknown" || readinessValue.kind==="lastKnown"?"productReadinessUnavailable":
    readiness?.kind==="not_configured"?"productReadinessNoModel":readiness?.kind==="model_unavailable"?"productReadinessModelUnavailable":null;

  return <div className="system-logs">
    <nav className="log-actions catalog-tabs" aria-label={t("transformation")}>
      {(["readiness","transform","embeddings"] as const).map(step=><Link key={step} className="button"
        aria-current={(step==="readiness"?overview:location.step===step)?"page":undefined}
        to={transformationHref(location,{step,jobId:null,after:null,before:null})}>{t(tabs[step])}</Link>)}
    </nav>
    {error && <p role="alert" className="auth-error">{t(error)}</p>}
    {location.step==="sync" && <PriceSyncPanel t={t} locale={locale} csrf={csrf} authBusy={busy} recheck={recheck}/>}
    {(overview || showEmbeddingData) && readinessError && <p role="status">{t(readinessError)}</p>}
    {overview && <Panel title={t("productReadinessTab")}>
      <div className="log-actions"><button className="button" type="button" onClick={()=>{
        refreshReadiness();refreshDocuments();refreshHistory();refreshJobs();setRefreshVersion(version=>version+1);
      }}>{t("catalogRefresh")}</button></div>
      <dl className="product-readiness-states">
        {readinessStates.map(state=><div className="button" key={state}>
          <dt>{t(labels[state])}</dt>
          <dd>{readinessLoading?<BatchSkeleton t={t} shape="number"/>:
            <strong>{counts?.[state].toLocaleString(locale)??"—"}</strong>}</dd>
        </div>)}
        {(documentsLoading || documents?.template==="project") && <div className="button">
          <dt>{t("batchProjectDocumentsRemaining")}</dt>
          <dd>{documents?<strong>{documents.total.toLocaleString(locale)}</strong>:<BatchSkeleton t={t} shape="number"/>}</dd>
        </div>}
      </dl>
    </Panel>}
    {batch && (loadingForm?<Panel title={t(tabs[batch])}><BatchSkeleton t={t} shape="form"/></Panel>:<>
      {batchError && <p role="alert">{t(batchError)}</p>}
      <ProductBatch key={batch} kind={batch} total={count} enabled={canSubmit}
        busy={busy || Boolean(rounds?.[batch] && isActive(rounds[batch]))} start={(total,size)=>startBatch(batch,total,size)} t={t} locale={locale}/>
    </>)}
    {showBatches && <Panel title={t("batchActivity")}>
      {(jobValue.kind==="unknown" || jobValue.kind==="lastKnown") && <p role="alert">{t("requestFailed")}</p>}
      {(jobValue.kind==="loading" || jobValue.kind==="current" && !rounds) && <BatchSkeleton t={t} shape="row"/>}
      {rounds && !visibleJobs.length && <p>{t("batchNoActivity")}</p>}
      {visibleJobs.map(job=>{
        if(!job?.batch)return null;
        const progress=job.batch;
        const written=progress.kind==="transform"?Math.max(progress.written,history?.find(row=>row.id===job.id)?.changed??0):progress.written;
        const action=availableJobAction(job.state);
        const scanned=written+progress.skipped;
        return <BatchStatusRow key={job.id} title={t(tabs[progress.kind])} state={job.state} done={written} total={progress.total}
          busy={busy || jobValue.kind!=="current"} locale={locale} t={t} stop={action==="cancel"?()=>control(job,action):undefined}>
          {progress.skipped>0 && <span>{t("batchNotWritten")}: {progress.skipped.toLocaleString(locale)}</span>}
          {progress.exhausted && scanned<progress.total && <span>{t("jobSourceExhausted")}</span>}
          {action && action!=="cancel" && !progress.exhausted && scanned<progress.total &&
            <button className="button" type="button" disabled={busy || jobValue.kind!=="current"} onClick={()=>control(job,action)}>
              {t(action==="resume"?"jobResume":"jobRetry")}
            </button>}
        </BatchStatusRow>;
      })}
    </Panel>}
    {overview && <>
      {(documentsLoading || documents?.template==="project") && <Panel title={t("batchDocumentHistory")}>
        {(historyValue.kind==="unknown" || historyValue.kind==="lastKnown") && <p role="alert">{t("batchDocumentHistoryUnavailable")}</p>}
        {historyLoading && <BatchSkeleton t={t} shape="history"/>}
        {history?.length===0 && <p>{t("batchDocumentHistoryEmpty")}</p>}
        {!!history?.length && <ul className="log-list">{history.map(item=><li key={item.id} className="log-row catalog-row">
          <HistoryRowContent title={t("batchDocuments")} scope="products" time={item.updatedAt}
            countLabel={t("batchDocumentsWritten")} count={item.changed}
            status={<span className="badge badge-ready">{t("batchDocumentWriteRecorded")}</span>} t={t} locale={locale}/>
        </li>)}</ul>}
      </Panel>}
      <EmbeddingHistory key={location.after??"latest"} {...common} refreshVersion={refreshVersion}/>
      {location.jobId && <JobDetail key={`${location.jobId}|${location.before??""}`} {...common} id={location.jobId}
        busy={busy} startWrite={startReviewedWrite} control={control}/>}
    </>}
  </div>;
}
