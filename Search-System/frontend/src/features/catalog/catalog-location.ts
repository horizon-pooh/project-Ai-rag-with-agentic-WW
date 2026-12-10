export const categoryId=/^[A-Z]{2}[0-9]{4}$/;
export const articleId=/^1[0-9]{5}$/;
export const brandId=/^BR[0-9]{4}$/;
export const priceInput=/^[0-9]{1,12}(?:\.[0-9]{1,2})?$/;
export type CatalogView="products"|"categories";
export type CatalogDetail="summary"|"document"|"embedding";

export function catalogLocation(params:URLSearchParams) {
  const view:CatalogView=params.get("view")==="categories"?"categories":"products";
  const selected=params.get("item")??"",after=params.get("after")??"";
  const identity=view==="products"?articleId:categoryId;
  const rawDetail=params.get("detail");
  const detail:CatalogDetail=rawDetail==="document" || rawDetail==="embedding"?rawDetail:"summary";
  const query=new URLSearchParams();
  const q=(params.get(view==="products"?"product_q":"category_q")??"").trim();
  if(q.length>0 && q.length<=100)query.set("q",q);
  if(view==="products"){
    const category=params.get("category_id")??"",brand=params.get("brand_id")??"";
    if(categoryId.test(category)){
      query.set("category_id",category);
      if(params.get("include_descendants")==="true")query.set("include_descendants","true");
    }
    if(brandId.test(brand))query.set("brand_id",brand);
    for(const key of ["min_price","max_price"]){
      const value=params.get(key)??"";
      if(priceInput.test(value))query.set(key,value);
    }
  }else{
    const parent=params.get("parent_id")??"";
    if(parent==="root" || categoryId.test(parent))query.set("parent_id",parent);
  }
  if(identity.test(after))query.set("after",after);
  return {view,query,id:identity.test(selected)?selected:null,detail};
}

export function catalogHref(params:URLSearchParams,changes:Record<string,string|null>) {
  const query=new URLSearchParams(params);
  for(const [key,value] of Object.entries(changes)){
    if(value===null || value==="")query.delete(key);else query.set(key,value);
  }
  return query.size?`/catalog?${query}`:"/catalog";
}

export function productsInCategory(params:URLSearchParams,id:string,includeDescendants:boolean) {
  return catalogHref(params,{view:"products",category_id:id,include_descendants:includeDescendants?"true":null,
    after:null,item:null,detail:null});
}
