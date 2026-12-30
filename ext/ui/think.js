// Practical choices and short subject lessons. Every case follows one path: try, get a hint aimed at that
// mistake, give the reason, then a different case alone and without hints. All people, places and prices are
// made up. Only the skill name and the outcome leave the page, and only with the parent's learning coach on.
import { seenExamples } from './seen.js';

export const SUBJECTS = ['reading', 'writing', 'history', 'geography'];

// Apples: a small bag of n1 for p1 coins, a big bag of n2 for p2 coins, and `need` apples eaten in time.
// In the guided case two small bags cost the same as the big one: a comparison a young child can draw.
export const GUIDED_BAG = { n1: 4, p1: 3, n2: 10, p2: 6, need: 4 };
// Alone, the numbers grow with age and the better buy changes from case to case, so "the big one" or "the cheap
// one" is never a rule that works every time.
const bags = (...rows) => rows.map(([n1, p1, n2, p2, need]) => ({ n1, p1, n2, p2, need }));
const TEEN = bags([12, 15, 30, 36, 20], [8, 10, 18, 23, 17], [15, 18, 40, 48, 25], [9, 12, 24, 30, 20]);
export const BAGS = {
  '6-8': bags([3, 2, 8, 4, 2], [5, 4, 9, 8, 4], [2, 3, 6, 5, 4], [4, 5, 8, 10, 3]),
  '9-12': bags([4, 4, 6, 7, 5], [6, 9, 10, 14, 6], [4, 6, 10, 15, 7], [5, 7, 12, 13, 8]),
  '13-15': TEEN,
  '16-17': TEEN,
};

// The first option of every question is the right one; the page changes the order shown.
const least = (small, big) => (small < big ? 'small' : big < small ? 'big' : 'same');
function bagQuestions({ n1, p1, n2, p2, need }, hints) {
  const vars = { n1, p1, n2, p2, need, two: n1 * 2, half: n2 / 2 };
  const q = (id, options) => ({
    story: 'th_shop_s', ask: `th_shop_${id}_q`, vars,
    options: options.map((o) => `th_shop_${id}_${o}`),
    why: hints ? options.map((o, i) => (i ? `th_shop_${id}_w${o}` : null)) : null,
  });
  const pick = (id, right) => q(id, [right, ...['big', 'small', 'same'].filter((o) => o !== right)]);
  const list = [
    pick('unit', least(p1 * n2, p2 * n1)), // the price of one apple, compared without fractions
    pick('today', least(Math.ceil(need / n1) * p1, Math.ceil(need / n2) * p2)),
  ];
  return hints ? [...list, q('share', ['more', 'dearer', 'less'])] : list;
}

function textQuestion(prefix, hints, story = prefix) {
  return {
    story: story + '_s', ask: prefix + '_q', vars: {},
    options: ['a', 'b', 'c'].map((o) => `${prefix}_${o}`),
    why: hints ? [null, prefix + '_wb', prefix + '_wc'] : null,
  };
}

export const CASES = 4; // different "alone" cases per skill

// The id names the example, never its answer. The numbers name a shop case, so it stays the same case at any age.
export function lessonCase(skill, alone, index = 0, band = '9-12') {
  if (skill === 'shop') {
    if (!alone) {
      const reason = textQuestion('th_shop_why', true);
      reason.story = null;
      return { id: 'shop:0', questions: [...bagQuestions(GUIDED_BAG, true), reason] };
    }
    const bag = (BAGS[band] || BAGS['9-12'])[index % CASES];
    return { id: 'shop:' + Object.values(bag).join('/'), questions: bagQuestions(bag, false) };
  }
  if (!SUBJECTS.includes(skill)) return null;
  const root = `th_${skill}`;
  if (!alone) {
    return { id: `${skill}:0`, questions: [textQuestion(root + '_g', true), textQuestion(root + '_gwhy', true, root + '_g')] };
  }
  const i = 1 + index % CASES;
  return { id: `${skill}:${i}`, questions: [textQuestion(`${root}_${i}`, false)] };
}

export function setupThink(t, ask) {
  const $ = (id) => document.getElementById(id);
  const seen = seenExamples();
  let skill, band, plan, current, step, alone, review, hinted, errors, repeat, variant = 0, generation = 0, pending = Promise.resolve();

  const record = (event) => {
    if (!plan) return;
    const data = { skill, event };
    pending = pending.then(() => ask('tutor', data));
  };

  function showQuestion() {
    const q = current.questions[step];
    $('thinkStory').textContent = q.story ? t(q.story, q.vars) : '';
    $('thinkStory').hidden = !q.story;
    $('thinkQuestion').textContent = t(q.ask, q.vars);
    $('thinkFeedback').textContent = '';
    $('thinkNext').hidden = true;
    const shift = Math.floor(Math.random() * q.options.length); // the place of the right answer says nothing
    const order = q.options.map((_, i) => (i + shift) % q.options.length);
    $('thinkOptions').replaceChildren(...order.map((i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'kg-btn kg-ghost';
      button.textContent = t(q.options[i], q.vars);
      button.dataset.right = i === 0 ? '1' : '';
      button.addEventListener('click', () => choose(q, i, button));
      return button;
    }));
  }

  function choose(q, i, button) {
    if (!current || button.getAttribute('aria-disabled') === 'true') return;
    if (i !== 0) {
      errors++;
      if (alone) {
        if (errors === 1) record(review ? 'reviewRetry' : 'retry');
      } else hinted = true;
      button.setAttribute('aria-disabled', 'true');
      $('thinkFeedback').textContent = q.why ? t(q.why[i], q.vars) : t('th_again');
      return;
    }
    for (const b of $('thinkOptions').querySelectorAll('button')) b.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-pressed', 'true');
    if (step + 1 < current.questions.length) {
      $('thinkFeedback').textContent = t('th_yes');
      $('thinkNext').textContent = t('th_next');
    } else if (!alone) {
      record(hinted ? 'hinted' : 'guided');
      $('thinkFeedback').textContent = t('th_done');
      $('thinkNext').textContent = t('th_alone');
    } else {
      if (!errors) record(repeat ? (review ? 'reviewRetry' : 'retry') : review ? 'reviewFirst' : 'first');
      $('thinkFeedback').textContent = t(errors ? 'th_later' : repeat ? 'th_seen' : 'th_first') + ' ' + t('th_say');
      $('thinkNext').textContent = t('th_another');
      seen.add(current.id);
    }
    $('thinkNext').hidden = false;
    $('thinkNext').focus();
  }

  // A case alone that this profile has not solved yet, starting from today's number.
  function freshIndex() {
    for (let k = 0; k < CASES; k++) if (!seen.has(lessonCase(skill, true, variant + k, band).id)) return variant + k;
    return variant;
  }

  function start(solo) {
    alone = solo;
    step = errors = 0;
    hinted = false;
    current = lessonCase(skill, solo, solo ? freshIndex() : 0, band);
    repeat = seen.has(current.id);
    $('thinkPhase').textContent = solo ? t(review ? 'coachReview' : 'th_phase') : '';
    $('thinkPhase').hidden = !solo;
    showQuestion();
  }

  async function open(name, enabled) {
    const token = ++generation;
    skill = name;
    plan = null;
    review = false;
    for (const b of $('thinkSubjects').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.subject === name));
    start(false);
    if (!enabled) return;
    await pending;
    const p = await ask('tutor', { skill, event: 'plan' });
    if (token !== generation) return;
    if (p?.skill !== skill || !Number.isInteger(p.variant) || p.variant < 1 || p.variant > 96) return;
    plan = p;
    if (step || errors || $('thinkFeedback').textContent) return; // The child has begun: leave the case alone.
    variant = p.variant;
    review = p.review === true;
    start(review);
  }

  $('thinkNext').addEventListener('click', () => {
    if (step + 1 < current.questions.length) { step++; showQuestion(); }
    else {
      if (alone) { variant++; review = false; }
      start(true);
    }
    $('thinkOptions').querySelector('button').focus();
  });
  let enabledNow = false;
  for (const name of SUBJECTS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'kg-btn kg-ghost';
    button.dataset.subject = name;
    button.textContent = t('study_' + name);
    button.addEventListener('click', () => open(name, enabledNow));
    $('thinkSubjects').append(button);
  }
  $('lesson').addEventListener('close', () => { generation++; current = null; plan = null; });

  return (kind, enabled, age) => {
    enabledNow = enabled;
    band = age;
    $('thinkSubjects').hidden = kind === 'shop';
    return open(kind === 'shop' ? 'shop' : SUBJECTS[0], enabled);
  };
}
