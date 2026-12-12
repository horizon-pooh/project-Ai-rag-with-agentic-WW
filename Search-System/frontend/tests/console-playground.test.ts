import assert from "node:assert/strict";
import {test} from "node:test";
import {createConsolePlaygroundApi,draftError} from "../src/features/search/console-playground-api.ts";

const signal=new AbortController().signal;
const id="efc0f460-9eab-40cc-b272-da3d1a0245dc";

test("invalid drafts do not send, including JSON objects beyond the UTF-8 byte limit",async()=>{
  const api=createConsolePlaygroundApi(async()=>assert.fail("unexpected network request"));
  for(const [draft,error] of [["{","draftInvalidJson"],["[]","draftNotObject"],["null","draftNotObject"],
    [JSON.stringify({query:"ท".repeat(22_000)}),"draftTooLarge"]]) {
    assert.equal(draftError(draft!),error);
    await assert.rejects(api.send(draft!,"csrf",signal),/Invalid JSON draft/);
  }
});

test("loads examples and schemas via session GET without running a search",async()=>{
  const requestSchema={type:"object"},responseSchema={type:"object"};
  const api=createConsolePlaygroundApi(async(url,options)=>{
    assert.equal(url,"/admin/api/v1/playground/reference");
    assert.equal(options?.method,undefined);
    assert.equal(options?.credentials,"same-origin");
    assert.equal(new Headers(options?.headers).has("x-csrf-token"),false);
    return Response.json({
      openapi:"3.1.0",components:{schemas:{SearchRequest:requestSchema,SearchResponse:responseSchema}},
      paths:{"/playground/search":{post:{requestBody:{content:{"application/json":{
        examples:{keyword:{summary:"Example",value:{query:"ทีวี"}}},
      }}}}}},
    });
  });
  const reference=await api.reference(signal);
  assert.deepEqual(reference.requestSchema,requestSchema);
  assert.deepEqual(reference.responseSchema,responseSchema);
  assert.deepEqual(reference.examples,[{id:"keyword",label:"Example",draft:'{\n  "query": "ทีวี"\n}'}]);
});

test("sends a single exact JSON snapshot and preserves correlated API errors",async()=>{
  const draft=' {\n "query": "ทีวี", "exact": {"article_id": 1e5}\n} ';
  let calls=0;
  const api=createConsolePlaygroundApi(async(url,options)=>{
    calls++;
    assert.equal(url,"/admin/api/v1/playground/search");
    assert.equal(options?.method,"POST");
    assert.equal(options?.credentials,"same-origin");
    assert.equal(options?.body,draft);
    const headers=new Headers(options?.headers);
    assert.equal(headers.get("x-csrf-token"),"fixture-csrf");
    assert.equal(headers.get("authorization"),null);
    return Response.json({version:"1",request_id:id,status:"constraint_conflict"},
      {status:409,headers:{"x-request-id":id}});
  });
  const result=await api.send(draft,"fixture-csrf",signal);
  assert.equal(calls,1);
  assert.equal(result.httpStatus,409);
  assert.equal(result.requestId,id);
  assert.equal(result.body.status,"constraint_conflict");
});

test("expired sessions are surfaced without replay and mismatched request IDs are rejected",async()=>{
  let calls=0;
  const expired=createConsolePlaygroundApi(async()=>{
    calls++;
    return Response.json({version:"1",request_id:id,status:"unauthorized"},{status:401});
  });
  await assert.rejects(expired.send("{}","csrf",signal),{kind:"unauthorized"});
  assert.equal(calls,1);
  const mismatched=createConsolePlaygroundApi(async()=>Response.json({version:"1",request_id:id,status:"ok"},
    {headers:{"x-request-id":"different"}}));
  await assert.rejects(mismatched.send("{}","csrf",signal),/Uncorrelated/);
});
