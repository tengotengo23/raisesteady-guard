import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRules,reasonFor,RULE_ID} from '../../ext/background/guard.js';
import {readFileSync} from 'node:fs';
const bands=JSON.parse(readFileSync(new URL('../../shared/age-bands.json', import.meta.url))).bands;
test('short routes keep precedence over approved sites in every child band',()=>{
  assert.equal(bands.length,5);
  for(const band of bands) {
    const state={shorts:'block',curated:band.youtubeMode==='curated',allow:['youtube.com'],block:[],learning:[]};
    const rules=buildRules(state);
    for(const url of ['https://m.youtube.com/shorts/a','https://www.youtube.com/%73horts/b','https://youtube-nocookie.com//shorts/c','https://www.youtube.com/SHORTS%2Fd']){
      assert.equal(reasonFor(new URL(url).hostname,state,url),'shorts');
      for(const id of [RULE_ID.shorts,RULE_ID.shortsFrame]){
        const rule=rules.find(r=>r.id===id);
        assert.ok(new RegExp(rule.condition.regexFilter,'i').test(url));
        assert.ok(rule.priority>100);
      }
    }
    assert.equal(reasonFor('www.youtube.com',state,'https://www.youtube.com/watch?v=aaaaaaaaaaa'),null);
  }
});
