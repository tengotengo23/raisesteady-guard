import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exercise, learningChoices, tilt } from '../../ext/ui/learn-data.js';

const read = path => readFileSync(new URL('../../ext/' + path, import.meta.url), 'utf8');
const bands = ['3-5', '6-8', '9-12', '13-15', '16-17'];
const choices = (ageBand = '9-12', flags = {}) => learningChoices({ config: { ageBand }, ...flags });

test('learning shelf closes on pause, bedtime, or an unknown age and respects the parent site block', () => {
  assert.deepEqual(learningChoices(null), []);
  assert.deepEqual(choices('unknown'), []);
  for (const band of bands) {
    assert.deepEqual(choices(band, { paused: true, bibleAllowed: true }), []);
    assert.deepEqual(choices(band, { bedtimeActive: true }), []);
    assert.deepEqual(choices(band, { libraryBlocked: true }).map(it => it.kind), ['lever', 'math', 'audiobook']);
    assert.deepEqual(choices(band, { timeOver: true, homework: true }), choices(band));
  }
});

test('learning shelf only links to chosen Library items, without personal information', () => {
  for (const band of bands) {
    const links = choices(band).filter(item => item.href);
    assert.ok(links.some(item => item.kind === 'story') && links.some(item => item.kind === 'game'));
    for (const item of links) {
      const url = new URL(item.href);
      assert.equal(url.origin, 'https://raisesteady.com');
      assert.equal(url.hash, '');
      assert.deepEqual([...url.searchParams], [[{ story: 's', game: 'g', quiz: 'q' }[item.kind], item.title]]);
      assert.equal(url.pathname, { story: '/story', game: '/play', quiz: '/quizzes' }[item.kind]);
      if (item.kind === 'quiz') assert.equal(item.note, 'family');
    }
  }
  assert.ok(!choices('3-5').some(it => it.kind === 'quiz'));
  assert.ok(!choices('16-17').some(it => it.kind === 'quiz'));
  assert.ok(choices('3-5').filter(it => it.href).every(it => it.note === 'grownUp'));
});

test('Bible activity requires an explicit choice and age nine or up, with no external link', () => {
  for (const [i, band] of bands.entries()) {
    for (const flag of [true, false, null, undefined, 'true']) {
      const it = choices(band, { bibleAllowed: flag }).find(item => item.kind === 'bible');
      assert.equal(!!it, flag === true && i >= 2);
      assert.equal(it?.href, undefined);
    }
  }
});

test('lever direction follows the two turning effects, including exact balance', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(tilt), [-1, -1, -1, 0, 1]);
});

test('each practice question has one correct answer and an independent follow-up', () => {
  const solutions = [[3, 4], [8, 9], [5, 6], [5, 7], [7, 8]];
  for (const [i, band] of bands.entries()) {
    const questions = [exercise(band, false), exercise(band, true)];
    assert.notEqual(questions[0].question, questions[1].question);
    for (const [j, q] of questions.entries()) {
      assert.deepEqual(Array.from({ length: 1000 }, (_, n) => n).filter(q.check), [solutions[i][j]]);
    }
  }
});

test('learning shelf translations cover all activities, hints, labels and placeholders', () => {
  const en = JSON.parse(read('i18n/learn.en.json'));
  const html = read('pages/newtab.html').split('<section id="learn"')[1].split('<section id="marks"')[0];
  const required = Array.from(html.matchAll(/data-i18n="(\w+)"/g), match => match[1]);
  for (const band of bands) {
    for (const item of choices(band, { bibleAllowed: true })) required.push(item.title, item.kind + 'Label', item.note || item.kind + 'Note');
    const { hint } = exercise(band, false);
    required.push(hint + '1', hint + '2');
  }
  for (const key of required) assert.ok(en[key], key);
  for (const lang of ['ka', 'ru']) {
    const dict = JSON.parse(read('i18n/learn.' + lang + '.json'));
    for (const [k, v] of Object.entries(en)) {
      assert.ok(dict[k]?.trim(), lang + ' ' + k);
      assert.deepEqual(dict[k].match(/\{\w+\}/g), v.match(/\{\w+\}/g), lang + ' ' + k);
    }
  }
});

test('further rounds still have exactly one whole solution and a different follow-up', () => {
  for (const band of bands) for (let n=1;n<=40;n++) {
    const pair = [false,true].map(solo => exercise(band,solo,n));
    const solutions = pair.map(q => Array.from({length:1000},(_, i)=>i).filter(q.check));
    assert.deepEqual(solutions.map(s=>s.length),[1,1]);
    assert.notDeepEqual(solutions[0],solutions[1]);
  }
});

import { homeworkPair } from '../../ext/ui/learn-data.js';
test('homework requires a valid small whole equation, a learner step and a new unassisted problem', () => {
  for (const args of [[1,5,7],[4,1,10],[0,0,0],[2,-4,8],[NaN,2,5],[3,4,1000],['2',1,9]]) assert.equal(homeworkPair(...args),null);
  const [step, original, follow] = homeworkPair(5,8,43);
  assert.equal(step.check(7),false);
  assert.equal(step.check(35),true);
  assert.equal(original.check(7),true);
  assert.equal(follow.check(7),false);
  assert.equal(follow.check(8),true);
  assert.equal(follow.hint,undefined);
});
