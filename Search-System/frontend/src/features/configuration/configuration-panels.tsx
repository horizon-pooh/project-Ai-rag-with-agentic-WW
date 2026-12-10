import {useCallback,useState,type ReactNode} from "react";
import {Panel} from "../../shared/components.tsx";
import {createConsoleConfigurationApi,type ActivationReview,type ConfigurationKey,type ConfigurationSnapshot,
  type ConfigurationVersion} from "./console-configuration-api.ts";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import type {Locale,Translate} from "../../shared/i18n.ts";

const api=createConsoleConfigurationApi();
export const fieldLabels={
  catalog_pool_max:"configPool",query_cache_ttl_ms:"configTtl",query_cache_max_entries:"configEntries",
} as const;
export const modeLabels={controlled_restart:"configRestart",runtime_rebuild:"configRebuild"} as const;
const credentialLabels={
  search_token:"configSearchToken",catalog_password:"configCatalogPassword",embedding_api_key:"configEmbeddingKey",
  console_password:"configConsolePassword",
} as const;
const issueLabels={out_of_range:"configOutOfRange",no_changes:"configNoChanges",effective_drift:"configDrift"} as const;
type Text={t:Translate;locale:Locale};
export type ConfigurationTab=ReturnType<typeof import("./console-configuration-api.ts").configurationTab>;

function Facts({items}:{items:Array<[string,ReactNode]>}){
  return <dl className="configuration-facts">{items.map(([label,value])=><div key={label}>
    <dt>{label}</dt><dd>{value}</dd>
  </div>)}</dl>;
}

export function ConfigurationSummary({snapshot,t,locale}:Text & {snapshot:ConfigurationSnapshot}){
  const {active,draft,effective,activation}=snapshot;
  const pending=activation && !activation.completedAt;
  const time=(value:string|null)=>value?new Date(value).toLocaleString(locale):t("configWaiting");
  return <Panel title={t("configWorkspace")}>
    <Facts items={[
      [t("configActive"),active?<>{t("configVersion")} {active.number} · <code>{active.id}</code></>:t("configNoBaseline")],
      [t("configEffective"),effective.versionId?<code>{effective.versionId}</code>:t("configProcessValues")],
      [t("configDraft"),draft?<>{t("configRevision")} {draft.revision} · <code>{draft.id}</code></>:t("configNoDraft")],
      [t("configPending"),pending?<code>{activation.versionId}</code>:t("configNoPending")],
    ]}/>
    {!snapshot.matchesEffective && !pending && <p role="status">{t("configDrift")}</p>}
    {draft?.restoredFrom && <p>{t("configRestoredFrom")}: <code>{draft.restoredFrom}</code></p>}
    {activation && <section className="resource-state" aria-label={t("configActivation")}>
      <strong>{t(pending?"configWaitingAcks":"configActivated")} · {t(modeLabels[activation.mode])}</strong>
      <Facts items={[
        [t("logRequestId"),<code>{activation.requestId}</code>],
        [t("configApiAck"),time(activation.apiAck)],
        [t("configWorkerAck"),time(activation.workerAck)],
        [t("configCompleted"),time(activation.completedAt)],
      ]}/>
      {pending && activation.mode==="controlled_restart" && !activation.apiAck && <p>{t("configRestartHelp")}</p>}
    </section>}
  </Panel>;
}

export function ConfigurationFacts({tab,snapshot,t}:{tab:ConfigurationTab;snapshot:ConfigurationSnapshot;t:Translate}){
  const {effective}=snapshot;
  const state=(value:boolean|null)=>t(value===null?"configNotManaged":value?"configEnabled":"configDisabled");
  switch(tab){
    case "search":return <Panel title={t("configSearch")}>
      <p>{t("configReadOnly")}</p>
      <Facts items={[[t("configSearchService"),state(effective.searchEnabled)],
        [t("configHybrid"),state(effective.hybridEnabled)],[t("configSemantic"),state(effective.semanticEnabled)]]}/>
    </Panel>;
    case "database":return <Panel title={t("configConnections")}>
      <p>{t("configMasked")}</p>
      <Facts items={[[t("configManagedCatalog"),t(effective.managedCatalog?"configManaged":"configNotManaged")],
        ...effective.credentialStatus.map(({key,status}):[string,string]=>[
          t(credentialLabels[key]),t(status==="configured"?"configConfigured":"configNotConfigured"),
        ])]}/>
    </Panel>;
    case "cache":return <Panel title={t("configCache")}>
      <Facts items={[[t("configCacheState"),state(effective.cacheEnabled)],
        [t("catalogModelId"),effective.model?.id??t("configNotConfigured")],
        [t("configDimensions"),effective.model?.dimensions??"—"]]}/>
    </Panel>;
    case "worker":return <Panel title={t("configWorker")}>
      <p>{t("configWorkerPolicy")}</p>
      <p>{t("configWorkerPin")}</p>
    </Panel>;
    case "history":return <Panel title={t("configHistory")}>
      <p>{t("configHistoryPolicy")}</p>
    </Panel>;
    case "versions":return null;
  }
}

export function EditableSettings({group,snapshot,inputs,update,t}:{
  group:"database"|"cache";snapshot:ConfigurationSnapshot;inputs:Record<ConfigurationKey,string>|null;
  update:(key:ConfigurationKey,value:string)=>void;t:Translate;
}){
  const fields=snapshot.fields.filter(field=>field.group===group);
  return <Panel title={t("configSettings")}>
    <div className="configuration-table">
      <table>
        <thead><tr>{(["configSetting","configActive","configEffective","configDraft","configApplyMode"] as const)
          .map(label=><th key={label} scope="col">{t(label)}</th>)}</tr></thead>
        <tbody>{fields.map(field=>{
          const issue=snapshot.draft?.validation?.issues.find(item=>item.field===field.key);
          const hasConsumer=group==="database"?snapshot.effective.managedCatalog:snapshot.effective.cacheEnabled!==null;
          return <tr key={field.key}>
            <th scope="row"><label htmlFor={inputs?field.key:undefined}>{t(fieldLabels[field.key])}</label>
              <small id={`${field.key}-range`}>{field.min}–{field.max} · <code>{field.consumer}</code></small></th>
            <td>{snapshot.active?.settings[field.key]??"—"}</td>
            <td>{hasConsumer?snapshot.effective.values[field.key]:t("configNotManaged")}</td>
            <td>{inputs?<input id={field.key} type="number" min={-1_000_000} max={1_000_000} step={1} required
              aria-describedby={`${field.key}-range`} value={inputs[field.key]} onChange={event=>update(field.key,event.target.value)}/>:
              snapshot.draft?.settings[field.key]??"—"}
              {issue && !inputs && <small className="auth-error">{t(issueLabels[issue.code])}</small>}</td>
            <td>{t(modeLabels[field.mode])}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </Panel>;
}

export function ConfigurationDiff({changes,t}:{changes:ActivationReview["changes"];t:Translate}){
  return changes.length?<ul className="configuration-changes">{changes.map(change=><li key={change.key}>
    <strong>{t(fieldLabels[change.key])}</strong>: {change.before} → {change.after} · {t(modeLabels[change.mode])}
  </li>)}</ul>:<p>{t("configNoChanges")}</p>;
}

export function ConfigurationValidation({snapshot,t}:{snapshot:ConfigurationSnapshot;t:Translate}){
  const validation=snapshot.draft?.validation;
  if(!validation)return <p>{t("configNotValidated")}</p>;
  if(validation.ok)return <p>{t("configValidated")}: <code>{validation.versionId}</code></p>;
  return <ul>{validation.issues.map(({field,code})=><li key={`${field}/${code}`}>
    {field && <>{t(fieldLabels[field])}: </>}{t(issueLabels[code])}
  </li>)}</ul>;
}

export function ConfirmActivation({review,t,available,busy,cancel,confirm}:{
  review:ActivationReview;t:Translate;available:boolean;busy:boolean;cancel:()=>void;confirm:()=>void;
}){
  const [checked,setChecked]=useState(false);
  return <section className="resource-state configuration-confirm" aria-labelledby="config-review">
    <h3 id="config-review">{t("configReview")}</h3>
    <p>{t("configCandidate")}: <code>{review.versionId}</code></p>
    <ConfigurationDiff changes={review.changes} t={t}/>
    <p>{t(review.mode==="controlled_restart"?"configRestartHelp":"configRebuildHelp")}</p>
    {!available && !busy && <p role="status">{t("configReviewChanged")}</p>}
    <label><input type="checkbox" checked={checked} disabled={!available || busy}
      onChange={event=>setChecked(event.target.checked)}/>{t("configConfirmCheck")}</label>
    <div className="log-actions">
      <button className="button" type="button" onClick={cancel} disabled={busy}>{t("configCancel")}</button>
      <button className="button primary" type="button" onClick={confirm} disabled={!available || !checked || busy}>
        {t("configConfirmActivation")}
      </button>
    </div>
  </section>;
}

function VersionPage({before,t,locale,recheck,canRestore,restore,setBefore}:Text & {
  before:string|null;recheck:()=>void;canRestore:boolean;restore:(id:string)=>void;setBefore:(before:string|null)=>void;
}){
  const load=useCallback((signal:AbortSignal)=>api.versions(before,signal),[before]);
  const {value,refresh}=useSnapshot(load,undefined,recheck);
  const data="data" in value?value.data:null;
  return <>
    <div className="log-actions">
      <button className="button" type="button" onClick={refresh}>{t("catalogRefresh")}</button>
      {before!==null && <button className="button" type="button" onClick={()=>setBefore(null)}>{t("catalogFirstPage")}</button>}
      {data?.next && <button className="button" type="button" onClick={()=>setBefore(data.next)}>{t("catalogNextPage")}</button>}
    </div>
    {value.kind==="loading" && <p role="status">{t("loading")}</p>}
    {value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
    {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
    {data?.items.length===0 && <p>{t("configNoVersions")}</p>}
    {!!data?.items.length && <ul className="configuration-versions">{data.items.map(item=>
      <VersionItem key={item.id} item={item} t={t} locale={locale}
        canRestore={canRestore && value.kind==="current"} restore={()=>restore(item.id)}/>)}</ul>}
  </>;
}

function VersionItem({item,t,locale,canRestore,restore}:Text & {item:ConfigurationVersion;canRestore:boolean;restore:()=>void}){
  return <li>
    <strong>{t("configVersion")} {item.number} · {t(item.kind==="baseline"?"configBaseline":"configStoredVersion")}</strong>
    <p><code>{item.id}</code> · {new Date(item.createdAt).toLocaleString(locale)}</p>
    <details><summary>{t("configSettings")}</summary>
      <Facts items={Object.entries(fieldLabels).map(([key,label])=>[t(label),item.settings[key as ConfigurationKey]])}/>
      <p>{t("logRequestId")}: <code>{item.requestId}</code></p>
      {item.restoredFrom && <p>{t("configRestoredFrom")}: <code>{item.restoredFrom}</code></p>}
    </details>
    <button className="button" type="button" disabled={!canRestore}
      aria-label={`${t("configRestore")} · ${t("configVersion")} ${item.number}`} onClick={restore}>{t("configRestore")}</button>
  </li>;
}

export function ConfigurationVersions({historyEpoch,...props}:Text & {
  historyEpoch:number;recheck:()=>void;canRestore:boolean;restore:(id:string)=>void;
}){
  const [before,setBefore]=useState<string|null>(null);
  return <Panel title={props.t("configSavedVersions")}>
    <p>{props.t("configRestoreHelp")}</p>
    <VersionPage key={`${before??""}/${historyEpoch}`} {...props} before={before} setBefore={setBefore}/>
  </Panel>;
}
