// "Which cup cools faster?" (P2-416): an offline science lesson on the new-tab shelf, ages 6 and up.
// The numbers are made-up example measurements from a simple cooling rule. Nothing here tells a child to heat,
// pour or touch anything. Two identical cups start at the same temperature and only one thing differs. The
// child predicts, reads the table, works out how much a cup cooled and picks what the comparison supports; then
// a different pair follows, alone and without hints. Only the skill name and the outcome leave the page, and only
// when the parent has turned on the learning coach (the same path as the maths lesson).

import { seenExamples } from './seen.js';

const ROOM = 20;
// Each rate was checked against every table: the right answer never equals a likely wrong reading.
const RATES = [0.03, 0.033, 0.036, 0.0275, 0.039];
// What differs in each pair, and whether that cup cools more slowly (-1) or faster (1) than the plain one.
export const PAIRS = { lid: -1, scarf: -1, fan: 1, tray: 1 };
const LEVEL = {
  '6-8': { start: 40, mins: [0, 10, 20], from: 0, to: 20, young: true },
  '9-12': { start: 60, mins: [0, 5, 10, 15, 20], from: 0, to: 20 },
  '13-15': { start: 60, mins: [0, 5, 10, 15, 20], from: 5, to: 15, trial: true },
  '16-17': { start: 60, mins: [0, 5, 10, 15, 20], from: 5, to: 15, trial: true },
};
export const coolBands = Object.keys(LEVEL);
export const CLAIMS = ['stop', 'right', 'all'];
export const transferPair = (variant) => ['scarf', 'fan', 'tray'][variant % 3];

// One comparison. The child works out how much the "asked" cup cooled: the open cup for the lid, else the cup
// that differs. Older children read a stretch in the middle of the table instead of start to end.
export function coolPair(band, pair, variant = 0) {
  const level = LEVEL[band];
  if (!level || !Object.hasOwn(PAIRS, pair) || !Number.isInteger(variant) || variant < 0) return null;
  // The rate steps separately from the pair (variant % 3), so the same pair comes back with new numbers.
  const k = RATES[Math.floor(variant / 3) % RATES.length];
  const at = (rate) => level.mins.map((m) => Math.round(ROOM + (level.start - ROOM) * Math.exp(-rate * m)));
  const changed = at(PAIRS[pair] < 0 ? k * 0.4 : k * 1.7), plain = at(k);
  const asked = pair === 'lid' ? 'plain' : 'changed';
  const [from, to] = level.from && variant % 2 ? [10, 20] : [level.from, level.to];
  const i = level.mins.indexOf(from), j = level.mins.indexOf(to);
  const mine = asked === 'plain' ? plain : changed, theirs = asked === 'plain' ? changed : plain;
  return {
    pair, start: level.start, mins: level.mins, changed, plain, asked, from, to,
    begin: mine[i], end: mine[j], answer: mine[i] - mine[j], other: theirs[i] - theirs[j],
    faster: PAIRS[pair] < 0 ? 'plain' : 'changed', young: !!level.young, trial: !!level.trial,
  };
}

// The name kept for a solved comparison: what differs, the start, the stretch asked about and the numbers' row.
// It holds no answer, and it is the same at every age that meets the same table and question.
export const coolName = (q, variant) => ['cool', q.pair, q.start, q.from, Math.floor(variant / 3) % RATES.length].join();

// What a wrong number most likely means: the temperature the cup ended at, read as how much it fell ("end"); the
// other cup's fall ("other"); or, for a stretch that starts after minute 0, the fall counted from the start
// ("from"). Anything else: "".
export function coolMistake(q, value) {
  if (value === q.end) return 'end';
  if (value === q.other) return 'other';
  if (q.from !== q.mins[0] && value === q.start - q.end) return 'from';
  return '';
}

export function setupCooling(t, ask) {
  const $ = (id) => document.getElementById(id);
  const form = $('coolForm'), field = $('coolAnswer'), hint = $('coolHint'), feedback = $('coolFeedback');
  const predict = $('coolPredict'), claims = $('coolClaims'), next = $('coolNext'), again = $('coolAgain');
  let band, plan, q, alone, review, guess, hinted, errors, repeat, variant = 0, generation = 0, pending = Promise.resolve();
  // Numbers already solved in this browser profile: solving them again is a remembered answer (P2-416).
  const solved = seenExamples();
  const key = () => coolName(q, variant);

  const record = (event) => { if (plan) pending = pending.then(() => ask('tutor', { skill: 'cooling', event })); };
  const name = (which) => t(`cool_${q.pair}_${which}`);
  const young = (key) => (q.young ? key + '_young' : key);

  function chart() {
    const svg = $('coolChart');
    const x = (m) => 34 + (m / q.mins[q.mins.length - 1]) * 270;
    const y = (c) => 120 - ((c - ROOM) / (q.start - ROOM)) * 100;
    const line = (values) => values.map((c, i) => `${x(q.mins[i]).toFixed(1)},${y(c).toFixed(1)}`).join(' ');
    svg.querySelector('[data-line="changed"]').setAttribute('points', line(q.changed));
    svg.querySelector('[data-line="plain"]').setAttribute('points', line(q.plain));
    $('coolKeyChanged').textContent = name('changed');
    $('coolKeyPlain').textContent = name('plain');
  }
  function table() {
    $('coolCaption').textContent = t('coolCaption');
    $('coolColMin').textContent = t('coolMinutes');
    $('coolColChanged').textContent = name('changed');
    $('coolColPlain').textContent = name('plain');
    $('coolRows').replaceChildren(...q.mins.map((m, i) => {
      const row = document.createElement('tr');
      const head = document.createElement('th');
      head.scope = 'row';
      head.textContent = m;
      const a = document.createElement('td'), b = document.createElement('td');
      a.textContent = q.changed[i] + ' °C';
      b.textContent = q.plain[i] + ' °C';
      row.append(head, a, b);
      return row;
    }));
  }
  function show(pair, solo) {
    q = coolPair(band, pair, variant);
    repeat = solved.has(key());
    alone = solo;
    guess = '';
    hinted = false;
    errors = 0;
    $('coolPhase').textContent = solo ? t(review ? 'coachReview' : 'coolAlone') : '';
    $('coolPhase').hidden = !solo;
    $('coolSetup').textContent = t(young('coolSetup_' + q.pair), { start: q.start });
    for (const b of predict.querySelectorAll('button')) b.disabled = false;
    $('coolPredChanged').textContent = name('changed');
    $('coolPredPlain').textContent = name('plain');
    // The right statement is not always in the same place.
    const box = claims.querySelector('.cool-claims');
    box.append(...CLAIMS.map((_, i) => box.querySelector(`[data-claim="${CLAIMS[(i + variant) % 3]}"]`)));
    for (const b of box.querySelectorAll('button')) b.textContent = t(young('coolClaim_' + b.dataset.claim));
    $('coolData').hidden = form.hidden = claims.hidden = next.hidden = again.hidden = true;
    field.value = feedback.textContent = '';
    hint.hidden = solo;
  }
  for (const button of predict.querySelectorAll('button')) button.addEventListener('click', () => {
    if (!q || guess) return;
    guess = button.dataset.coolPredict;
    for (const b of predict.querySelectorAll('button')) b.disabled = true;
    table();
    chart();
    $('coolQuestion').textContent = t(young('coolAsk'), { cup: name(q.asked), from: q.from, to: q.to });
    $('coolData').hidden = form.hidden = false;
    field.focus();
  });
  hint.addEventListener('click', () => {
    if (!q || alone || form.hidden) return;
    hinted = true;
    feedback.textContent = t('coolHint', { cup: name(q.asked), from: q.from, to: q.to });
    field.focus();
  });
  function outcome() {
    const changed = q.asked === 'changed' ? q.answer : q.other, plain = q.asked === 'plain' ? q.answer : q.other;
    return [t('coolBoth', { a: name('changed'), x: changed, b: name('plain'), y: plain }),
      t('coolFaster_' + q.pair), t(guess === q.faster ? 'coolPredYes' : 'coolPredNo')].join(' ');
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!q || form.hidden || !form.checkValidity()) return;
    const value = Number(field.value), right = value === q.answer;
    // Only the first answer to a pair done alone counts, so a second try never shows as solved alone.
    // Numbers solved before in this tab count as practice too (P2-416).
    const first = right && !repeat;
    if (alone && !errors) record(review ? (first ? 'reviewFirst' : 'reviewRetry') : (first ? 'first' : 'retry'));
    if (!right) {
      errors++;
      const mistake = alone ? '' : coolMistake(q, value);
      if (mistake) hinted = true;
      feedback.textContent = mistake === 'end' ? t('coolEnd', { end: q.end, begin: q.begin })
        : mistake === 'other' ? t('coolOther', { cup: name(q.asked) })
          : mistake === 'from' ? t('coolFrom', { from: q.from }) : t('coolRetry');
      field.select();
      return;
    }
    form.hidden = true;
    solved.add(key());
    feedback.textContent = t('coolRight', { n: q.answer }) + ' ' + outcome();
    if (alone) {
      if (errors || !repeat) feedback.textContent += ' ' + t(errors ? 'coolAloneLater' : 'coolAloneFirst');
      again.hidden = false;
      again.focus();
      return;
    }
    claims.hidden = false;
    claims.querySelector('button').focus();
  });
  for (const button of claims.querySelectorAll('button')) button.addEventListener('click', () => {
    if (!q || alone || claims.hidden) return;
    const claim = button.dataset.claim;
    feedback.textContent = t('coolWhy_' + claim, { to: q.mins[q.mins.length - 1] })
      + (claim === 'right' && q.trial ? ' ' + t('coolTrial') : '');
    if (claim !== 'right') { hinted = true; return; }
    claims.hidden = true;
    record(hinted ? 'hinted' : 'guided');
    next.hidden = false;
    next.focus();
  });
  next.addEventListener('click', () => { show(transferPair(variant), true); predict.querySelector('button').focus(); });
  again.addEventListener('click', () => {
    variant++;
    review = false;
    show(transferPair(variant), true);
    predict.querySelector('button').focus();
  });
  $('lesson').addEventListener('close', () => { generation++; q = null; plan = null; });

  // Opens the lesson. With the learning coach on, the agent's plan chooses the numbers for today and, a day after
  // practice, starts with a pair alone ("Back to an earlier idea"). Without it, everything stays in this tab.
  return async (age, enabled) => {
    const token = ++generation;
    band = coolBands.includes(age) ? age : '9-12';
    plan = null;
    review = false;
    show('lid', false);
    if (!enabled) return;
    await pending;
    const p = await ask('tutor', { skill: 'cooling', event: 'plan' });
    if (token !== generation) return;
    if (p?.skill !== 'cooling' || !['steps', 'practice', 'stretch'].includes(p.mode) || !Number.isInteger(p.variant) || p.variant < 1 || p.variant > 96) return;
    plan = p;
    if (guess !== '') return; // The child has already begun: never swap the numbers under them.
    variant = p.variant;
    review = p.review === true;
    show(review ? transferPair(variant) : 'lid', review);
  };
}
