import type {RequestTrace} from "./console-trace-api.ts";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

const stageNames={
  validation:"stageValidation",category_probe:"stageCategoryProbe",category_preparation:"stageCategoryPreparation",
  product_probe:"stageProductProbe",product_preparation:"stageProductPreparation",category_resolution:"stageCategoryResolution",
  ranking:"requestRanking",product_facts:"stageProductFacts",response_mapping:"stageResponseMapping",
  response_validation:"stageResponseValidation",
} as const satisfies Record<RequestTrace["stages"][number]["name"],MessageKey>;
const countNames={
  categories:"traceCategories",filter_branches:"traceBranches",resolved_features:"traceFeatures",resolved_specs:"traceSpecs",
  returned:"traceReturned",matches:"traceMatches",alternatives:"traceAlternatives",
} as const satisfies Record<RequestTrace["counts"][number]["name"],MessageKey>;
const resolutionNames={resolved:"traceResolved",needs_clarification:"logOutcomeClarify",constraint_conflict:"logOutcomeConflict"} as const;
const tierNames={matches_applied_filters:"traceExactTier",alternative:"traceAlternativeTier"} as const;

type Props={trace:RequestTrace;locale:Locale;t:Translate};

export function RequestPipeline({trace,locale,t}:Props){
  const integer=new Intl.NumberFormat(locale);
  return <>
    <dl className="log-meta">
      <div><dt>{t("traceEngine")}</dt><dd>{trace.engine??t("captureNotCaptured")}</dd></div>
      <div><dt>{t("traceSqlFunction")}</dt><dd><code>{trace.rankingFunction??t("captureNotCaptured")}</code></dd></div>
      <div><dt>{t("traceFallback")}</dt><dd><code>{trace.fallback??t("captureNotCaptured")}</code></dd></div>
      <div><dt>{t("traceSemantic")}</dt><dd>{trace.semantic===null?t("captureNotCaptured"):t(trace.semantic?"yes":"no")}</dd></div>
      <div><dt>{t("traceCategoryStatus")}</dt><dd>{t(trace.categoryStatus?resolutionNames[trace.categoryStatus]:"captureNotCaptured")}</dd></div>
      <div><dt>{t("traceFilterStatus")}</dt><dd>{t(trace.filterStatus?resolutionNames[trace.filterStatus]:"captureNotCaptured")}</dd></div>
      {trace.counts.map(({name,amount})=><div key={name}><dt>{t(countNames[name])}</dt>
        <dd>{amount===null?t("captureNotCaptured"):integer.format(amount)}</dd></div>)}
    </dl>
    {trace.stages.length>0?<div className="trace-table" tabIndex={0} role="region" aria-label={t("requestPipeline")}>
      <table>
        <caption>{t("traceStageTimes")}</caption>
        <thead><tr>{(["traceStage","logDuration","traceCalls","traceFailed","traceIncomplete"] as const)
          .map(key=><th key={key} scope="col">{t(key)}</th>)}</tr></thead>
        <tbody>{trace.stages.map(stage=><tr key={stage.name}>
          <th scope="row">{t(stageNames[stage.name])}</th>
          <td>{stage.calls>stage.incomplete?`${integer.format(stage.duration)} ${t("milliseconds")}`:t("captureNotCaptured")}</td>
          <td>{integer.format(stage.calls)}</td><td>{integer.format(stage.failed)}</td><td>{integer.format(stage.incomplete)}</td>
        </tr>)}</tbody>
      </table>
    </div>:<p>{t("traceNoStages")}</p>}
  </>;
}

export function RequestRanking({trace,locale,t}:Props){
  const format=new Intl.NumberFormat(locale,{maximumFractionDigits:8});
  const numeric=(value:number|null)=>value===null?t("captureNotCaptured"):format.format(value);
  return <>
    {trace.truncated && <p role="status">{t("traceTruncated")}</p>}
    {trace.ranking.length>0?<div className="trace-table" tabIndex={0} role="region" aria-label={t("requestRanking")}>
      <table>
        <caption>{t("traceRankingCaption")}</caption>
        <thead><tr>{(["tracePosition","traceArticle","traceTier","traceKeyword","traceVector","traceRrf","traceDifferences","unknown"] as const)
          .map(key=><th key={key} scope="col">{t(key)}</th>)}</tr></thead>
        <tbody>{trace.ranking.map(hit=><tr key={hit.position}>
          <th scope="row">{hit.position}</th><td>{hit.article}</td><td>{t(tierNames[hit.tier])}</td>
          <td>{numeric(hit.keywordScore)} / {numeric(hit.keywordRank)}</td>
          <td>{numeric(hit.vectorScore)} / {numeric(hit.vectorRank)}</td>
          <td>{numeric(hit.rrf)}</td><td>{numeric(hit.differences)}</td><td>{numeric(hit.unknown)}</td>
        </tr>)}</tbody>
      </table>
    </div>:<p>{t(trace.counts.some(value=>value.name==="returned" && value.amount===0)?"traceNoResults":"captureNotCaptured")}</p>}
    <h3>{t("traceEqEvidence")}</h3>
    {trace.eqStatus==="resolved_by_sql"?<>
      <p className="panel-caption">{t("traceEqMeaning")}</p>
      <div className="trace-table" tabIndex={0} role="region" aria-label={t("traceEqEvidence")}>
        <table>
          <thead><tr>{(["traceCategoryId","traceAttributeId","traceType","traceUnitMode","traceEpsilon"] as const)
            .map(key=><th key={key} scope="col">{t(key)}</th>)}</tr></thead>
          <tbody>{trace.eq.map((row,index)=><tr key={index}>
            <td>{row.category}</td><td>{row.attribute}</td><td>{row.type}</td>
            <td>{row.unitMode}</td><td>{row.epsilon??t("captureNotCaptured")}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>:<p>{t(trace.eqStatus==="not_applicable"?"captureNotApplicable":"captureNotCaptured")}</p>}
  </>;
}
