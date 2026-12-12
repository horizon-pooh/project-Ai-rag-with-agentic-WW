import type {CatalogProductDetails} from "../../../shared/src/types/catalog-read.types.js";
import {documentTextLimit,InvalidTransformSelection,productDocumentRaw,sha256} from "./demo-product-document.js";

export const projectProductTemplate="product-v5-project-models";
export const replaceableProjectTemplate="catalog6045-20261009-v1";
export const projectDocumentMapping={
  embedding_fields:["name_th","category_path","uses","feature_details","specifications","ideal_users","compatibility","limitations"],
  keyword_only_fields:["article_id","name_en","brand_name","product_search_terms","package_specifications"],
  alias_source:"catalog_category",
  administrator_alias_source:"administrator",
} as const;

export interface ProjectDocumentContext {
  categoryPath:readonly string[];
  brandName:string;
  terms:readonly string[];
  attributeCodes:ReadonlyMap<string,string>;
}

function sectionText(details:CatalogProductDetails,type:string):string[] {
  const section=details.content_sections.find(section=>section.section_type===type);
  if(!section || section.applicability!=="applicable" || !Array.isArray(section.items) || !section.items.length)
    throw new InvalidTransformSelection();
  return section.items.map(item=>{
    if(!item || typeof item!=="object" || Array.isArray(item) || typeof item.text!=="string" || !item.text.trim())
      throw new InvalidTransformSelection();
    return item.text;
  });
}

export function buildProjectProductDocument(details:CatalogProductDetails,context:ProjectDocumentContext) {
  const {product,name_en,specifications,feature_details}=details;
  const {categoryPath,brandName,terms,attributeCodes}=context;
  if(!categoryPath.length || !brandName.trim())throw new InvalidTransformSelection();
  const raw=productDocumentRaw(details,[],[]);
  const specs=specifications.flatMap(spec=>{
    if(spec.value===null && spec.numeric_decimal===null)return [];
    const code=attributeCodes.get(spec.attribute_id);
    if(!code)throw new InvalidTransformSelection();
    const value=spec.numeric_decimal??(typeof spec.value==="boolean"?(spec.value?"มี":"ไม่มี"):String(spec.value));
    return [{code,name:spec.name,value,unit:spec.unit??"",positive:spec.value!==false &&
      !(typeof spec.value==="string" && /^(ไม่มี|ไม่ใช้ระบบ)/u.test(spec.value))}];
  });
  const uses=sectionText(details,"uses");
  // Preserve spacing, display order, and section labels from the original 405-document export.
  const keyword_text=[product.article_id,product.name_th,name_en??"",brandName,...categoryPath,
    ...specs.filter(spec=>spec.positive).map(spec=>`${spec.name} ${spec.value} ${spec.unit}`),
    ...feature_details.map(feature=>`${feature.name} ${feature.benefit}`),...uses,...terms].join(" ");
  const embedding_text=[
    `สินค้า: ${product.name_th}`,
    `หมวด: ${categoryPath.join(" / ")}`,
    `การใช้งาน: ${uses.join("; ")}`,
    `ฟีเจอร์และประโยชน์: ${feature_details.map(feature=>`${feature.name}: ${feature.detail} เพื่อ${feature.benefit}`).join("; ")}`,
    `สเปกสำคัญ: ${specs.filter(spec=>!spec.code.startsWith("package_")).map(spec=>`${spec.name}: ${spec.value} ${spec.unit}`.trim()).join("; ")}`,
    `ผู้ใช้ที่เหมาะสม: ${sectionText(details,"ideal_users").join("; ")}`,
    `ความเข้ากันได้: ${sectionText(details,"compatibility").join("; ")}`,
    `ข้อจำกัด: ${sectionText(details,"limitations").join("; ")}`,
  ].join("\n");
  if([embedding_text,keyword_text,JSON.stringify(raw)].some(text=>Buffer.byteLength(text)>documentTextLimit))
    throw new InvalidTransformSelection();
  return {raw,output:{keyword_text,embedding_text,content_hash:sha256(embedding_text),template_version:projectProductTemplate}};
}
