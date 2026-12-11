import {useCallback,useEffect,useState} from "react";
import {Link,useSearchParams} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";
import {articleId,catalogHref} from "../catalog/catalog-location.ts";
import {oneOf} from "../monitoring/console-monitoring-client.ts";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {readinessStates,readProductReadiness,type ReadinessState} from "./product-readiness-api.ts";
import {ReadinessDocumentReview,useReadinessDocumentReview} from "./transformation-review.tsx";

const labels:Record<ReadinessState,MessageKey>={
  document_missing:"productDocumentMissing",embedding_missing:"productEmbeddingMissing",
  stale:"productEmbeddingStale",ready:"productReady",
};

function readinessHref(state:ReadinessState,after?:string) {
  const query=new URLSearchParams({step:"readiness",state});
  if(after)query.set("product_after",after);
  return `/transformation?${query}`;
}

type Props={t:Translate;locale:Locale;recheck:()=>void;csrf:string;authBusy:boolean;previewEmbeddings:(ids:number[])=>void};
type ProductPage=Extract<Awaited<ReturnType<typeof readProductReadiness>>,{kind:"configured"}>;
const selectionLimit=10;

function ReadinessProducts({page,state,fresh,refresh,...props}:Props & {
  page:ProductPage;state:ReadinessState;fresh:boolean;refresh:()=>void;
}){
  const {t,locale,previewEmbeddings}=props;
  const document=useReadinessDocumentReview(props);
  const [checked,setChecked]=useState<number[]>([]);
  const ids=page.items.map(item=>Number(item.id)).filter(id=>checked.includes(id));
  const canAct=state==="document_missing"?page.actions.documents:state!=="ready" && page.actions.embeddings;
  const receipt=document.receipt;
  useEffect(()=>{if(receipt)refresh();},[receipt,refresh]);
  if(!page.items.length && !document.review)return <p role="status">{t("catalogNoItems")}</p>;
  return <>
    {!canAct && state!=="ready" && <p>{t(state==="document_missing"?"productDocumentsDisabled":"productEmbeddingDisabled")}</p>}
    <ul className="log-list">
      {page.items.map(item=>{
        const id=Number(item.id),name=locale==="en" && item.nameEn?item.nameEn:item.nameTh;
        return <li className="product-readiness-row" key={item.id}>
          {canAct && <input type="checkbox" aria-label={`${t("productSelect")} ${name} (${item.id})`}
            checked={ids.includes(id)} disabled={!fresh || document.busy || (!ids.includes(id) && ids.length>=selectionLimit)}
            onChange={event=>{
              setChecked(event.currentTarget.checked?[...ids,id]:ids.filter(previous=>previous!==id));
              document.invalidate();
            }}/>}
          <Link className="log-row catalog-row" to={catalogHref(new URLSearchParams(),{view:"products",product_q:item.id,item:item.id})}>
            <span><strong>{name}</strong><br/><code>{item.id}</code></span>
            <span>{t("traceCategoryId")}: {item.category}</span>
          </Link>
        </li>;
      })}
    </ul>
    {canAct && page.items.length>0 && <div className="log-actions">
      <span>{t("productSelected")}: {ids.length}/{selectionLimit}</span>
      <button className="button primary" type="button" disabled={!ids.length || !fresh || document.busy}
        onClick={()=>state==="document_missing"?document.previewSelected(ids):previewEmbeddings(ids)}>
        {t(state==="document_missing"?"productReviewDocuments":state==="stale"?"productReviewVectorUpdate":"productReviewVectors")}
      </button>
    </div>}
    <ReadinessDocumentReview tool={document} t={t} locale={locale}/>
  </>;
}

function ReadinessListing({state,after,...props}:Props & {state:ReadinessState;after:string|null}){
  const {t,locale,recheck}=props;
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
      <ReadinessProducts key={`${state}:${after??""}`} page={page} state={state} {...props}
        fresh={value.kind==="current"} refresh={refresh}/>
      <div className="log-actions log-page-nav">
        {after && <Link className="button" to={readinessHref(state)}>{t("catalogFirstPage")}</Link>}
        {page.nextAfter && <Link className="button" to={readinessHref(state,page.nextAfter)}>{t("catalogNextPage")}</Link>}
      </div>
    </>}
  </Panel>;
}

export function ProductReadiness(props:Props){
  const [params]=useSearchParams();
  const requested=params.get("state"),cursor=params.get("product_after");
  const validState=oneOf(requested,readinessStates);
  const state=validState?requested:"document_missing";
  const after=validState && cursor && articleId.test(cursor)?cursor:null;
  return <ReadinessListing state={state} after={after} {...props}/>;
}
