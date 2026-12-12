import {count,oneOf,readMonitoring,record,timestamp,type JsonObject} from "../monitoring/console-monitoring-client.ts";
import {articleId,categoryId,type CatalogView} from "./catalog-location.ts";

const text=(value:unknown):value is string=>typeof value==="string";
const optionalText=(value:unknown):value is string|null=>value===null || text(value);
const optionalCount=(value:unknown):value is number|null=>value===null || count(value);
const numeric=(value:unknown):value is number=>typeof value==="number" && Number.isFinite(value);
const statuses=["not_configured","model_unavailable","document_missing","missing","fresh","stale","pending","failed"] as const;

function category(value:unknown) {
  if(!record(value) || !text(value.id) || !categoryId.test(value.id) || !optionalText(value.parent_id) ||
    !text(value.name_th) || !optionalText(value.name_en) || !count(value.level) || value.level<1 || value.level>3)
    throw new Error("Invalid category");
  return {id:value.id,parent:value.parent_id,level:value.level,nameTh:value.name_th,nameEn:value.name_en};
}

function product(value:unknown) {
  if(!record(value) || !count(value.article_id) || !articleId.test(String(value.article_id)) ||
    !text(value.name_th) || !text(value.model) || !text(value.brand_id) || !text(value.brand_name) ||
    !text(value.category_id) || value.currency!=="THB" || typeof value.is_mock!=="boolean" || !optionalText(value.mock_notice))
    throw new Error("Invalid product");
  return {id:String(value.article_id),nameTh:value.name_th,model:value.model,brand:value.brand_name,
    brandId:value.brand_id,category:value.category_id,mock:value.is_mock,mockNotice:value.mock_notice};
}

function categoryDetail(value:unknown) {
  const base=category(value);
  if(!record(value) || !optionalText(value.description) || !Array.isArray(value.path) || value.path.length>3 ||
    !count(value.children) || !count(value.leaf_categories) || !count(value.direct_products) || !count(value.scoped_products))
    throw new Error("Invalid category details");
  return {...base,description:value.description,path:value.path.map(category),children:value.children,
    leafCategories:value.leaf_categories,directProducts:value.direct_products,scopedProducts:value.scoped_products};
}

function spec(value:unknown) {
  if(!record(value) || !text(value.attribute_id) || !text(value.name) || !optionalText(value.unit) ||
    !optionalText(value.numeric_decimal) || typeof value.is_required!=="boolean" ||
    !(value.value===null || text(value.value) || numeric(value.value) || typeof value.value==="boolean"))
    throw new Error("Invalid specification");
  return {id:value.attribute_id,name:value.name,value:value.value,unit:value.unit,decimal:value.numeric_decimal,required:value.is_required};
}

function feature(value:unknown) {
  if(!record(value) || !text(value.feature_id) || !text(value.name) || !text(value.detail) ||
    !text(value.benefit) || !text(value.limitation))throw new Error("Invalid feature");
  return {id:value.feature_id,name:value.name,detail:value.detail,benefit:value.benefit,limitation:value.limitation};
}

function section(value:unknown) {
  if(!record(value) || !text(value.section_type) || !text(value.title) || !text(value.applicability))
    throw new Error("Invalid content section");
  return {type:value.section_type,title:value.title,applicability:value.applicability,items:value.items};
}

function productDetail(value:unknown) {
  if(!record(value) || !record(value.product) || !optionalText(value.name_en) || !optionalText(value.series) ||
    !text(value.short_description) || !numeric(value.product.price) ||
    !(value.regular_price===null || numeric(value.regular_price)) || !text(value.sale_unit) ||
    !count(value.pack_quantity) || !count(value.stock_quantity) || !Array.isArray(value.specifications) ||
    !Array.isArray(value.feature_details) || !Array.isArray(value.content_sections))throw new Error("Invalid product details");
  return {...product(value.product),nameEn:value.name_en,series:value.series,description:value.short_description,
    price:value.product.price,regularPrice:value.regular_price,unit:value.sale_unit,pack:value.pack_quantity,stock:value.stock_quantity,
    specs:value.specifications.map(spec),features:value.feature_details.map(feature),sections:value.content_sections.map(section)};
}

function document(value:unknown) {
  if(value===null)return null;
  if(!record(value) || !optionalText(value.keyword_text) || !text(value.embedding_text) || !text(value.document_hash) ||
    !text(value.template_version) || !timestamp(value.updated_at) || typeof value.truncated!=="boolean")
    throw new Error("Invalid search document");
  return {keyword:value.keyword_text,input:value.embedding_text,hash:value.document_hash,template:value.template_version,
    updated:value.updated_at,truncated:value.truncated};
}

function profile(value:unknown) {
  if(value===null)return null;
  if(!record(value) || !text(value.model_id) || !count(value.dimensions) || !text(value.configuration_hash) ||
    !text(value.artifact_sha256))throw new Error("Invalid embedding profile");
  return {id:value.model_id,dimensions:value.dimensions,config:value.configuration_hash,artifact:value.artifact_sha256};
}

function embedding(value:unknown) {
  if(!record(value) || !oneOf(value.status,statuses) || !optionalText(value.model_name) ||
    !optionalCount(value.registered_dimensions) || typeof value.profile_matches!=="boolean" ||
    !optionalText(value.document_hash) || !optionalText(value.template_version) || !optionalText(value.stored_hash) ||
    !optionalText(value.stored_template_version) || !optionalText(value.stored_status) || !optionalCount(value.stored_dimensions) ||
    !(value.embedded_at===null || timestamp(value.embedded_at)))throw new Error("Invalid embedding inspection");
  return {status:value.status,model:value.model_name,registeredDimensions:value.registered_dimensions,profileMatches:value.profile_matches,
    hash:value.document_hash,template:value.template_version,storedHash:value.stored_hash,storedTemplate:value.stored_template_version,
    storedStatus:value.stored_status,storedDimensions:value.stored_dimensions,embeddedAt:value.embedded_at,profile:profile(value.expected_profile)};
}

export type CatalogProduct=ReturnType<typeof productDetail>;
export type CatalogCategory=ReturnType<typeof categoryDetail>;
export type CatalogDocument=NonNullable<ReturnType<typeof document>>;
export type CatalogEmbedding=ReturnType<typeof embedding>;

export function createConsoleCatalogApi(fetcher:typeof fetch=fetch) {
  async function get<T>(signal:AbortSignal,view:CatalogView,id:string,suffix:string,parse:(body:JsonObject)=>T) {
    if(!(view==="products"?articleId:categoryId).test(id))throw new Error("Invalid catalog ID");
    const body=await readMonitoring(fetcher,`catalog/${view}/${id}${suffix}`,signal,true);
    return body?{kind:"found" as const,value:parse(body)}:{kind:"missing" as const};
  }
  return {
    async list(signal:AbortSignal,view:CatalogView,query:string) {
      const path=`catalog/${view}${query?`?${query}`:""}`;
      const body=await readMonitoring(fetcher,path,signal);
      if(!Array.isArray(body.items) || body.items.length>100)throw new Error("Invalid catalog page");
      const next=body.next_after;
      if(next!==null && !(view==="products"?count(next) && articleId.test(String(next)):text(next) && categoryId.test(next)))
        throw new Error("Invalid catalog cursor");
      const nextAfter=next===null?null:String(next);
      if(view==="categories")return {view,items:body.items.map(category),nextAfter};
      return {view,items:body.items.map(value=>{
        if(!record(value) || !text(value.price_decimal) || !optionalText(value.name_en))throw new Error("Invalid catalog summary");
        return {...product(value),nameEn:value.name_en,price:value.price_decimal};
      }),nextAfter};
    },
    async product(signal:AbortSignal,id:string) {
      return get(signal,"products",id,"",body=>{
        const item=productDetail(body.item);
        if(item.id!==id)throw new Error("Mismatched Article ID");
        return item;
      });
    },
    async category(signal:AbortSignal,id:string) {
      return get(signal,"categories",id,"",body=>{
        const item=categoryDetail(body.item);
        if(item.id!==id)throw new Error("Mismatched category ID");
        return item;
      });
    },
    document:(signal:AbortSignal,view:CatalogView,id:string)=>get(signal,view,id,"/document",body=>document(body.document)),
    embedding:(signal:AbortSignal,view:CatalogView,id:string)=>get(signal,view,id,"/embedding",body=>embedding(body.embedding)),
  };
}
