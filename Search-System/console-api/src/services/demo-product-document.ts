import {createHash} from "node:crypto";
import type {CatalogProductDetails} from "../../../shared/src/types/catalog-read.types.js";

export const demoProductTemplate="demo-product-v1";
export const documentTextLimit=16_000;
export const documentMapping={
  embedding_fields:["name_th","name_en","brand","model","series","category","description","specifications","features"],
  keyword_only_fields:["article_id","category_id","category_aliases","administrator_aliases"],
  alias_source:"catalog_category",
  administrator_alias_source:"administrator",
} as const;

export class InvalidTransformSelection extends Error {}

export const sha256=(value:string)=>createHash("sha256").update(value,"utf8").digest("hex");
const clean=(value:string|null)=>value?.normalize("NFC").trim().replace(/\s+/gu," ")??"";
const byId=(left:string,right:string)=>left<right?-1:left>right?1:0;

export function productDocumentRaw(details:Omit<CatalogProductDetails,"content_sections">,
  aliases:readonly string[],administratorAliases:readonly string[]) {
  const p=details.product;
  return {
    article_id:p.article_id,category_id:p.category_id,category:p.category_name,name_th:p.name_th,
    name_en:details.name_en,brand:p.brand_name,model:p.model,series:details.series,description:details.short_description,price:p.price,
    specifications:details.specifications.map(spec=>({
      id:spec.attribute_id,name:spec.name,value:spec.numeric_decimal??spec.value,unit:spec.unit,
    })).sort((a,b)=>byId(a.id,b.id)),
    features:details.feature_details.map(feature=>({
      id:feature.feature_id,name:feature.name,detail:feature.detail,
    })).sort((a,b)=>byId(a.id,b.id)),
    category_aliases:aliases,
    administrator_aliases:administratorAliases,
  };
}

export function buildDemoProductDocument(details:Omit<CatalogProductDetails,"content_sections">,
  aliases:readonly string[],administratorAliases:readonly string[]) {
  const raw=productDocumentRaw(details,aliases,administratorAliases);
  const embedding_text=[raw.name_th,raw.name_en,raw.brand,raw.model,raw.series,raw.category,raw.description,
    ...raw.specifications.flatMap(({name,value,unit})=>{
      const rendered=value===null?"":clean(String(value));
      return rendered?[`${clean(name)}: ${[rendered,clean(unit)].filter(Boolean).join(" ")}`]:[];
    }),
    ...raw.features.map(({name,detail})=>[name,detail].map(clean).filter(Boolean).join(": ")),
  ].map(clean).filter(Boolean).join("\n");
  const keywordAliases=[...new Set([...aliases,...administratorAliases].map(clean).filter(Boolean))].sort();
  const keyword_text=[raw.article_id,raw.category_id,embedding_text,...keywordAliases].join("\n");
  if(!embedding_text || [embedding_text,keyword_text,JSON.stringify(raw)].some(text=>Buffer.byteLength(text)>documentTextLimit))
    throw new InvalidTransformSelection();
  return {raw,output:{keyword_text,embedding_text,content_hash:sha256(embedding_text),template_version:demoProductTemplate}};
}

export type DemoProductDocument=ReturnType<typeof buildDemoProductDocument>["output"];
