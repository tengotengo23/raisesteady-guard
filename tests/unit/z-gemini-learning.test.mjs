import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exercise, homeworkPair, learningChoices, tilt } from '../../ext/ui/learn-data.js';
import { coolPair, transferPair } from '../../ext/ui/cooling.js';
import { lessonCase, SUBJECTS as thinkSubjects } from '../../ext/ui/think.js';

const loadDict = (lang) => JSON.parse(readFileSync(new URL(`../../ext/i18n/learn.${lang}.json`, import.meta.url), 'utf8'));

test('lever physics matches 2x2 left vs 1x{1..5} right and i18n transfer strings exist', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(tilt), [-1, -1, -1, 0, 1]);
  assert.equal(tilt(3), -1);
  assert.equal(tilt(4), 0);
  assert.equal(tilt(5), 1);

  const html = readFileSync(new URL('../../ext/pages/newtab.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="leverCloser"') && html.includes('data-step="-1"'));
  assert.ok(html.includes('id="leverFarther"') && html.includes('data-step="1"'));
  assert.ok(html.includes('data-door="handle"') && html.includes('data-door="middle"') && html.includes('data-door="hinge"'));
  assert.ok(html.includes('id="learnNotice"'));

  const keys = ['leverCloser', 'leverFarther', 'doorHandle', 'doorMiddle', 'doorHinge', 'doorRight', 'doorRetry', 'libraryOffline', 'libraryOfflineNote'];
  for (const lang of ['en', 'ka', 'ru']) {
    const dict = loadDict(lang);
    for (const k of keys) assert.ok(dict[k]?.trim(), `${lang} missing ${k}`);
  }
});

test('free guided math exercises and homeworkPair include targeted misconception keys across bands', () => {
  const bands = ['3-5', '6-8', '9-12', '13-15', '16-17'];
  const sampleWrong = {
    '3-5': [1, 'touch'],
    '6-8': [20, 'direction'],
    '9-12': [15, 'share'],
    '13-15': [9, 'inside'],
    '16-17': [27, 'inverse'],
  };
  const dicts = ['en', 'ka', 'ru'].map(loadDict);
  for (const band of bands) {
    const guided = exercise(band, false, 0);
    const solo = exercise(band, true, 0);
    assert.equal(typeof guided.mistake, 'function', `${band} guided needs mistake handler`);
    assert.equal(solo.mistake, undefined, `${band} solo remains unassisted`);
    const [wrongVal, wantKey] = sampleWrong[band];
    const key = guided.mistake(wrongVal);
    assert.equal(key, wantKey, `${band} wrong=${wrongVal}`);
    for (const d of dicts) assert.ok(d[key]?.trim(), `missing diagnosis key ${key}`);
  }

  const [step, problem, transfer] = homeworkPair(4, 3, 27);
  assert.equal(step.mistake(30), 'inverse');
  assert.equal(step.mistake(10), 'loose');
  assert.equal(problem.mistake(24), 'share');
  assert.equal(problem.mistake(2), 'substitute');
  assert.equal(problem.mistake(27 / 4), 'loose');
  assert.equal(transfer.mistake, undefined);
  assert.equal(transfer.hint, undefined);
});

test('gating and parent-option choices separate offline, parent-PIN, gated, and library destinations', () => {
  assert.deepEqual(learningChoices({ config: { ageBand: '9-12' }, bibleAllowed: true }).some(c => c.kind === 'bible'), true);
  assert.deepEqual(learningChoices({ config: { ageBand: '9-12' }, bibleAllowed: false }).some(c => c.kind === 'bible'), false);
  assert.deepEqual(learningChoices({ config: { ageBand: '6-8' }, bibleAllowed: true }).some(c => c.kind === 'bible'), false);
  assert.deepEqual(learningChoices({ config: { ageBand: '9-12' }, paused: true }), []);
  assert.deepEqual(learningChoices({ config: { ageBand: '9-12' }, bedtimeActive: true }), []);

  const libBlocked = learningChoices({ config: { ageBand: '9-12' }, libraryBlocked: true });
  assert.equal(libBlocked.some(c => !!c.href), false);
  assert.ok(libBlocked.some(c => c.kind === 'lever' && c.kind !== 'story'));

  for (const subj of thinkSubjects) {
    for (const band of ['6-8', '9-12']) {
      const c = lessonCase(subj, true, 0, band);
      assert.ok(c.questions.length >= 1);
      for (const q of c.questions) assert.ok(Array.isArray(q.options) && q.options.length === 3 && new Set(q.options).size === 3);
    }
  }
  assert.ok(coolPair('9-12', transferPair(1), 1));
});
