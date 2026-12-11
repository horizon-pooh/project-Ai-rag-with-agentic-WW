import {useEffect,useRef,useState,type FormEvent} from "react";
import {Link,useNavigate,useSearchParams} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {ConsoleAuthError} from "../auth/console-auth-api.ts";
import {budgets,canWriteReviewedProducts,createConsoleJobsApi,JobActionError,jobScopes,modelIdPattern,reviewedWrite,shaPattern,
  type ConsoleJob,type EmbeddingSubmission,type JobAction} from "./console-jobs-api.ts";
import {EmbeddingSettings,JobDetail,JobList,JobScopeLabel} from "./transformation-jobs.tsx";
import {transformationHref,transformationLocation,transformationSteps} from "./transformation-location.ts";
import {DocumentTransformPanel,PriceSyncPanel} from "./transformation-review.tsx";
import {ProductReadiness} from "./product-readiness.tsx";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

const api=createConsoleJobsApi();
const tabs={readiness:"productReadinessTab",jobs:"jobsTab",sync:"syncTab",transform:"transformTab",embeddings:"embeddingsTab"} as const;
const budgetFields=[
  {name:"max_documents",label:"jobMaxDocuments",initial:20},
  {name:"max_tokens",label:"jobMaxTokens",initial:10_000},
  {name:"max_seconds",label:"jobMaxSeconds",initial:60},
] as const;
// getRandomValues also works when the test Console uses HTTP on a VPN IP.
const newJobKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,"0")).join("");

function EmbeddingForm({t,busy,selected,submit}:{t:Translate;busy:boolean;selected:string|null;
  submit:(input:EmbeddingSubmission)=>void;
}){
  const [review,setReview]=useState<EmbeddingSubmission|null>(null);
  function prepare(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    setReview({kind:"embedding",scope:form.get("scope")==="categories"?"categories":"products",options:{
      mode:"dry_run",model_id:String(form.get("model_id")),configuration_hash:String(form.get("configuration_hash")),
      artifact_sha256:String(form.get("artifact_sha256")),max_documents:Number(form.get("max_documents")),
      max_tokens:Number(form.get("max_tokens")),max_seconds:Number(form.get("max_seconds")),
    }});
  }
  return <Panel title={t("embeddingsTab")}>
    <p>{t("jobEmbeddingIntro")}</p>
    {selected && <Link className="button" to={selected}>{t("jobOpenSelected")}</Link>}
    <form onSubmit={prepare}>
      <fieldset className="log-filters job-fields" disabled={busy} hidden={!!review}>
        <label>{t("jobScope")}<select name="scope">
          {jobScopes.map(scope=><option key={scope} value={scope}>{t(scope==="products"?"catalogProducts":"catalogCategories")}</option>)}
        </select></label>
        <label>{t("catalogModelId")}<input name="model_id" pattern={modelIdPattern.source} maxLength={6} placeholder="EM0001" required/></label>
        <label>{t("catalogConfigurationHash")}<input name="configuration_hash" pattern={shaPattern.source} maxLength={64} spellCheck={false} required/></label>
        <label>{t("catalogArtifactHash")}<input name="artifact_sha256" pattern={shaPattern.source} maxLength={64} spellCheck={false} required/></label>
        {budgetFields.map(({name,label,initial})=><label key={name}>{t(label)}
          <input name={name} type="number" min={1} max={budgets[name]} step={1} defaultValue={initial} required/>
        </label>)}
        <div className="log-actions"><button className="button primary" type="submit">{t("jobReviewDryRun")}</button></div>
      </fieldset>
    </form>
    {review && <section aria-label={t("jobReviewDryRun")}>
      <h3>{t("jobReviewDryRun")}</h3>
      <p>{t("jobScope")}: <JobScopeLabel scope={review.scope} t={t}/> · {t("jobDryRun")}</p>
      <EmbeddingSettings options={review.options} t={t}/>
      <div className="log-actions">
        <button autoFocus className="button" type="button" disabled={busy} onClick={()=>setReview(null)}>{t("jobEditInputs")}</button>
        <button className="button primary" type="button" disabled={busy} onClick={()=>submit(review)}>{t("jobConfirmDryRun")}</button>
      </div>
    </section>}
  </Panel>;
}

export function Transformation({locale,t,csrf,recheck,authBusy}:{locale:Locale;t:Translate;csrf:string;recheck:()=>void;authBusy:boolean}){
  const [params]=useSearchParams();
  const location=transformationLocation(params);
  const navigate=useNavigate();
  const [sending,setSending]=useState(false);
  const [error,setError]=useState<MessageKey|null>(null);
  const [refreshVersion,setRefreshVersion]=useState(0);
  const inFlight=useRef<AbortController|null>(null);
  const dryRun=useRef<{signature:string;key:string}|null>(null);
  useEffect(()=>()=>inFlight.current?.abort(),[]);

  async function mutate(operation:(signal:AbortSignal)=>Promise<void>,refresh?:()=>void){
    if(inFlight.current || authBusy)return;
    const controller=new AbortController();
    inFlight.current=controller;
    setSending(true);
    setError(null);
    try {await operation(controller.signal);}
    catch(error){
      if(controller.signal.aborted)return;
      if(error instanceof ConsoleAuthError && error.kind==="unauthorized"){recheck();return;}
      const labels={conflict:"jobConflict",forbidden:"authForbidden",rejected:"jobRejected"} as const;
      setError(error instanceof JobActionError?labels[error.reason]:"jobUnconfirmedAction");
    } finally {
      inFlight.current=null;
      if(!controller.signal.aborted){
        setSending(false);
        setRefreshVersion(previous=>previous+1);
        refresh?.();
      }
    }
  }

  function openJob(job:ConsoleJob){
    navigate(transformationHref(location,{step:"jobs",jobId:job.id,after:null,before:null}));
  }

  function submitDryRun(input:EmbeddingSubmission){
    void mutate(async signal=>{
      const signature=JSON.stringify(input);
      if(dryRun.current?.signature!==signature)dryRun.current={signature,key:newJobKey()};
      const job=await api.submit(input,dryRun.current.key,csrf,signal);
      dryRun.current=null;
      if(!signal.aborted)openJob(job);
    });
  }

  function startWrite(preview:ConsoleJob){
    if(canWriteReviewedProducts(preview)){
      void mutate(async signal=>{
        const job=await api.writeReviewedProducts(preview,csrf,signal);
        if(!signal.aborted)openJob(job);
      });
      return;
    }
    const input=reviewedWrite(preview);
    if(!input)return;
    void mutate(async signal=>{
      const job=await api.submit(input,`write-${preview.id}`,csrf,signal);
      if(!signal.aborted)openJob(job);
    });
  }

  function previewEmbeddings(ids:number[]){
    void mutate(async signal=>{
      const signature=JSON.stringify(ids);
      if(dryRun.current?.signature!==signature)dryRun.current={signature,key:newJobKey()};
      const job=await api.previewProducts(ids,dryRun.current.key,csrf,signal);
      dryRun.current=null;
      if(!signal.aborted)openJob(job);
    });
  }

  function control(job:ConsoleJob,action:JobAction,refresh:()=>void){
    void mutate(async signal=>{await api.control(job,action,csrf,signal);},refresh);
  }

  const busy=sending || authBusy;
  const common={location,t,locale,recheck};
  const reviewProps={t,locale,csrf,authBusy:busy,recheck};
  const showJobs=location.step==="jobs" || location.step==="embeddings";
  return <div className="system-logs">
    <nav className="log-actions catalog-tabs" aria-label={t("transformation")}>
      {transformationSteps.map(step=><Link key={step} className="button"
        aria-current={location.step===step?"page":undefined} to={transformationHref(location,{step})}>
        {t(tabs[step])}
      </Link>)}
    </nav>
    {(showJobs || location.step==="readiness") && error && <p role="alert" className="auth-error">{t(error)}</p>}
    {(showJobs || location.step==="readiness") && sending && <p role="status">{t("jobSending")}</p>}
    {location.step==="readiness" && <ProductReadiness t={t} locale={locale} recheck={recheck}
      csrf={csrf} authBusy={busy} previewEmbeddings={previewEmbeddings}/>}
    <div hidden={location.step!=="sync"}><PriceSyncPanel {...reviewProps}/></div>
    <div hidden={location.step!=="transform"}><DocumentTransformPanel {...reviewProps}/></div>
    {location.step==="embeddings"?<EmbeddingForm t={t} busy={busy} submit={submitDryRun}
      selected={location.jobId?transformationHref(location,{step:"jobs"}):null}/>:location.step==="jobs" &&
      <div className="log-panels">
        <JobList key={location.after??"latest"} {...common} refreshVersion={refreshVersion}/>
        {location.jobId?<JobDetail key={`${location.jobId}|${location.before??""}`} {...common} id={location.jobId} busy={busy}
          startWrite={startWrite} control={control}/>:
          <Panel title={t("jobDetails")}><p>{t("jobSelect")}</p></Panel>}
      </div>}
  </div>;
}
