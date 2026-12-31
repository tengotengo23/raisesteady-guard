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
    // P2-416: the offline science lesson "Which cup cools faster?" joins the shelf from age 6.
    // P2-418: so does the shop lesson; the subject cases are written for ages 6 to 12.
    const offline = {
      '3-5': ['lever', 'math', 'audiobook'],
      '6-8': ['lever', 'cool', 'math', 'shop', 'think', 'audiobook'],
      '9-12': ['lever', 'cool', 'math', 'shop', 'think', 'audiobook'],
      '13-15': ['lever', 'cool', 'math', 'shop', 'audiobook'],
      '16-17': ['lever', 'cool', 'math', 'shop', 'audiobook'],
    }[band];
    assert.deepEqual(choices(band, { libraryBlocked: true }).map(it => it.kind), offline);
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

import { CLAIMS, PAIRS, coolBands, coolMistake, coolPair, transferPair } from '../../ext/ui/cooling.js';
test('cooling lesson: made-up measurements are whole, fall towards room temperature and tell the two cups apart', () => {
  assert.deepEqual(coolBands, ['6-8', '9-12', '13-15', '16-17']);
  for (const bad of [['3-5', 'lid', 0], ['unknown', 'lid', 0], ['9-12', 'cup', 0], ['9-12', 'toString', 0], ['9-12', 'lid', -1], ['9-12', 'lid', 1.5], ['9-12', 'lid', '1']]) assert.equal(coolPair(...bad), null, bad.join(' '));
  // The numbers repeat every 30 variants (2 stretches, 3 pairs, 5 rates), so 0 to 29 covers every agent variant.
  for (const band of coolBands) for (const pair of Object.keys(PAIRS)) for (let v = 0; v < 30; v++) {
    const q = coolPair(band, pair, v), where = `${band} ${pair} ${v}`;
    for (const cup of [q.changed, q.plain]) {
      assert.equal(cup.length, q.mins.length, where);
      assert.equal(cup[0], q.start, where);
      assert.ok(cup.every((c, i) => Number.isInteger(c) && c > 20 && (i === 0 || c < cup[i - 1])), where);
    }
    const fall = (cup) => cup[0] - cup.at(-1);
    // A lid or a scarf keeps the cup warm for longer; a fan or a cold tray takes the heat away faster.
    assert.equal(fall(q.changed) < fall(q.plain), PAIRS[pair] < 0, where);
    assert.equal(q.faster, fall(q.changed) > fall(q.plain) ? 'changed' : 'plain', where);
    assert.equal(q.asked, pair === 'lid' ? 'plain' : 'changed', where);
    assert.ok(q.mins.includes(q.from) && q.mins.includes(q.to) && q.from < q.to, where);
    assert.equal(q.answer, q.begin - q.end, where);
    assert.ok(q.answer > 0 && q.answer <= q.start, where);
    // Each likely mistake is a different number, so each gets its own hint and the right answer gets none.
    assert.equal(coolMistake(q, q.answer), '', where);
    assert.equal(coolMistake(q, q.end), 'end', where);
    assert.equal(coolMistake(q, q.other), 'other', where);
    assert.equal(coolMistake(q, q.start - q.end), q.from === 0 ? '' : 'from', where);
    assert.equal(coolMistake(q, 99), '', where);
    if (band === '6-8') assert.ok(q.young && q.start === 40 && q.mins.length === 3, where);
    if (band.startsWith('1')) assert.equal(q.trial, true, where);
  }
  // The second pair is never the lid again, and "Another pair" always changes what differs.
  for (let v = 0; v < 96; v++) {
    assert.notEqual(transferPair(v), 'lid');
    assert.notEqual(transferPair(v), transferPair(v + 1));
  }
});

test('cooling lesson strings exist in all three languages and use only the values the page fills in', () => {
  const vars = { coolAsk: ['cup', 'from', 'to'], coolAsk_young: ['cup', 'from', 'to'], coolHint: ['cup', 'from', 'to'],
    coolEnd: ['end', 'begin'], coolOther: ['cup'], coolFrom: ['from'], coolRight: ['n'], coolBoth: ['a', 'x', 'b', 'y'] };
  const may = {}, plain = ['coolCaption', 'coolMinutes', 'coolRetry', 'coolPredYes', 'coolPredNo', 'coolTrial', 'coolAlone',
    'coolAloneFirst', 'coolAloneLater', 'coachReview', 'coolPredict', 'coolSame', 'coolExplainQ', 'coolNext', 'coolAnother'];
  for (const pair of Object.keys(PAIRS)) {
    vars[`coolSetup_${pair}`] = vars[`coolSetup_${pair}_young`] = ['start'];
    plain.push(`cool_${pair}_changed`, `cool_${pair}_plain`, `coolFaster_${pair}`);
  }
  for (const c of CLAIMS) { plain.push(`coolClaim_${c}`, `coolClaim_${c}_young`); may[`coolWhy_${c}`] = ['to']; }
  for (const lang of ['en', 'ka', 'ru']) {
    const dict = JSON.parse(read(`i18n/learn.${lang}.json`));
    for (const k of [...plain, ...Object.keys(vars), ...Object.keys(may)]) {
      assert.equal(typeof dict[k], 'string', `${lang} ${k}`);
      assert.ok(dict[k].trim().length > 1, `${lang} ${k}`);
      const used = new Set((dict[k].match(/\{\w+\}/g) || []).map((s) => s.slice(1, -1)));
      for (const name of used) assert.ok((vars[k] || may[k] || []).includes(name), `${lang} ${k} uses {${name}}`);
      for (const name of vars[k] || []) assert.ok(used.has(name), `${lang} ${k} lacks {${name}}`);
    }
  }
});
