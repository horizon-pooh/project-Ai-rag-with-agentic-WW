import {nullable,objectSchema,nonBlankText} from "../../../shared/src/schemas/contract-schema.helpers.js";
import {consoleEnvelope} from "./console-telemetry.schema.js";
import {detailsResponseSchema} from "../../../shared/src/schemas/tool-http.schema.js";
import {productReadinessStates} from "../../../shared/src/types/catalog-read.types.js";

const text={type:"string"},count={type:"integer",minimum:0},bool={type:"boolean"};
const article={type:"integer",minimum:100000,maximum:199999};
const articleText={type:"string",pattern:"^1[0-9]{5}$"};
const category={type:"string",pattern:"^[A-Z]{2}[0-9]{4}$"};
const brand={type:"string",pattern:"^BR[0-9]{4}$"};
const timestamp={type:"string",maxLength:40};
const decimal={type:"string",pattern:"^[0-9]{1,12}(?:\\.[0-9]{1,2})?$"};
const pageLimit={type:"string",pattern:"^(?:[1-9][0-9]?|100)$"};
const ok={...consoleEnvelope,status:{const:"ok"}};
const categoryItem={id:category,parent_id:nullable(category),level:{type:"integer",minimum:1,maximum:3},
  name_th:text,name_en:nullable(text)};

export const catalogEmptyQuery=objectSchema({});
export const catalogProductParams=objectSchema({article_id:articleText});
export const catalogCategoryParams=objectSchema({category_id:category});
export const productReadinessQuery=objectSchema({state:{enum:productReadinessStates},after:articleText,limit:pageLimit},[]);
export const productReadinessResponse=objectSchema({...ok,
  model_status:{enum:["configured","not_configured","model_unavailable"]},
  actions:objectSchema({documents:bool,embeddings:bool}),
  counts:nullable(objectSchema({document_missing:count,embedding_missing:count,stale:count,ready:count})),
  items:{type:"array",items:objectSchema({article_id:article,name_th:text,name_en:nullable(text),category_id:category})},
  next_after:nullable(article),
});
export const projectEmbeddingCandidatesQuery=objectSchema({after:articleText,limit:pageLimit},[]);
export const projectEmbeddingCandidatesResponse=objectSchema({...ok,project:bool,total:nullable(count),
  ids:{type:"array",items:article},next_after:nullable(article)});
export const productListQuery=objectSchema({
  q:nonBlankText(100),category_id:category,brand_id:brand,include_descendants:{enum:["true","false"]},
  min_price:decimal,max_price:decimal,after:articleText,limit:pageLimit,
},[]);
export const categoryListQuery=objectSchema({
  q:nonBlankText(100),parent_id:{anyOf:[category,{const:"root"}]},after:category,limit:pageLimit,
},[]);
export const catalogErrors=Object.fromEntries([400,401,404,503].map(code=>[code,objectSchema({...consoleEnvelope,status:{
  enum:["invalid_request","unauthorized","not_found","console_unavailable","catalog_unavailable"],
}})]));
export const productListResponse=objectSchema({...ok,
  items:{type:"array",items:objectSchema({
    article_id:article,name_th:text,name_en:nullable(text),model:text,category_id:category,brand_id:brand,
    brand_name:text,price_decimal:text,currency:{const:"THB"},is_mock:bool,mock_notice:nullable(text),
  })},next_after:nullable(article),
});
export const categoryListResponse=objectSchema({...ok,
  items:{type:"array",items:objectSchema(categoryItem)},next_after:nullable(category),
});
export const catalogProductResponse=objectSchema({...ok,item:detailsResponseSchema.properties.details!});
export const catalogCategoryResponse=objectSchema({...ok,item:objectSchema({...categoryItem,
  description:nullable(text),direct_products:count,scoped_products:count,leaf_categories:count,children:count,
  path:{type:"array",items:objectSchema(categoryItem)},
})});
export const catalogDocumentResponse=objectSchema({...ok,document:nullable(objectSchema({
  keyword_text:nullable({type:"string",maxLength:16000}),embedding_text:{type:"string",maxLength:16000},
  document_hash:text,template_version:text,updated_at:timestamp,truncated:bool,
}))});
export const catalogEmbeddingResponse=objectSchema({...ok,embedding:objectSchema({
  status:{enum:["not_configured","model_unavailable","document_missing","missing","fresh","stale","pending","failed"]},
  model_name:nullable(text),registered_dimensions:nullable(count),profile_matches:bool,
  document_hash:nullable(text),template_version:nullable(text),stored_hash:nullable(text),stored_template_version:nullable(text),
  stored_status:nullable({enum:["pending","ready","stale","failed"]}),stored_dimensions:nullable(count),
  embedded_at:nullable(timestamp),expected_profile:nullable(objectSchema({
    model_id:text,dimensions:count,configuration_hash:text,artifact_sha256:text,
  })),
})});
