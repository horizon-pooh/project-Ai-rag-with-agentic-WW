import assert from "node:assert/strict";
import {test} from "node:test";
import {ConsoleAuthError} from "../src/features/auth/console-auth-api.ts";
import {createConsoleTransformationApi,parsePriceFile,parseTransformArticles,TransformationError} from "../src/features/transformation/console-transformation-api.ts";
import {transformationHref,transformationLocation} from "../src/features/transformation/transformation-location.ts";
import {consoleReturnPath} from "../src/app/return-path.ts";

const requestId="d4fa984b-4b16-440c-9ec4-4266a65b08ed";
const token=`review.${"a".repeat(43)}`;
const expires=()=>new Date(Date.now()+60_000).toISOString();
const item={article_id:100000,category_id:"PT0101",price:"0.00"};
const file={version:1,items:[item]};
const signal=()=>new AbortController().signal;
function reply(fields:Record<string,unknown>,status=200,header=requestId){
  return new Response(JSON.stringify({version:"1",status:"ok",request_id:requestId,...fields}),
    {status,headers:{"content-type":"application/json","x-request-id":header}});
}

test("Sync validates the file shape and preserves decimal strings including zero",()=>{
  assert.deepEqual(parsePriceFile(`\uFEFF${JSON.stringify(file)}`),file);
  for(const invalid of ["null",JSON.stringify({...file,unknown:true}),JSON.stringify({version:1,items:[item,item]}),
    JSON.stringify({version:1,items:[{...item,price:0}]}),JSON.stringify({version:1,items:[{...item,price:"-1.00"}]}),
    JSON.stringify({version:1,items:[{...item,price:"1000000000000.00"}]}),
    JSON.stringify({version:1,items:[{...item,is_mock:true}]})," ".repeat(16_385)]){
    assert.equal(parsePriceFile(invalid),null,invalid.slice(0,120));
  }
});

test("Transform accepts at most ten distinct Article IDs and both tab links survive sign-in",()=>{
  assert.deepEqual(parseTransformArticles("100000,\n100001 100002"),[100000,100001,100002]);
  for(const value of ["","100000,100000","90000","1e5","100000;100001",Array.from({length:11},(_,i)=>100000+i).join(" ")]){
    assert.equal(parseTransformArticles(value),null);
  }
  for(const step of ["sync","transform"] as const){
    const location=transformationLocation(new URLSearchParams({step}));
    assert.equal(location.step,step);
    assert.equal(consoleReturnPath(transformationHref(location)),`/transformation?step=${step}`);
  }
});

test("Sync previews exact proposed prices and sends only the reviewed token on confirmation",async()=>{
  const requests:Array<{url:string;init:RequestInit|undefined}>=[];
  const api=createConsoleTransformationApi(async(url,init)=>{
    requests.push({url:String(url),init});
    return String(url).endsWith("/preview")?reply({
      changes:[{...item,previous_price:"1890.00"}],preview_token:token,expires_at:expires(),
    }):reply({changed:1,replayed:false});
  });
  const input=parsePriceFile(JSON.stringify(file))!;
  const review=await api.previewPrices(input,"csrf",signal());
  assert.equal(requests.length,1);
  assert.equal(requests[0]!.url,"/admin/api/v1/sync/prices/preview");
  assert.equal(requests[0]!.init?.credentials,"same-origin");
  assert.equal(new Headers(requests[0]!.init?.headers).get("x-csrf-token"),"csrf");
  assert.equal(review.changes[0]!.price,"0.00");
  assert.deepEqual(await api.apply("sync",review,"csrf",signal()),{changed:1,replayed:false,requestId});
  assert.equal(requests[1]!.url,"/admin/api/v1/sync/prices/apply");
  assert.deepEqual(JSON.parse(String(requests[1]!.init?.body)),{preview_token:token});
  await assert.rejects(api.apply("sync",{...review,expiresAt:"2020-01-01T00:00:00Z"},"csrf",signal()),TransformationError);
  await assert.rejects(api.apply("sync",{...review,changed:0},"csrf",signal()),TransformationError);
  assert.equal(requests.length,2);
});

test("a stale preview or unrelated response cannot become an application receipt",async()=>{
  const review={token,expiresAt:expires(),requestId,changed:1};
  let calls=0;
  const conflict=createConsoleTransformationApi(async()=>{calls++;return reply({status:"preview_conflict"},409);});
  await assert.rejects(conflict.apply("sync",review,"csrf",signal()),error=>error instanceof TransformationError && error.reason==="conflict");
  assert.equal(calls,1);
  const unauthorized=createConsoleTransformationApi(async()=>reply({status:"unauthorized"},401));
  await assert.rejects(unauthorized.apply("sync",review,"csrf",signal()),ConsoleAuthError);
  const unrelated=createConsoleTransformationApi(async()=>reply({changed:1,replayed:false},200,"different"));
  await assert.rejects(unrelated.apply("sync",review,"csrf",signal()),/Uncorrelated/);
});

test("Transform keeps the displayed raw facts and verifies the document diff and reviewed Article IDs",async()=>{
  const before={keyword_text:"old",embedding_text:"input",content_hash:"a".repeat(64),template_version:"demo-product-v1"};
  const record={raw:{article_id:100000,category_id:"PT0101",price:0,feature:false},before,
    output:{...before,keyword_text:"new"},changed_fields:["keyword_text"],status:"changed"};
  const response={preview_token:token,expires_at:expires(),items:[record],
    mapping:{embedding_fields:["name_th"],keyword_only_fields:["article_id"],alias_source:"catalog_category",administrator_alias_source:"administrator"}};
  const api=createConsoleTransformationApi(async()=>reply(response));
  const review=await api.previewDocuments([100000],"csrf",signal());
  assert.equal(review.items[0]!.raw.price,0);
  assert.equal(review.items[0]!.raw.feature,false);
  assert.deepEqual(review.items[0]!.changedFields,["keyword_text"]);
  await assert.rejects(api.previewDocuments([100001],"csrf",signal()),/Mismatched document preview/);
  const inconsistent=createConsoleTransformationApi(async()=>reply({...response,items:[{...record,changed_fields:[]}]}));
  await assert.rejects(inconsistent.previewDocuments([100000],"csrf",signal()),/Inconsistent document diff/);
});
