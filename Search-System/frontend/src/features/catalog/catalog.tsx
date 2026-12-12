import {useCallback,useState,type FormEvent} from "react";
import {Link,useNavigate,useSearchParams} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {createConsoleCatalogApi} from "./console-catalog-api.ts";
import {CatalogInspector} from "./catalog-details.tsx";
import {brandId,catalogHref,catalogLocation,categoryId,priceInput,type CatalogView} from "./catalog-location.ts";
import type {Locale,Translate} from "../../shared/i18n.ts";

const api=createConsoleCatalogApi();
const productFilterKeys=["product_q","category_id","brand_id","include_descendants","min_price","max_price"] as const;
const categoryFilterKeys=["category_q","parent_id"] as const;

function Filters({view,params,filter,t}:{view:CatalogView;params:URLSearchParams;filter:URLSearchParams;t:Translate}){
  const navigate=useNavigate();
  const [error,setError]=useState<"catalogInvalidPrices"|"catalogScopeRequired"|null>(null);
  const isProduct=view==="products",keys=isProduct?productFilterKeys:categoryFilterKeys;
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const values=new FormData(event.currentTarget);
    const fields=Object.fromEntries(keys.map(key=>[key,String(values.get(key)??"").trim()]));
    const {min_price,max_price,include_descendants,category_id}=fields;
    if(min_price && max_price && Number(min_price)>Number(max_price)){setError("catalogInvalidPrices");return;}
    if(include_descendants && !category_id){setError("catalogScopeRequired");return;}
    setError(null);
    navigate(catalogHref(params,{...fields,after:null,item:null,detail:null}));
  }
  return <form className="log-filters catalog-filters" onSubmit={submit}>
    <label>{t("catalogNameFilter")}<input name={isProduct?"product_q":"category_q"} maxLength={100} defaultValue={filter.get("q")??""}/></label>
    {isProduct?<>
      <label>{t("traceCategoryId")}<input name="category_id" pattern={categoryId.source} maxLength={6} defaultValue={filter.get("category_id")??""}/></label>
      <label>{t("catalogBrandId")}<input name="brand_id" pattern={brandId.source} maxLength={6} defaultValue={filter.get("brand_id")??""}/></label>
      <label>{t("catalogMinPrice")}<input name="min_price" inputMode="decimal" pattern={priceInput.source} maxLength={15} defaultValue={filter.get("min_price")??""}/></label>
      <label>{t("catalogMaxPrice")}<input name="max_price" inputMode="decimal" pattern={priceInput.source} maxLength={15} defaultValue={filter.get("max_price")??""}/></label>
      <label className="catalog-check"><input name="include_descendants" type="checkbox" value="true"
        defaultChecked={filter.get("include_descendants")==="true"}/>{t("catalogIncludeDescendants")}</label>
    </>:<label>{t("catalogParentFilter")}<input name="parent_id" pattern="(?:root|[A-Z]{2}[0-9]{4})"
      maxLength={6} defaultValue={filter.get("parent_id")??""}/></label>}
    {error && <p role="alert" className="auth-error">{t(error)}</p>}
    <div className="log-actions">
      <button className="button primary" type="submit">{t("applyLogFilters")}</button>
      <button className="button" type="button" onClick={event=>{
        event.currentTarget.form?.reset();
        setError(null);
        navigate(catalogHref(params,{...Object.fromEntries(keys.map(key=>[key,null])),after:null,item:null,detail:null}));
      }}>{t("clearFilter")}</button>
    </div>
  </form>;
}

function CatalogListing({view,query,id,params,locale,t,recheck}:{
  view:CatalogView;query:string;id:string|null;params:URLSearchParams;locale:Locale;t:Translate;recheck:()=>void;
}){
  const load=useCallback((signal:AbortSignal)=>api.list(signal,view,query),[view,query]);
  const {value,refresh}=useSnapshot(load,undefined,recheck);
  const page="data" in value?value.data:undefined;
  return <Panel title={t(view==="products"?"catalogProducts":"catalogCategories")}>
    <button className="button" type="button" onClick={refresh}>{t("catalogRefresh")}</button>
    {value.kind==="loading" && <p role="status">{t("loading")}</p>}
    {value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
    {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
    {page?.items.length===0 && <p role="status">{t("catalogNoItems")}</p>}
    {page && page.items.length>0 && <ul className="log-list">
      {page.items.map(item=><li key={item.id}>
        <Link className="log-row catalog-row" to={catalogHref(params,{item:item.id,detail:null})}
          aria-current={item.id===id?"true":undefined} preventScrollReset>
          <span><strong>{locale==="en" && item.nameEn?item.nameEn:item.nameTh}</strong><br/><code>{item.id}</code></span>
          {"price" in item?<span>{item.model} · {item.brand}<br/>{item.price} THB{item.mock && <> · {t("catalogMock")}</>}</span>:
            <span>{t("catalogDepth")} {item.level}{item.parent && <> · {item.parent}</>}</span>}
        </Link>
      </li>)}
    </ul>}
    <div className="log-actions log-page-nav">
      {new URLSearchParams(query).has("after") && <Link className="button" to={catalogHref(params,{after:null,item:null,detail:null})}>{t("catalogFirstPage")}</Link>}
      {page?.nextAfter && <Link className="button" to={catalogHref(params,{after:page.nextAfter,item:null,detail:null})}>{t("catalogNextPage")}</Link>}
    </div>
  </Panel>;
}

export function Catalog({locale,t,recheck}:{locale:Locale;t:Translate;recheck:()=>void}){
  const [params]=useSearchParams();
  const {view,query,id,detail}=catalogLocation(params);
  const signature=query.toString(),filter=new URLSearchParams(query);
  filter.delete("after");
  return <div className="system-logs">
    <nav className="log-actions catalog-tabs" aria-label={t("catalog")}>
      {(["products","categories"] as const).map(tab=><Link key={tab} className="button" aria-current={view===tab?"page":undefined}
        to={catalogHref(params,{view:tab,after:null,item:null,detail:null})}>
        {t(tab==="products"?"catalogProducts":"catalogCategories")}
      </Link>)}
    </nav>
    <Panel title={t("catalogFilters")}>
      <Filters key={`${view}|${filter}`} view={view} params={params} filter={filter} t={t}/>
    </Panel>
    <div className="log-panels">
      <CatalogListing key={`${view}|${signature}`} view={view} query={signature} id={id} params={params} locale={locale} t={t} recheck={recheck}/>
      {id?<CatalogInspector key={`${view}|${id}`} view={view} id={id} detail={detail} params={params} locale={locale} t={t} recheck={recheck}/>:
        <Panel title={t("catalogDetails")}><p>{t("catalogChooseItem")}</p></Panel>}
    </div>
  </div>;
}
