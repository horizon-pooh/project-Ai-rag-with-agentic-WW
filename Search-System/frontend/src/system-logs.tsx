import {useCallback,useState,type FormEvent} from "react";
import {Link,useNavigate,useSearchParams} from "react-router-dom";
import {Panel} from "./components.tsx";
import {createConsoleLogsApi,logHref,logLocation,logOutcomes,logRoutes,requestIdPattern} from "./console-logs-api.ts";
import {LiveFeed,useSnapshot} from "./console-monitoring-hooks.tsx";
import {createConsoleOverviewApi} from "./console-overview-api.ts";
import {LogInspector,outcomeLabel,routeLabel} from "./log-inspector.tsx";
import type {Locale,Translate} from "./i18n.ts";

const logs=createConsoleLogsApi(),status=createConsoleOverviewApi().status;
type ViewProps={t:Translate;locale:Locale;recheck:()=>void};

function LogFilters({filters,t,selected}:{filters:string;t:Translate;selected:string|null}){
  const applied=new URLSearchParams(filters),navigate=useNavigate();
  function apply(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const draft=new URLSearchParams();
    for(const [key,value] of new FormData(event.currentTarget)) {
      if(typeof value==="string" && value.trim())draft.set(key,value.trim());
    }
    navigate(logHref(logLocation(draft).filters,selected,null));
  }
  return <form className="log-filters" onSubmit={apply}>
    <label>{t("logRequestId")}
      <input name="request_id" defaultValue={applied.get("request_id")??""} maxLength={36}
        pattern={requestIdPattern} spellCheck={false} autoComplete="off"/>
    </label>
    <label>{t("logRoute")}
      <select name="route" defaultValue={applied.get("route")??""}>
        <option value="">{t("logAny")}</option>
        {logRoutes.map(route=><option key={route} value={route}>{t(routeLabel[route])}</option>)}
      </select>
    </label>
    <label>{t("logOutcome")}
      <select name="outcome" defaultValue={applied.get("outcome")??""}>
        <option value="">{t("logAny")}</option>
        {logOutcomes.map(outcome=><option key={outcome} value={outcome}>{t(outcomeLabel[outcome])}</option>)}
      </select>
    </label>
    <label>{t("logHttpStatus")}
      <input name="http_status" defaultValue={applied.get("http_status")??""}
        inputMode="numeric" maxLength={3} pattern="[1-5][0-9]{2}"/>
    </label>
    <div className="log-actions">
      <button type="submit" className="button primary">{t("applyLogFilters")}</button>
      <button type="button" className="button" onClick={event=>{
        event.currentTarget.form?.reset();
        navigate(logHref(new URLSearchParams(),selected,null));
      }}>{t("clearFilter")}</button>
    </div>
  </form>;
}

function LogList({filters,cursor,selected,paused,setPaused,locale,t,recheck}:ViewProps & {
  filters:string;cursor:string|null;selected:string|null;paused:boolean;setPaused:(value:boolean)=>void;
}){
  const load=useCallback((signal:AbortSignal)=>logs.list(signal,filters,cursor),[filters,cursor]);
  const {value,refresh}=useSnapshot(load,undefined,recheck);
  const {value:health}=useSnapshot(status,cursor || paused?undefined:15_000,recheck);
  const availability="data" in health?health.data.stream:undefined;
  const page="data" in value?value.data:undefined;
  const applied=new URLSearchParams(filters);
  const format=new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"medium"});
  return <>
    <div className="log-actions log-toolbar">
      <div className="overview-feed" role="status">
        {t("liveFeed")}
        {cursor || paused || !availability || availability==="disabled"?
          <span className="badge badge-neutral">{t(cursor?"olderLogPage":paused?"logPaused":availability==="disabled"?"disabled":"unknown")}</span>:
          <LiveFeed refresh={refresh} t={t}/>}
      </div>
      <button type="button" className="button" disabled={Boolean(cursor)} onClick={()=>setPaused(!paused)}>
        {t(paused?"resumeLive":"pauseLive")}
      </button>
      <button type="button" className="button" onClick={refresh}>{t("refreshLogs")}</button>
    </div>
    {value.kind==="loading" && <p role="status">{t("loading")}</p>}
    {value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
    {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
    {page?.items.length===0 && <p role="status">{t("logEmpty")}</p>}
    {page && page.items.length>0 && <ul className="log-list">
      {page.items.map(item=><li key={item.requestId}>
        <Link to={logHref(applied,item.requestId,cursor)} className="log-row"
          aria-current={selected===item.requestId?"true":undefined} preventScrollReset>
          <span><strong>{t(outcomeLabel[item.outcome])}</strong><br/><code>{item.requestId}</code></span>
          <span>{t(routeLabel[item.route])} · HTTP {item.httpStatus}<br/>
            <time dateTime={item.finishedAt}>{format.format(new Date(item.finishedAt))}</time>
          </span>
          <span>{item.durationMs} {t("milliseconds")}</span>
        </Link>
      </li>)}
    </ul>}
    <div className="log-actions log-page-nav">
      {cursor && <Link className="button" to={logHref(applied,selected,null)}>{t("newestLogPage")}</Link>}
      {page?.nextCursor && <Link className="button" to={logHref(applied,selected,page.nextCursor)}>{t("olderLogPage")}</Link>}
    </div>
  </>;
}

export function SystemLogs(props:ViewProps){
  const [params]=useSearchParams(),[paused,setPaused]=useState(false);
  const {filters,selected,cursor}=logLocation(params),signature=filters.toString();
  const {t}=props;
  return <div className="system-logs">
    <Panel title={t("logFilter")}>
      <LogFilters key={signature} filters={signature} selected={selected} t={t}/>
    </Panel>
    <div className="log-panels">
      <Panel title={t("logEvents")}>
        <LogList key={`${signature}|${cursor??""}`} filters={signature} cursor={cursor} selected={selected}
          paused={paused} setPaused={setPaused} {...props}/>
      </Panel>
      {selected?<LogInspector key={selected} id={selected} closeHref={logHref(filters,null,cursor)} {...props}/>:
        <Panel title={t("logEventDetails")}><p>{t("selectLogEvent")}</p></Panel>}
    </div>
  </div>;
}
