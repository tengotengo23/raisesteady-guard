import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skills,lesson } from '../../ext/ui/tutor.js';

const dicts=['en','ka','ru'].map(l=>JSON.parse(readFileSync(new URL('../../ext/i18n/learn.'+l+'.json',import.meta.url))));
const solutions=q=>Array.from({length:1000},(_,i)=>i).filter(q.check);

test('every level has a different unique unaided problem and translated guidance',()=>{
  for (const skill of Object.values(skills)) for (const mode of ['steps','practice','stretch']) {
    for(let variant=1;variant<=96;variant++){
      const {rounds,solo}=lesson(skill,{variant,mode});
      assert.deepEqual(Object.keys(solo).sort(),['check','question']);
      assert.equal(solutions(solo).length,1);
      assert.notEqual(solo.question,rounds.at(-1).question);
      assert.notDeepEqual(solutions(solo),solutions(rounds.at(-1)));
      const next=lesson(skill,{variant:(variant+4)%96+1,mode});
      assert.notEqual(next.solo.question,solo.question,skill+' '+mode+' '+variant);
      for (const q of rounds) {
        assert.equal(solutions(q).length,1);
        for (const k of [q.hint+1,q.hint+2,q.instruction,q.mistake?.(0),q.mistake?.(99)].filter(Boolean))
          for(const dict of dicts) assert.ok(dict[k],k);
      }
    }
  }
});

test('worksheet mistakes get a question, and the next example changes the multiplier and answer',()=>{
  const plan={variant:4,mode:'steps'};
  const {rounds:[a,b],solo}=lesson('groups',plan,[3,5,20]);
  assert.equal(a.mistake(25),'inverse');
  assert.ok(a.check(15));
  assert.equal(b.mistake(15),'share');
  assert.ok(b.check(5));
  assert.equal(solo.check(5),false);
  assert.ok(!solo.question.startsWith('3 ×'));
  for (let n=1;n<=100;n++) {
    const {rounds,solo}=lesson('groups',{...plan,variant:n},[2,1,999]);
    assert.equal(rounds[0].check(998),true);
    assert.equal(rounds[1].check(499),true);
    assert.equal(solutions(solo).length,1);
  }
});
