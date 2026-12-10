import {useCallback,useEffect,useRef} from "react";
import {Link} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {createConsoleCatalogApi,type CatalogCategory,type CatalogDocument,type CatalogEmbedding,type CatalogProduct} from "./console-catalog-api.ts";
import {catalogHref,productsInCategory,type CatalogDetail,type CatalogView} from "./catalog-location.ts";
import {aliasScope,aliasesHref} from "../aliases/aliases-location.ts";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

const api=createConsoleCatalogApi();
const details=[["summary","logSummary"],["document","catalogDocument"],["embedding","catalogEmbedding"]] as const;
const statusText={
  not_configured:"embeddingNotConfigured",model_unavailable:"embeddingModelUnavailable",document_missing:"embeddingDocumentMissing",
  missing:"embeddingMissing",fresh:"embeddingFresh",stale:"embeddingStale",pending:"embeddingPending",failed:"embeddingFailed",
} as const satisfies Record<CatalogEmbedding["status"],MessageKey>;
type TextProps={locale:Locale;t:Translate};

function catalogValue(value:string|number|boolean|null,locale:Locale,t:Translate) {
  if(value===null)return t("unknown");
  if(typeof value==="boolean")return t(value?"yes":"no");
  return typeof value==="number"?new Intl.NumberFormat(locale).format(value):value;
}

function Fields({values,locale,t}:{values:[MessageKey,string|number|boolean|null][]}&TextProps){
  return <dl className="log-meta catalog-fields">{values.map(([label,value])=><div key={label}>
    <dt>{t(label)}</dt><dd>{catalogValue(value,locale,t)}</dd>
  </div>)}</dl>;
}

function ProductSummary({item,locale,t}:{item:CatalogProduct}&TextProps){
  return <>
    <h3>{locale==="en"?(item.nameEn || item.nameTh):item.nameTh}</h3>
    {item.mock && <p className="panel-caption"><strong>{t("catalogMock")}.</strong> {item.mockNotice}</p>}
    <p>{item.description}</p>
    <Fields locale={locale} t={t} values={[
      ["traceArticle",item.id],["catalogModel",item.model],["catalogBrand",item.brand],["traceCategoryId",item.category],
      ["catalogSeries",item.series],["catalogPrice",`${catalogValue(item.price,locale,t)} THB`],
      ["catalogRegularPrice",item.regularPrice===null?null:`${catalogValue(item.regularPrice,locale,t)} THB`],
      ["catalogUnit",item.unit],["catalogPack",item.pack],["catalogStock",item.stock],
    ]}/>
    <h3>{t("traceSpecs")}</h3>
    {item.specs.length===0?<p>{t("catalogNoItems")}</p>:<ul className="catalog-evidence">
      {item.specs.map(spec=>{
        const scope=aliasScope(item.category,spec.id);
        return <li key={spec.id}><strong>{spec.name}</strong> · <code>{spec.id}</code><br/>
          {catalogValue(spec.decimal??spec.value,locale,t)} {spec.unit??""}
          {spec.required && <span className="muted"> · {t("catalogRequired")}</span>}
          {scope && <> · <Link to={aliasesHref(scope)}>{t("aliasManage")}</Link></>}
        </li>;
      })}
    </ul>}
    <h3>{t("catalogFeatures")}</h3>
    {item.features.length===0 && <p>{t("catalogNoItems")}</p>}
    {item.features.map(feature=><details key={feature.id}>
      <summary>{feature.name} · {feature.id}</summary>
      <Fields locale={locale} t={t} values={[
        ["catalogFeatureDetail",feature.detail],["catalogBenefit",feature.benefit],["catalogLimitation",feature.limitation],
      ]}/>
    </details>)}
    <h3>{t("catalogContent")}</h3>
    {item.sections.length===0 && <p>{t("catalogNoItems")}</p>}
    {item.sections.map(section=><details key={`${section.type}:${section.title}`}>
      <summary>{section.title}</summary>
      <p>{section.applicability}</p>
      <pre className="log-json">{JSON.stringify(section.items,null,2)}</pre>
    </details>)}
  </>;
}

function CategorySummary({item,params,locale,t}:{item:CatalogCategory;params:URLSearchParams}&TextProps){
  return <>
    <h3>{locale==="en"?(item.nameEn || item.nameTh):item.nameTh}</h3>
    <nav aria-label={t("catalogPath")}><ol className="catalog-path">
      {item.path.map(category=><li key={category.id}>{category.id===item.id?
        <span aria-current="page">{category.id}</span>:
        <Link to={catalogHref(params,{item:category.id,detail:null})}>{category.id}</Link>}</li>)}
    </ol></nav>
    {item.description && <p>{item.description}</p>}
    <Fields locale={locale} t={t} values={[
      ["traceCategoryId",item.id],["catalogParent",item.parent],["catalogDepth",item.level],
      ["catalogChildren",item.children],["catalogLeafCategories",item.leafCategories],
      ["catalogDirectProducts",item.directProducts],["catalogScopedProducts",item.scopedProducts],
    ]}/>
    <div className="log-actions">
      {item.children>0 && <Link className="button" to={catalogHref(params,{parent_id:item.id,category_q:null,item:null,after:null,detail:null})}>
        {t("catalogViewChildren")}
      </Link>}
      <Link className="button" to={productsInCategory(params,item.id,item.children>0)}>{t("catalogViewProducts")}</Link>
      <Link className="button" to={aliasesHref({category_id:item.id,attribute_id:null})}>{t("aliasManage")}</Link>
    </div>
  </>;
}

function DocumentSummary({item,locale,t}:{item:CatalogDocument}&TextProps){
  return <>
    <Fields locale={locale} t={t} values={[
      ["catalogHash",item.hash],["catalogTemplate",item.template],["catalogUpdated",new Date(item.updated).toLocaleString(locale)],
    ]}/>
    {item.truncated && <p role="status">{t("catalogDocumentTruncated")}</p>}
    <h3>{t("catalogKeyword")}</h3>
    {item.keyword===null?<p>{t("captureNotApplicable")}</p>:<pre className="log-json">{item.keyword}</pre>}
    <h3>{t("catalogEmbeddingInput")}</h3>
    <pre className="log-json">{item.input}</pre>
  </>;
}

function EmbeddingSummary({item,locale,t}:{item:CatalogEmbedding}&TextProps){
  return <>
    <p role="status"><strong>{t(statusText[item.status])}</strong></p>
    <Fields locale={locale} t={t} values={[
      ["catalogModelId",item.profile?.id??null],["catalogModel",item.model],
      ["catalogExpectedDimensions",item.profile?.dimensions??null],["catalogRegisteredDimensions",item.registeredDimensions],
      ["catalogStoredDimensions",item.storedDimensions],["catalogProfileMatches",item.profile?item.profileMatches:null],
      ["catalogConfigurationHash",item.profile?.config??null],["catalogArtifactHash",item.profile?.artifact??null],
      ["catalogHash",item.hash],["catalogTemplate",item.template],["catalogStoredHash",item.storedHash],["catalogStoredTemplate",item.storedTemplate],
      ["catalogStoredStatus",item.storedStatus],["catalogEmbeddedAt",item.embeddedAt===null?null:new Date(item.embeddedAt).toLocaleString(locale)],
    ]}/>
  </>;
}

function CatalogDetailContent({id,view,detail,params,locale,t,recheck}:TextProps & {
  id:string;view:CatalogView;detail:CatalogDetail;params:URLSearchParams;recheck:()=>void;
}){
  const load=useCallback(async(signal:AbortSignal)=>{
    if(detail==="document")return {type:"document" as const,result:await api.document(signal,view,id)};
    if(detail==="embedding")return {type:"embedding" as const,result:await api.embedding(signal,view,id)};
    if(view==="products")return {type:"product" as const,result:await api.product(signal,id)};
    return {type:"category" as const,result:await api.category(signal,id)};
  },[id,view,detail]);
  const {value,refresh}=useSnapshot(load,undefined,recheck);
  const data="data" in value?value.data:null;
  return <>
    <button className="button catalog-refresh" type="button" onClick={refresh}>{t("catalogRefresh")}</button>
    {value.kind==="loading" && <p role="status">{t("loading")}</p>}
    {value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
    {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
    {data?.result.kind==="missing" && <p role="status">{t("catalogMissing")}</p>}
    {data?.result.kind==="found" && <>
      {data.type==="category" && <CategorySummary item={data.result.value} params={params} locale={locale} t={t}/>}
      {data.type==="product" && <ProductSummary item={data.result.value} locale={locale} t={t}/>}
      {data.type==="document" && (data.result.value?
        <DocumentSummary item={data.result.value} locale={locale} t={t}/>:<p role="status">{t("catalogDocumentMissing")}</p>)}
      {data.type==="embedding" && <EmbeddingSummary item={data.result.value} locale={locale} t={t}/>}
    </>}
  </>;
}

export function CatalogInspector(props:TextProps & {
  id:string;view:CatalogView;detail:CatalogDetail;params:URLSearchParams;recheck:()=>void;
}){
  const {id,params,detail,t}=props;
  const inspector=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    inspector.current?.focus({preventScroll:true});
    inspector.current?.scrollIntoView({block:"nearest"});
  },[]);
  return <div ref={inspector} tabIndex={-1} role="region" aria-label={t("catalogDetails")}><Panel title={t("catalogDetails")}>
    <p><code>{id}</code></p>
    <div className="log-actions catalog-tabs" role="group" aria-label={t("catalogDetails")}>
      <Link className="button" to={catalogHref(params,{item:null,detail:null})} preventScrollReset>{t("catalogBack")}</Link>
      {details.map(([key,label])=><Link key={key} className="button" aria-current={key===detail?"page":undefined}
        to={catalogHref(params,{detail:key==="summary"?null:key})} preventScrollReset>{t(label)}</Link>)}
    </div>
    <CatalogDetailContent key={`${id}|${detail}`} {...props}/>
  </Panel></div>;
}
