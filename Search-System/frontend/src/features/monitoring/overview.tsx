import {useCallback} from "react";
import {ArrowRight,RefreshCw} from "lucide-react";
import {Link} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {PageIcon} from "../../app/console-shell.tsx";
import {createConsoleOverviewApi,type OverviewDependency,type OverviewMetrics} from "./console-overview-api.ts";
import {createConsoleLogsApi,logHref} from "./console-logs-api.ts";
import {LiveFeed,useSnapshot} from "./console-monitoring-hooks.tsx";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";
import {pages} from "../../app/navigation.ts";

const api=createConsoleOverviewApi();
const logs=createConsoleLogsApi();
const reasons={
  identity_invalid:"identityInvalid",schema_unavailable:"schemaUnavailable",check_failed:"dependencyCheckFailed",
  heartbeat_missing:"workerHeartbeatMissing",
} as const satisfies Record<NonNullable<OverviewDependency["reason"]>,MessageKey>;

function HealthBadge({state,t}:{state:"ready"|"degraded"|"checking"|"disabled"|"unavailable"|"unknown";t:Translate}){
  const tone=state==="ready"?"ready":state==="checking"?"loading":state==="unknown" || state==="disabled"?"neutral":"unavailable";
  return <span className={`badge badge-${tone}`}>{t(state==="ready"?"serviceReady":state)}</span>;
}

function ActivityChart({metrics,t,locale}:{metrics:OverviewMetrics;t:Translate;locale:Locale}){
  const max=Math.max(1,...metrics.activity.map(bucket=>bucket.requests));
  const time=new Intl.DateTimeFormat(locale,{hour:"numeric",minute:"2-digit"});
  const number=new Intl.NumberFormat(locale);
  return <>
    <p className="panel-note muted">{t("chartInterval")}</p>
    <ol className="activity-chart" aria-label={t("chartInterval")}>
      {metrics.activity.map(bucket=>{
        const details=`${time.format(new Date(bucket.start))} · ${number.format(bucket.requests)} ${t("recordedRequests")}`;
        return <li key={bucket.start} title={details}>
          <span className="activity-bar" style={{height:`${bucket.requests/max*100}%`}} aria-hidden="true"/>
          <span className="sr-only">{details}</span>
        </li>;
      })}
    </ol>
    <div className="chart-axis" aria-hidden="true">
      <span>{time.format(new Date(metrics.from))}</span><span>{time.format(new Date(metrics.to))}</span>
    </div>
  </>;
}

export function Overview({t,locale,recheck}:{t:Translate;locale:Locale;recheck:()=>void}){
  const status=useSnapshot(api.status,5_000,recheck),metrics=useSnapshot(api.metrics,5_000,recheck);
  const recent=useSnapshot(logs.latest,5_000,recheck);
  const refreshActivity=useCallback(()=>{
    metrics.refresh();recent.refresh();
  },[metrics.refresh,recent.refresh]);
  const health="data" in status.value?status.value.data:undefined;
  const data="data" in metrics.value?metrics.value.data:undefined;
  const latest="data" in recent.value?recent.value.data:undefined;
  const format=new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"medium"});
  const number=new Intl.NumberFormat(locale);
  const time=(date:string)=><time dateTime={date}>{format.format(new Date(date))}</time>;
  const p95=data?.p95;
  const latency=p95?(p95.toMs===null?`≥ ${number.format(p95.fromMs)}`:
    `${number.format(p95.fromMs)}–<${number.format(p95.toMs)}`)+` ${t("milliseconds")}`:t(data?"noSamples":"unknown");
  const dependencyRows=[
    {name:"database",state:health?.dependencies.catalog},
    {name:"consoleDatabase",state:health?.dependencies.console},
    {name:"embedding",state:health?.dependencies.embedding},
    {name:"publicSearchStatus",state:health?.dependencies.search},
    {name:"worker",state:health?.dependencies.worker},
  ] as const;
  return <div className="overview">
    <div className="overview-toolbar">
      <div className="overview-feed" role="status">
        {t("liveFeed")}
        {health && health.stream!=="disabled"?<LiveFeed refresh={refreshActivity} t={t}/>:
          <span className="badge badge-neutral">{t(health?"disabled":"unknown")}</span>}
      </div>
      <button type="button" className="button" onClick={()=>{status.refresh();refreshActivity();}}>
        <RefreshCw size={16} aria-hidden="true"/>{t("refreshOverview")}
      </button>
    </div>
    <Panel title={t("availability")}>
      <div className="overview-context">
        <span role="status">
          {health?<HealthBadge state={health.readiness} t={t}/>:t(status.value.kind==="loading"?"loading":"unknown")}
        </span>
        {"receivedAt" in status.value && <span>{t(status.value.kind==="lastKnown"?"lastKnown":"readinessSnapshot")}: {time(status.value.receivedAt)}</span>}
        {status.value.kind==="unknown" && <span>{t("requestFailed")}</span>}
      </div>
      <ul className="dependency-list overview-dependencies">
        {dependencyRows.map(({name,state})=><li key={name}>
          <div>
            <strong>{t(name)}</strong>
            {state?.checkedAt && <small>{t("checkedAt")}: {time(state.checkedAt)}</small>}
            {state?.reason && <small>{t(reasons[state.reason])}</small>}
            {name==="worker" && !state && <small>{t("workerNotReported")}</small>}
          </div>
          <HealthBadge state={state?.status??"unknown"} t={t}/>
        </li>)}
      </ul>
    </Panel>
    <Panel title={t("searchMetrics")}>
      <div className="overview-context">
        {metrics.value.kind==="lastKnown" && <span>{t("lastKnown")}</span>}
        {data?<span>{t("metricsWindow")}: {time(data.from)} – {time(data.to)}</span>:
          <span>{t(metrics.value.kind==="loading"?"loading":"unknown")}</span>}
        {metrics.value.kind==="unknown" && <span>{t("requestFailed")}</span>}
      </div>
      <dl className="overview-metrics">
        <div><dt>{t("recordedRequests")}</dt><dd>{data?number.format(data.requests):t("unknown")}</dd></div>
        <div><dt>{t("p95Latency")}</dt><dd>{latency}</dd></div>
        <div><dt>{t("serverErrors")}</dt><dd>{data?number.format(data.serverErrors):t("unknown")}</dd></div>
      </dl>
      <p className="panel-caption">{t("metricsScope")}</p>
    </Panel>
    <div className="page-grid">
      <Panel title={t("requestActivity")}>
        {data?<ActivityChart metrics={data} t={t} locale={locale}/>:
          <p className="panel-note muted">{t(metrics.value.kind==="loading"?"loading":"unknown")}</p>}
        {latest && <div className="recent-log">
          <p className="panel-caption">{t(recent.value.kind==="lastKnown"?"lastKnown":"latestLogEvent")}</p>
          <Link className="shortcut" to={logHref(new URLSearchParams(),latest.requestId,null)}>
            <span>{t("openLogEvent")} <code>{latest.requestId}</code></span>
            <ArrowRight size={16} aria-hidden="true"/>
          </Link>
        </div>}
        <Link className="button overview-logs" to="/logs">{t("openLogs")}<ArrowRight size={16} aria-hidden="true"/></Link>
      </Panel>
      <Panel title={t("shortcuts")}>
        <div className="shortcuts">{pages.filter(page=>["playground","requests","catalog","configuration"].includes(page.id))
          .map(page=><Link className="shortcut" key={page.id} to={page.path}><PageIcon page={page}/>{t(page.title)}
            <ArrowRight size={16} aria-hidden="true"/></Link>)}</div>
      </Panel>
    </div>
  </div>;
}
