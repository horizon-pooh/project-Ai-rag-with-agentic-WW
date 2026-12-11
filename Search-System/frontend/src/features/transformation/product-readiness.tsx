import {useCallback} from "react";
import {Link,useSearchParams} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";
import {articleId,catalogHref} from "../catalog/catalog-location.ts";
import {oneOf} from "../monitoring/console-monitoring-client.ts";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {readinessStates,readProductReadiness,type ReadinessState} from "./product-readiness-api.ts";

const labels:Record<ReadinessState,MessageKey>={
  document_missing:"productDocumentMissing",embedding_missing:"productEmbeddingMissing",
  stale:"productEmbeddingStale",ready:"productReady",
};

function readinessHref(state:ReadinessState,after?:string) {
  const query=new URLSearchParams({step:"readiness",state});
  if(after)query.set("product_after",after);
  return `/transformation?${query}`;
}

function ReadinessListing({state,after,t,locale,recheck}:{
  state:ReadinessState;after:string|null;t:Translate;locale:Locale;recheck:()=>void;
}){
  const load=useCallback(async(signal:AbortSignal)=>({state,after,result:await readProductReadiness(signal,state,after)}),[state,after]);
  const {value,refresh}=useSnapshot(load,undefined,recheck);
  const snapshot="data" in value?value.data:undefined;
  const page=snapshot?.state===state && snapshot.after===after?snapshot.result:undefined;
  const data=snapshot?.result;
  return <Panel title={t("productReadinessTab")}>
    <p>{t("productReadinessIntro")}</p>
    <button className="button" type="button" onClick={refresh}>{t("catalogRefresh")}</button>
    {(value.kind==="loading" || (snapshot && !page)) && <p role="status">{t("loading")}</p>}
    {value.kind==="unknown" && <p role="status">{t("productReadinessUnavailable")}</p>}
    {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("productReadinessUnavailable")}</p>}
    {data && data.kind!=="configured" && <p role="status">{t(data.kind==="not_configured"?
      "productReadinessNoModel":"productReadinessModelUnavailable")}</p>}
    {data?.kind==="configured" &&
      <nav className="product-readiness-states" aria-label={t("productReadinessTab")}>
        {readinessStates.map(item=><Link key={item} className="button" to={readinessHref(item)}
          aria-current={item===state?"page":undefined} preventScrollReset>
          <span>{t(labels[item])}</span>
          <strong>{data.counts[item].toLocaleString(locale)}</strong>
        </Link>)}
      </nav>}
    {page?.kind==="configured" && <>
      <h3>{t(labels[state])}</h3>
      {page.items.length===0?<p role="status">{t("catalogNoItems")}</p>:
        <ul className="log-list">
          {page.items.map(item=><li key={item.id}><Link className="log-row catalog-row"
            to={catalogHref(new URLSearchParams(),{view:"products",product_q:item.id,item:item.id})}>
            <span><strong>{locale==="en" && item.nameEn?item.nameEn:item.nameTh}</strong><br/><code>{item.id}</code></span>
            <span>{t("traceCategoryId")}: {item.category}</span>
          </Link></li>)}
        </ul>}
      <div className="log-actions log-page-nav">
        {after && <Link className="button" to={readinessHref(state)}>{t("catalogFirstPage")}</Link>}
        {page.nextAfter && <Link className="button" to={readinessHref(state,page.nextAfter)}>{t("catalogNextPage")}</Link>}
      </div>
    </>}
  </Panel>;
}

export function ProductReadiness(props:{t:Translate;locale:Locale;recheck:()=>void}){
  const [params]=useSearchParams();
  const requested=params.get("state"),cursor=params.get("product_after");
  const validState=oneOf(requested,readinessStates);
  const state=validState?requested:"document_missing";
  const after=validState && cursor && articleId.test(cursor)?cursor:null;
  return <ReadinessListing state={state} after={after} {...props}/>;
}
