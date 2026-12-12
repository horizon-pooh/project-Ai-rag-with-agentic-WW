import {useCallback,useEffect,useRef,useState} from "react";
import {Link} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {createConsoleLogsApi,logHref,requestHref,type LogOutcome,type LogRoute} from "./console-logs-api.ts";
import {useSnapshot} from "./console-monitoring-hooks.tsx";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

const api=createConsoleLogsApi();
export const routeLabel={search:"logRouteSearch",details:"logRouteDetails"} as const satisfies Record<LogRoute,MessageKey>;
export const outcomeLabel={
  ok:"logOutcomeOk",no_matches:"logOutcomeNoMatches",needs_clarification:"logOutcomeClarify",not_found:"logOutcomeNotFound",
  invalid_request:"logOutcomeInvalid",constraint_conflict:"logOutcomeConflict",search_unavailable:"logOutcomeUnavailable",
  client_disconnected:"logOutcomeDisconnected",other:"logOutcomeOther",
} as const satisfies Record<LogOutcome,MessageKey>;
const sections=["logSummary","logIncoming","logResponseError","logRelated"] as const;

function Capture({data,t}:{data:object|null;t:Translate}){
  if(!data)return <p className="panel-caption">{t("captureAbsent")}</p>;
  return <>
    <p className="panel-caption"><strong>{t("captureRedacted")}.</strong> {t("captureSafeOnly")}</p>
    <pre className="log-json">{JSON.stringify(data,null,2)}</pre>
  </>;
}

export function LogInspector({id,locale,t,recheck,closeHref}:{
  id:string;locale:Locale;t:Translate;recheck:()=>void;closeHref:string;
}){
  const [section,setSection]=useState<(typeof sections)[number]>("logSummary");
  const inspector=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    inspector.current?.focus({preventScroll:true});
    inspector.current?.scrollIntoView({block:"nearest"});
  },[]);
  const load=useCallback((signal:AbortSignal)=>api.detail(signal,id),[id]);
  const {value,refresh}=useSnapshot(load,undefined,recheck);
  const item="data" in value?value.data:undefined;
  return <div ref={inspector} tabIndex={-1} role="region" aria-label={t("logEventDetails")}><Panel title={t("logEventDetails")}>
    <div className="log-actions">
      <Link className="button" to={closeHref} preventScrollReset>{t("closeLog")}</Link>
      <button className="button" type="button" onClick={refresh}>{t("refreshLogDetail")}</button>
    </div>
    {value.kind==="loading" && <p role="status">{t("loading")}</p>}
    {value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
    {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
    {item===null && <p role="status">{t("logMissing")}</p>}
    {item && <>
      <p className="log-request-id"><span>{t("logRequestId")}: </span><code>{item.requestId}</code></p>
      <Link className="button" to={requestHref(new URLSearchParams(),item.requestId,null)}>{t("openRequestDetail")}</Link>
      <div className="log-actions log-sections" role="group" aria-label={t("logEventDetails")}>
        {sections.map(key=><button className="button" key={key} type="button"
          aria-pressed={section===key} onClick={()=>setSection(key)}>{t(key)}</button>)}
      </div>
      {section==="logSummary" && <dl className="log-meta">
        <div><dt>{t("logFinishedAt")}</dt><dd><time dateTime={item.finishedAt}>
          {new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"medium"}).format(new Date(item.finishedAt))}
        </time></dd></div>
        <div><dt>{t("logRoute")}</dt><dd>{t(routeLabel[item.route])}</dd></div>
        <div><dt>{t("logOutcome")}</dt><dd>{t(outcomeLabel[item.outcome])}</dd></div>
        <div><dt>{t("logHttpStatus")}</dt><dd>{item.httpStatus}</dd></div>
        <div><dt>{t("logDuration")}</dt><dd>{item.durationMs} {t("milliseconds")}</dd></div>
      </dl>}
      {section==="logIncoming" && <Capture data={item.incoming} t={t}/>}
      {section==="logResponseError" && <>
        <p>HTTP {item.httpStatus} · {t(outcomeLabel[item.outcome])}</p>
        {item.httpStatus>=400 && <p className="panel-caption">{t("logSafeError")}</p>}
        <Capture data={item.response} t={t}/>
      </>}
      {section==="logRelated" && <>
        <p>{t("logNoRelated")}</p>
        <Link className="button" to={logHref(new URLSearchParams({request_id:id}),id,null)} preventScrollReset>
          {t("filterThisRequest")}
        </Link>
      </>}
    </>}
  </Panel></div>;
}
