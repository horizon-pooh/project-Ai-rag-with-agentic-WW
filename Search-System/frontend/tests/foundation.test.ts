import assert from "node:assert/strict";
import {test} from "node:test";
import {isLocale,translate} from "../src/shared/i18n.ts";
import {CONSOLE_BASE,navigation,pages} from "../src/app/navigation.ts";

test("the eight stable navigation routes are grouped and translated",()=>{
  assert.equal(CONSOLE_BASE,"/console");
  assert.deepEqual(navigation.map(({group,pages})=>[group,pages.length]),[["monitor",2],["search",2],["data",3],["system",1]]);
  assert.equal(new Set(pages.map(page=>page.path)).size,8);
  assert.equal(new Set(pages.map(page=>page.id)).size,8);
  for(const page of pages){
    assert.match(page.path,/^\/[a-z-]+$/);
    assert.ok(translate("en",page.title));
    assert.match(translate("th",page.title),/\p{Script=Thai}/u);
    assert.ok(translate("en",page.intro));
    assert.match(translate("th",page.intro),/\p{Script=Thai}/u);
  }
  assert.equal(isLocale("th"),true);
  assert.equal(isLocale("en"),true);
  assert.equal(isLocale("th-TH"),false);
});
