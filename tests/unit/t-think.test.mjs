// The lessons "Which bag should we buy?" and "Think it through", and the examples a profile has solved (P2-418).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BAGS, CASES, SUBJECTS, lessonCase } from '../../ext/ui/think.js';
import { LEVER_ALONE, tilt } from '../../ext/ui/learn-data.js';
import { coolName, coolPair, transferPair } from '../../ext/ui/cooling.js';
import { eraseSeen, seenExamples } from '../../ext/ui/seen.js';
import { localVoice } from '../../ext/ui/speak.js';

const read = (path) => readFileSync(new URL('../../ext/' + path, import.meta.url), 'utf8');
const dict = Object.fromEntries(['en', 'ka', 'ru'].map((l) => [l, JSON.parse(read(`i18n/learn.${l}.json`))]));
const AGES = ['6-8', '9-12', '13-15', '16-17'];
const turns = Array.from({ length: CASES }, (_, i) => i);
const marks = (s) => (s.match(/\{\w+\}/g) || []).sort().join();

test('every case has its text in three languages, three different answers and no unfilled gap', () => {
  const lessons = [...AGES.map((band) => ['shop', band]), ...SUBJECTS.map((skill) => [skill, '9-12'])];
  for (const [skill, band] of lessons) {
    for (const [alone, index] of [[false, 0], ...turns.map((i) => [true, i])]) {
      const c = lessonCase(skill, alone, index, band);
      assert.ok(c.questions.length, c.id);
      for (const q of c.questions) {
        const keys = [q.story, q.ask, ...q.options, ...(q.why || [])].filter(Boolean);
        for (const lang of ['en', 'ka', 'ru']) {
          for (const key of keys) {
            const text = dict[lang][key];
            assert.ok(text, `${lang} ${key}`);
            for (const mark of text.match(/\{\w+\}/g) || []) {
              assert.ok(Number.isInteger(q.vars[mark.slice(1, -1)]), `${lang} ${c.id} ${key} ${mark}`); // filled, and never half an apple
            }
          }
          assert.equal(new Set(q.options.map((k) => dict[lang][k])).size, 3, `${lang} ${q.ask}`);
        }
        // Hints only while practising: the case alone gets none.
        assert.equal(!!q.why, !alone, q.ask);
        if (!alone) assert.ok(q.why[0] === null && q.why[1] && q.why[2], q.ask);
      }
    }
    assert.equal(new Set(turns.map((i) => lessonCase(skill, true, i, band).id)).size, CASES);
  }
  for (const key of Object.keys(dict.en).filter((k) => k.startsWith('th_') || k.startsWith('lever'))) {
    for (const lang of ['ka', 'ru']) assert.equal(typeof dict[lang][key], 'string', `${lang} ${key}`);
  }
  assert.equal(lessonCase('unknown', false), null);
});

// The right answers worked out again by shopping, not by the lesson's own formula.
const bagsNeeded = (size, price, need) => { let have = 0, paid = 0; while (have < need) { have += size; paid += price; } return paid; };
const applesFor = (size, price, money) => { let have = 0; for (let paid = price; paid <= money; paid += price) have += size; return have; };
const better = (small, big) => (Math.abs(small - big) < 1e-9 ? 'same' : small > big ? 'small' : 'big');
const kind = (key) => key.split('_').pop();

test('the guided shop case is the one in the story: 4 apples for 3, 10 for 6, and 4 are needed', () => {
  const [unit, today, share] = lessonCase('shop', false).questions;
  assert.deepEqual(unit.vars, { n1: 4, p1: 3, n2: 10, p2: 6, need: 4, two: 8, half: 5 });
  assert.deepEqual([unit, today, share].map((q) => kind(q.options[0])), ['big', 'small', 'more']);
  assert.equal(bagsNeeded(4, 3, 8), 6); // two small bags cost one big bag, and give two apples fewer
});

test('shop cases alone: every right answer holds when worked out again, and no one habit always wins', () => {
  assert.deepEqual(Object.keys(BAGS), AGES);
  for (const band of AGES) {
    assert.equal(BAGS[band].length, CASES);
    const units = new Set(), todays = new Set();
    for (const i of turns) {
      const { id, questions } = lessonCase('shop', true, i, band);
      const [unit, today] = questions;
      const { n1, p1, n2, p2, need } = unit.vars;
      assert.equal(questions.length, 2, id);
      assert.ok(n1 < n2 && p1 < p2 && need >= 1 && need <= n2, id);
      // For the same money, the better price per apple gives more apples.
      assert.equal(kind(unit.options[0]), better(applesFor(n1, p1, p1 * p2), applesFor(n2, p2, p1 * p2)), id);
      // For tonight, the better buy is the one that leaves more money in the purse.
      assert.equal(kind(today.options[0]), better(-bagsNeeded(n1, p1, need), -bagsNeeded(n2, p2, need)), id);
      units.add(kind(unit.options[0]));
      todays.add(kind(today.options[0]));
    }
    assert.deepEqual([...units].sort(), ['big', 'same', 'small'], band);
    assert.ok(todays.has('small') && todays.has('big'), band);
  }
});

test('the right answer cannot be picked by its length: in half the cases alone or more, another one is longer', () => {
  const length = (lang, key, vars) => dict[lang][key].replace(/\{(\w+)\}/g, (m, k) => vars[k]).length;
  for (const lang of ['en', 'ka', 'ru']) for (const skill of SUBJECTS) {
    const beaten = turns.filter((i) => lessonCase(skill, true, i).questions.every((q) => {
      const [right, ...others] = q.options.map((key) => length(lang, key, q.vars));
      return Math.max(...others) >= right;
    }));
    assert.ok(beaten.length >= 2, `${lang} ${skill}: ${beaten.length} of ${CASES}`);
  }
});

test('the lever problems alone: only the turning effect gives the answer, and the field accepts it', () => {
  const field = read('pages/newtab.html').match(/<input[^>]*id="leverAnswer"[^>]*>/)[0];
  const pattern = new RegExp(`^(?:${field.match(/pattern="([^"]+)"/)[1]})$`), room = Number(field.match(/maxlength="(\d+)"/)[1]);
  const answers = LEVER_ALONE.map(([blocks, space]) => {
    const answer = blocks * space;
    assert.ok(answer >= 1 && answer <= 12);
    assert.ok(![blocks, space, blocks + space].includes(answer), `${blocks} × ${space}`);
    assert.ok(pattern.test(String(answer)) && String(answer).length <= room, `${answer} fits the field`);
    return answer;
  });
  assert.equal(new Set(answers).size, LEVER_ALONE.length);
  assert.deepEqual([1, 2, 3, 4, 5].map(tilt), [-1, -1, -1, 0, 1]);
});

test('a later day does not bring back the same cooling table (the variant moves by 7, 9 or 11)', () => {
  const table = (band, v) => JSON.stringify(coolPair(band, transferPair(v), v));
  for (const band of AGES) {
    for (let v = 1; v < 96; v++) for (const step of [7, 9, 11]) assert.notEqual(table(band, v), table(band, v + step), `${band} ${v} +${step}`);
    assert.ok(new Set(Array.from({ length: 30 }, (_, v) => table(band, v))).size >= 15, band);
  }
});

test('the kept name of a solved example stands for one example, at every age, and never says the answer', () => {
  const meaning = new Map(), names = new Map();
  for (const band of AGES) {
    for (let v = 0; v <= 96; v++) {
      const q = coolPair(band, transferPair(v), v), name = coolName(q, v);
      const example = JSON.stringify([q.pair, q.mins, q.changed, q.plain, q.from, q.to]);
      assert.equal(meaning.get(name) ?? example, example, `${band} ${v} ${name}`);
      assert.equal(names.get(example) ?? name, name, `${band} ${v} ${name}`);
      meaning.set(name, example);
      names.set(example, name);
    }
    // A shop case is named by its five numbers, a subject case by the subject and its place in the list.
    for (const skill of ['shop', ...SUBJECTS]) for (const i of turns) {
      assert.match(lessonCase(skill, true, i, band).id, skill === 'shop' ? /^shop:\d+(\/\d+){4}$/ : new RegExp(`^${skill}:\\d$`));
    }
  }
});

test('solved examples survive a new page, stay short, and work when storage is refused', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  seenExamples().add('shop:1');
  assert.ok(seenExamples().has('shop:1'));
  assert.ok(!seenExamples().has('shop:2'));
  const list = seenExamples();
  for (let i = 0; i < 250; i++) list.add('x:' + i);
  assert.equal(JSON.parse(store.get('kg.learn.seen')).length, 200);
  store.clear(); // the browser's data erased
  assert.ok(!seenExamples().has('shop:1'));
  globalThis.localStorage = { getItem() { throw new Error('refused'); }, setItem() { throw new Error('refused'); } };
  const here = seenExamples();
  here.add('a');
  assert.ok(here.has('a'));
  delete globalThis.localStorage;
});

test('the parent\'s "Turn off and erase progress" clears the list once, also in a browser that stores nothing', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const list = seenExamples();
  list.add('a');
  for (const none of [0, undefined, null, -5, 1.5, '1766620800']) eraseSeen(none); // no erasure yet, or no agent
  assert.ok(list.has('a'));
  eraseSeen(1766620800);
  assert.ok(!list.has('a') && !store.has('kg.learn.seen'));
  list.add('b');
  eraseSeen(1766620800); // the same moment comes with every refresh
  assert.ok(list.has('b'));
  eraseSeen(1766707200);
  assert.ok(!list.has('b'));
  const refuse = () => { throw new Error('refused'); };
  globalThis.localStorage = { getItem: refuse, setItem: refuse, removeItem: refuse };
  list.add('c');
  assert.ok(list.has('c'));
  eraseSeen(1766793600);
  assert.ok(!list.has('c'));
  list.add('d');
  eraseSeen(1766793600);
  assert.ok(list.has('d')); // once here too: a refresh every 30 seconds must not forget what was just solved
  delete globalThis.localStorage;
});

test('read aloud only ever uses a voice installed on the device', () => {
  const voices = [{ lang: 'ru-RU', localService: false }, { lang: 'en_GB', localService: true }];
  assert.equal(localVoice(voices, 'en'), voices[1]);
  assert.equal(localVoice(voices, 'ru'), null);
  assert.equal(localVoice(voices, 'ka'), null);
});
