import assert from "node:assert/strict";
import {test} from "node:test";
import {catalogHref,catalogLocation,productsInCategory} from "../src/features/catalog/catalog-location.ts";
import {createConsoleCatalogApi} from "../src/features/catalog/console-catalog-api.ts";
import {consoleReturnPath} from "../src/app/return-path.ts";

const signal=new AbortController().signal;
const ok=(fields:object)=>Response.json({version:"1",request_id:"fixture",status:"ok",...fields});
const product={article_id:100000,name_th:"สินค้า",model:"Fixture",brand_id:"BR0001",brand_name:"Fixture Brand",
  category_id:"TV0108",currency:"THB",price:0,is_mock:false,mock_notice:null};

test("category navigation and item details preserve product filters and reset the page cursor on scope changes",()=>{
  const old=new URLSearchParams("view=categories&item=TV0100&after=TV0000&brand_id=BR0001&min_price=0&max_price=1200");
  const products=productsInCategory(old,"TV0100",true);
  assert.equal(consoleReturnPath(products),products);
  const filters=new URL(products,"https://fixture.test").searchParams;
  assert.deepEqual(Object.fromEntries(catalogLocation(filters).query),{
    category_id:"TV0100",include_descendants:"true",brand_id:"BR0001",min_price:"0",max_price:"1200",
  });
  const detail=catalogHref(filters,{item:"100000",detail:"embedding"});
  const params=new URL(detail,"https://fixture.test").searchParams;
  assert.equal(catalogLocation(params).id,"100000");
  assert.equal(catalogLocation(params).detail,"embedding");
  assert.equal(catalogHref(params,{item:null,detail:null}),products);
  assert.equal(catalogLocation(new URLSearchParams("item=../session&after=123&include_descendants=true")).query.size,0);
});

test("Catalog API preserves zero, false, decimal strings and unavailable product facts",async()=>{
  const api=createConsoleCatalogApi(async(url,options)=>{
    assert.equal(url,"/admin/api/v1/catalog/products/100000");
    assert.equal(options?.credentials,"same-origin");
    return ok({item:{product,name_en:null,series:null,short_description:"Fixture",regular_price:null,sale_unit:"piece",
      pack_quantity:1,stock_quantity:0,specifications:[
        {attribute_id:"AT0001",name:"Feature",value:false,unit:null,numeric_decimal:null,is_required:false},
        {attribute_id:"AT0002",name:"Unknown",value:null,unit:null,numeric_decimal:null,is_required:false},
        {attribute_id:"AT0003",name:"Number",value:0,unit:"cm",numeric_decimal:"0.000",is_required:true},
      ],feature_details:[],content_sections:[]}});
  });
  const detail=await api.product(signal,"100000");
  assert.equal(detail.kind,"found");
  if(detail.kind!=="found")assert.fail();
  assert.equal(detail.value.stock,0);
  assert.equal(detail.value.price,0);
  assert.equal(detail.value.regularPrice,null);
  assert.deepEqual(detail.value.specs.map(spec=>spec.value),[false,null,0]);
  assert.equal(detail.value.specs[2]?.decimal,"0.000");
});

test("Catalog distinguishes missing records, missing documents and a failing backend",async()=>{
  const fetcher=createConsoleCatalogApi(async()=>ok({document:null}));
  assert.deepEqual(await fetcher.document(signal,"categories","TV0108"),{kind:"found",value:null});
  const missing=createConsoleCatalogApi(async()=>Response.json({version:"1",request_id:"fixture",status:"not_found"},{status:404}));
  assert.deepEqual(await missing.embedding(signal,"products","100000"),{kind:"missing"});
  const down=createConsoleCatalogApi(async()=>Response.json({version:"1",request_id:"fixture",status:"catalog_unavailable"},{status:503}));
  await assert.rejects(down.list(signal,"products",""),/Monitoring unavailable/);
});
