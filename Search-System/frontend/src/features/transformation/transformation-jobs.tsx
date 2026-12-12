import {useCallback,useEffect,useRef,useState,type ReactNode} from "react";
import {Link} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {availableJobAction,canWriteReviewedProducts,createConsoleJobsApi,reviewedWrite,type ConsoleJob,type EmbeddingOptions,type JobAction,
  type JobScope} from "./console-jobs-api.ts";
import {transformationHref,transformationLocation} from "./transformation-location.ts";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

const api=createConsoleJobsApi();
type Location=ReturnType<typeof transformationLocation>;
type Common={location:Location;t:Translate;locale:Locale;recheck:()=>void};
const states:Record<ConsoleJob["state"],MessageKey>={
  queued:"jobQueued",running:"jobRunning",cancel_requested:"jobCancelRequested",cancelled:"jobCancelled",
  interrupted:"jobInterrupted",failed:"jobFailed",completed:"jobCompleted",
};
const actions:Record<JobAction,MessageKey>={cancel:"jobCancel",resume:"jobResume",retry:"jobRetry"};
const errors={lease_expired:"jobLeaseExpired",handler_failed:"jobHandlerFailed",worker_shutdown:"jobWorkerShutdown"} as const;
const events={...states,claimed:"jobClaimed",checkpoint:"jobCheckpoint",resumed:"jobResumed",retried:"jobRetried"} as const;
const progressLabels={
  scanned:"jobScanned",eligible:"jobEligible",total_tokens:"jobTokens",ready:"jobReady",failed:"jobFailed",
  invalid_source:"jobInvalidSource",invalid_input:"jobInvalidInput",over_context:"jobOverContext",
  claim_skipped:"jobClaimSkipped",lost_lease:"jobLostLease",unconfirmed:"jobUnconfirmed",
} as const;
const stops={source_exhausted:"jobSourceExhausted",token_budget:"jobTokenBudget",time_budget:"jobTimeBudget",
  document_limit:"jobDocumentLimit",model_mismatch:"embeddingModelUnavailable",invalid_configuration:"jobInvalidConfiguration",
  invalid_response:"jobInvalidResponse",cancelled:"jobCancelled"} as const;

function JobScopeLabel({scope,t}:{scope:JobScope;t:Translate}){
  return t(scope==="products"?"catalogProducts":"catalogCategories");
}
const modeLabel=(mode:EmbeddingOptions["mode"],t:Translate)=>t(mode==="dry_run"?"jobDryRun":"jobWrite");
const date=(value:string,locale:Locale)=>new Date(value).toLocaleString(locale);

function JobStatus({state,t}:{state:ConsoleJob["state"];t:Translate}){
  const tone=state==="completed"?"ready":state==="running"?"loading":"unavailable";
  return <span className={`badge badge-${tone}`}>{t(states[state])}</span>;
}

const skeletonLines={number:["number"],row:["medium"],history:["wide","medium","wide"],form:["wide","short","controls","controls"]} as const;
export function BatchSkeleton({shape,t}:{shape:keyof typeof skeletonLines;t:Translate}){
  return <span className={`batch-skeleton batch-skeleton-${shape}`} role="status" aria-label={t("loading")}>
    {skeletonLines[shape].map((line,index)=><span key={index} className={`batch-placeholder batch-placeholder-${line}`} aria-hidden="true"/>)}
  </span>;
}

export function BatchStatusRow({title,done,total,state,stop,busy,locale,t,children}:{
  title:string;done:number;total:number;state:ConsoleJob["state"];stop?:()=>void;busy:boolean;
  locale:Locale;t:Translate;children?:ReactNode;
}){
  return <div className="log-actions">
    <strong>{title}</strong>
    <span>{done.toLocaleString(locale)}/{total.toLocaleString(locale)} {t("batchProducts")}</span>
    <JobStatus state={state} t={t}/>
    {children}
    {stop && (state==="queued" || state==="running") &&
      <button className="button" type="button" disabled={busy} onClick={stop}>{t("batchStop")}</button>}
  </div>;
}

export function HistoryRowContent({title,scope,time,countLabel,count,status,t,locale}:{
  title:string;scope:JobScope;time:string;countLabel:string;count:number;status:ReactNode;t:Translate;locale:Locale;
}){
  return <>
    <span><strong>{title}</strong><br/><JobScopeLabel scope={scope} t={t}/> · <time dateTime={time}>{date(time,locale)}</time></span>
    <span>{countLabel}: {count.toLocaleString(locale)}</span>
    <span>{status}</span>
  </>;
}

function EmbeddingSettings({options,t}:{options:EmbeddingOptions;t:Translate}){
  return <dl className="log-meta catalog-fields">
    <div><dt>{t("catalogModelId")}</dt><dd><code>{options.model_id}</code></dd></div>
    <div><dt>{t("catalogConfigurationHash")}</dt><dd><code>{options.configuration_hash}</code></dd></div>
    <div><dt>{t("catalogArtifactHash")}</dt><dd><code>{options.artifact_sha256}</code></dd></div>
    <div><dt>{t("jobMaxDocuments")}</dt><dd>{options.max_documents}</dd></div>
    <div><dt>{t("jobMaxTokens")}</dt><dd>{options.max_tokens}</dd></div>
    <div><dt>{t("jobMaxSeconds")}</dt><dd>{options.max_seconds}</dd></div>
  </dl>;
}

function SnapshotNote({kind,t}:{kind:"loading"|"unknown"|"current"|"lastKnown";t:Translate}){
  if(kind==="current")return null;
  return <p role="status">{kind==="lastKnown"?`${t("lastKnown")}: `:""}{t(kind==="loading"?"loading":"requestFailed")}</p>;
}

export function EmbeddingHistory({location,t,locale,recheck,refreshVersion}:Common & {refreshVersion:number}){
  const load=useCallback((signal:AbortSignal)=>api.list(signal,location.after,"embedding_writes"),[location.after]);
  const {value,refresh}=useSnapshot(load,5_000,recheck);
  const version=useRef(refreshVersion);
  useEffect(()=>{
    if(version.current===refreshVersion)return;
    version.current=refreshVersion;
    refresh();
  },[refreshVersion,refresh]);
  const page="data" in value?value.data:null;
  return <Panel title={t("batchEmbeddingHistory")}>
    {value.kind==="loading"?<BatchSkeleton t={t} shape="history"/>:<SnapshotNote kind={value.kind} t={t}/>}
    {page?.items.length===0 && <p>{t("batchEmbeddingHistoryEmpty")}</p>}
    {!!page?.items.length && <ul className="log-list">{page.items.map(item=><li key={item.id}>
      <Link className="log-row catalog-row" preventScrollReset
        aria-current={item.id===location.jobId?"true":undefined}
        to={transformationHref(location,{jobId:item.id,before:null})}>
        <HistoryRowContent title={t("batchEmbeddings")} scope={item.scope} time={item.createdAt}
          countLabel={t("jobReady")} count={item.batch?.written??item.checkpoint?.progress.find(entry=>entry.key==="ready")?.n??0}
          status={<JobStatus state={item.state} t={t}/>} t={t} locale={locale}/>
      </Link>
    </li>)}</ul>}
    <div className="log-actions log-page-nav">
      {location.after && <Link className="button" to={transformationHref(location,{after:null})}>{t("catalogFirstPage")}</Link>}
      {page?.next && <Link className="button" to={transformationHref(location,{after:page.next})}>{t("jobOlder")}</Link>}
    </div>
  </Panel>;
}

export function JobDetail({location,id,t,locale,recheck,busy,control,startWrite}:Common & {
  id:string;busy:boolean;control:(job:ConsoleJob,action:JobAction,refresh:()=>void)=>void;
  startWrite:(job:ConsoleJob)=>void;
}){
  const load=useCallback((signal:AbortSignal)=>api.detail(signal,id,location.before),[id,location.before]);
  const {value,refresh}=useSnapshot(load,3_000,recheck);
  const [review,setReview]=useState<{action:"cancel"|"write";attempt:number}|null>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{heading.current?.focus({preventScroll:true});},[id]);
  const data="data" in value?value.data:undefined;
  const job=data?.job;
  const action=job && value.kind==="current" &&
    !(job.batch && job.state==="failed" && (job.batch.exhausted || job.batch.written+job.batch.skipped>=job.batch.total))?
      availableJobAction(job.state):null;
  const write=job && value.kind==="current" && (!!reviewedWrite(job) || canWriteReviewedProducts(job));
  const confirming=review?.attempt===job?.attempt?review?.action:null;
  const checkpoint=job?.checkpoint;
  const attemptErrors=data?.attempts.some(attempt=>attempt.error!==null);
  return <section className="panel" aria-labelledby="job-detail">
    <h2 id="job-detail" ref={heading} tabIndex={-1}>{t("jobDetails")}{job && ` #${job.number}`}</h2>
    <div className="log-actions">
      <Link className="button" to={transformationHref(location,{jobId:null,before:null})}>{t("catalogBack")}</Link>
      <button className="button" type="button" onClick={refresh}>{t("catalogRefresh")}</button>
    </div>
    {value.kind==="loading"?<BatchSkeleton t={t} shape="history"/>:<SnapshotNote kind={value.kind} t={t}/>}
    {data===null && <p>{t("jobMissing")}</p>}
    {job && data && <>
      <dl className="log-meta catalog-fields">
        <div><dt>{t("jobId")}</dt><dd><code>{job.id}</code></dd></div>
        <div><dt>{t("jobStatus")}</dt><dd><JobStatus state={job.state} t={t}/></dd></div>
        <div><dt>{t("jobScope")}</dt><dd><JobScopeLabel scope={job.scope} t={t}/></dd></div>
        {job.options && <div><dt>{t("jobMode")}</dt><dd>{modeLabel(job.options.mode,t)}</dd></div>}
        <div><dt>{t("jobAttempt")}</dt><dd>{job.attempt}</dd></div>
        <div><dt>{t("catalogUpdated")}</dt><dd>{date(job.updatedAt,locale)}</dd></div>
        {job.leaseUntil && <div><dt>{t("jobLeaseUntil")}</dt><dd>{date(job.leaseUntil,locale)}</dd></div>}
      </dl>
      {job.state==="cancel_requested" && <p role="status">{t("jobWaitingForAck")}</p>}
      {action==="cancel" && confirming==="cancel"?<section aria-label={t("jobCancel")}>
        <p>{t("jobConfirmCancel")}</p>
        <div className="log-actions">
          <button autoFocus className="button" type="button" onClick={()=>setReview(null)}>{t("jobBackToDetail")}</button>
          <button className="button primary" type="button" disabled={busy} onClick={()=>{
            setReview(null);
            control(job,"cancel",refresh);
          }}>{t("jobConfirmCancelButton")}</button>
        </div>
      </section>:action && <button className="button" type="button" disabled={busy}
        onClick={()=>action==="cancel"?setReview({action:"cancel",attempt:job.attempt}):control(job,action,refresh)}>
        {t(actions[action])}
      </button>}
      <h3>{t("jobProgress")}</h3>
      {job.batch?<BatchStatusRow title={t(job.batch.kind==="transform"?"batchDocuments":"batchEmbeddings")} state={job.state}
        done={job.batch.written} total={job.batch.total} busy={busy} locale={locale} t={t}>
        {job.batch.skipped>0 && <span>{t("batchNotWritten")}: {job.batch.skipped.toLocaleString(locale)}</span>}
      </BatchStatusRow>:job.products?<p>{t("productSelected")}: {job.products.map(id=><code key={id} className="readiness-article">{id}</code>)}</p>:
        job.options && <p>{t("jobTotalUnknown")}</p>}
      {!job.batch && !checkpoint?.progress.length && !checkpoint?.step && <p>{t("jobNoProgress")}</p>}
      {checkpoint && <dl className="log-meta catalog-fields">
        {checkpoint.step && <div><dt>{t("jobCheckpoint")}</dt><dd>{t(checkpoint.step==="started"?"jobVerificationStarted":"jobVerified")}</dd></div>}
        {checkpoint.progress.map(({key,n})=><div key={key}><dt>{t(progressLabels[key])}</dt><dd>{n}</dd></div>)}
        {checkpoint.after && <div><dt>{t("jobCheckpoint")}</dt><dd><code>{checkpoint.after}</code></dd></div>}
        {checkpoint.pending && <div><dt>{t("jobReserved")}</dt><dd><code>{checkpoint.pending}</code></dd></div>}
        {checkpoint.stopped && <div><dt>{t("jobStopReason")}</dt><dd>{t(stops[checkpoint.stopped])}</dd></div>}
      </dl>}
      {job.options && <>
        <details open={!job.products}>
          <summary>{t("jobSettings")}</summary>
          <EmbeddingSettings options={job.options} t={t}/>
        </details>
        {job.products && job.state==="completed" && job.options.mode==="dry_run" && !canWriteReviewedProducts(job) &&
          <p role="status">{t("productPreviewIncomplete")}</p>}
        {job.products && job.state==="completed" && job.options.mode==="write" &&
          (checkpoint?.progress.find(entry=>entry.key==="ready")?.n??0)<job.products.length &&
          <p role="status">{t("productWriteIncomplete")}</p>}
        {write && <div className="job-write">
          <p>{t(job.products?"productWriteImpact":"jobWriteImpact")}</p>
          {confirming==="write"?<div className="log-actions">
            <button autoFocus className="button" type="button" onClick={()=>setReview(null)}>{t("jobBackToDetail")}</button>
            <button className="button primary" type="button" disabled={busy} onClick={()=>{
              setReview(null);
              startWrite(job);
            }}>{t("jobStartWrite")}</button>
          </div>:<button className="button" type="button" disabled={busy} onClick={()=>setReview({action:"write",attempt:job.attempt})}>
            {t("jobReviewWrite")}
          </button>}
        </div>}
      </>}
      <h3>{t("jobAttempts")}</h3>
      {data.attempts.length===0?<p>{t("jobNoAttempts")}</p>:<ol className="job-history">
        {data.attempts.map(attempt=><li key={attempt.number}>
          <strong>#{attempt.number} · {t(states[attempt.state])}</strong>
          <br/>{date(attempt.startedAt,locale)}{attempt.endedAt && ` → ${date(attempt.endedAt,locale)}`}
          {attempt.error && <p>{t(errors[attempt.error])}</p>}
        </li>)}
      </ol>}
      {(attemptErrors || !!checkpoint?.progress.some(({key,n})=>key==="failed" && n>0)) && <p>{t("jobErrorSummary")}</p>}
      <h3>{t("jobEvents")}</h3>
      {data.events.length===0?<p>{t("jobNoEvents")}</p>:<ol className="job-history">
        {data.events.map(event=><li key={event.id}><strong>{t(events[event.kind])}</strong> · {t("jobAttempt")} {event.attempt}
          <br/>{date(event.createdAt,locale)}{event.requestId && <><br/>{t("logRequestId")}: <code>{event.requestId}</code></>}</li>)}
      </ol>}
      <div className="log-actions log-page-nav">
        {location.before && <Link className="button" to={transformationHref(location,{before:null})}>{t("jobNewestEvents")}</Link>}
        {data.next && <Link className="button" to={transformationHref(location,{before:data.next})}>{t("jobOlderEvents")}</Link>}
      </div>
    </>}
  </section>;
}
