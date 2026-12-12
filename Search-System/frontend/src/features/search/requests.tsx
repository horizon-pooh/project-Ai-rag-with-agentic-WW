import {useCallback,useEffect,useRef} from "react";
import {Link,useNavigate,useSearchParams} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {createConsoleLogsApi,logHref} from "../monitoring/console-logs-api.ts";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {createConsoleTraceApi} from "./console-trace-api.ts";
import type {Locale,Translate} from "../../shared/i18n.ts";
import {outcomeLabel,routeLabel} from "../monitoring/log-inspector.tsx";
import {RequestPipeline,RequestRanking} from "./request-trace-view.tsx";
import {RequestHistory} from "../monitoring/system-logs.tsx";

const logs=createConsoleLogsApi(),loadTrace=createConsoleTraceApi();
type Props={locale:Locale;t:Translate;recheck:()=>void;openDraft:(id:string)=>boolean};
const tabs=[["summary","logSummary"],["pipeline","requestPipeline"],["ranking","requestRanking"]] as const;

function RequestDetail({id,closeHref,locale,t,recheck,openDraft}:Props & {id:string;closeHref:string}){
  const [params,setParams]=useSearchParams(),navigate=useNavigate();
  const view=params.get("view")??"summary";
  const tab=tabs.some(([key])=>key===view)?view:"summary";
  const load=useCallback((signal:AbortSignal)=>logs.detail(signal,id),[id]);
  const readTrace=useCallback((signal:AbortSignal)=>loadTrace(signal,id),[id]);
  const detail=useSnapshot(load,undefined,recheck),capture=useSnapshot(readTrace,undefined,recheck);
  const item="data" in detail.value?detail.value.data:undefined;
  const state="data" in capture.value?capture.value.data:undefined;
  const region=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    region.current?.focus({preventScroll:true});
    region.current?.scrollIntoView({block:"nearest"});
  },[]);
  return <div ref={region} tabIndex={-1} role="region" aria-label={t("requestDetails")}>
    <Panel title={t("requestDetails")}>
      <p className="log-request-id">{t("logRequestId")}: <code>{id}</code></p>
      <div className="log-actions">
        <Link className="button" to={closeHref} preventScrollReset>{t("closeLog")}</Link>
        <Link className="button" to={logHref(new URLSearchParams(),id,null)}>{t("openLogs")}</Link>
        {item?.route==="search" && <button type="button" className="button" onClick={()=>{
          if(openDraft(id))navigate("/playground");
        }}>{t("openPlaygroundDraft")}</button>}
        <button type="button" className="button" onClick={()=>{detail.refresh();capture.refresh();}}>{t("refreshLogDetail")}</button>
      </div>
      <div className="log-actions log-sections" role="group" aria-label={t("requestDetails")}>
        {tabs.map(([key,label])=><button key={key} type="button" className="button" aria-pressed={tab===key}
          onClick={()=>{
            const next=new URLSearchParams(params);
            if(key==="summary")next.delete("view");else next.set("view",key);
            setParams(next,{preventScrollReset:true});
          }}>{t(label)}</button>)}
      </div>
      {tab==="summary"?<>
        {detail.value.kind==="loading" && <p role="status">{t("loading")}</p>}
        {detail.value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
        {detail.value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
        {item===null && <p role="status">{t("logMissing")}</p>}
        {item && <dl className="log-meta">
          <div><dt>{t("logFinishedAt")}</dt><dd><time dateTime={item.finishedAt}>
            {new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"medium"}).format(new Date(item.finishedAt))}
          </time></dd></div>
          <div><dt>{t("logRoute")}</dt><dd>{t(routeLabel[item.route])}</dd></div>
          <div><dt>{t("logOutcome")}</dt><dd>{t(outcomeLabel[item.outcome])}</dd></div>
          <div><dt>{t("logHttpStatus")}</dt><dd>{item.httpStatus}</dd></div>
          <div><dt>{t("logDuration")}</dt><dd>{item.durationMs} {t("milliseconds")}</dd></div>
          <div><dt>{t("requestSource")}</dt><dd>{t(item.source==="playground"?"playground":item.source==="public"?"requestPublic":"unknown")}</dd></div>
        </dl>}
      </>:<>
        {capture.value.kind==="loading" && <p role="status">{t("loading")}</p>}
        {capture.value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
        {capture.value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
        {state?.capture==="missing" && <p role="status">{t("logMissing")}</p>}
        {state?.capture==="not_captured" && <p role="status">{t("captureNotCaptured")}</p>}
        {state?.capture==="not_applicable" && <p role="status">{t("captureNotApplicable")}</p>}
        {state?.capture==="captured" && "trace" in state && (tab==="pipeline"?
          <RequestPipeline trace={state.trace} locale={locale} t={t}/>:
          <RequestRanking trace={state.trace} locale={locale} t={t}/>)}
      </>}
    </Panel>
  </div>;
}

export function Requests(props:Props){
  return <RequestHistory {...props} mode="requests" detail={(id,closeHref)=>
    <RequestDetail key={id} id={id} closeHref={closeHref} {...props}/>}/>;
}
