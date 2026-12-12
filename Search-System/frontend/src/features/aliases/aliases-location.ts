import {categoryId} from "../catalog/catalog-location.ts";

export const aliasIdPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const attributeIdPattern=/^AT[0-9]{4}$/;
export type AliasScope={category_id:string;attribute_id:string|null};

export function aliasScope(category:string,attribute:string|null):AliasScope|null {
  return categoryId.test(category) && (attribute===null || attributeIdPattern.test(attribute))?
    {category_id:category,attribute_id:attribute}:null;
}

export function aliasesLocation(params:URLSearchParams) {
  const scope=aliasScope(params.get("category_id")??"",params.get("attribute_id"));
  const cursor=params.get("after");
  return {scope,after:scope && cursor && aliasIdPattern.test(cursor)?cursor:null};
}

export function aliasesHref(scope:AliasScope,after:string|null=null) {
  const params=new URLSearchParams({category_id:scope.category_id});
  if(scope.attribute_id)params.set("attribute_id",scope.attribute_id);
  if(after)params.set("after",after);
  return `/aliases?${params}`;
}
