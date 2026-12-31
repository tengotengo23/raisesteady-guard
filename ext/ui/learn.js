import { setupStudy } from './study.js';
import { ask } from './page.js';
import { lesson, skills } from './tutor.js';
import { setupAudio } from './audiobook.js';
import { applyI18n } from './i18n.js';
import { setupThink } from './think.js';
import { setupSpeak } from './speak.js';
import { eraseSeen, seenExamples } from './seen.js';
import { LEVER_ALONE, exercise, homeworkPair, learningChoices, tilt } from './learn-data.js';
import { setupCooling } from './cooling.js';

const $ = id => document.getElementById(id);
const icons = {
  study:'M4 4h16v12H10l-5 4v-4H3V4h1ZM8 9h8M8 12h5',
  cool: 'M4 10h12v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM16 11h2a2 2 0 0 1 0 4h-2M8 3q1.5 1.5 0 3M12 3q1.5 1.5 0 3',
  audiobook: 'M3 15v-4a9 9 0 0 1 18 0v4M3 13h4v7H5a2 2 0 0 1-2-2zM21 13h-4v7h2a2 2 0 0 0 2-2zM10 10l5 3-5 3z',
  shop:  'M5 9h14l-1 11H6zM9 9V7a3 3 0 0 1 6 0v2',
  think: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3 11v1h6v-1a6 6 0 0 0-3-11z',
  lever: 'M2 11h20M8 19l4-7 4 7zM4 6h4v5H4zM16 6h4v5h-4z',
  math: 'M4 7h6M7 4v6M15 7h6M4 15l5 5M4 20l5-5M15 16h6M15 19h6',
  story: 'M3 16v-5a9 9 0 0 1 18 0v5M3 13h4v7H5a2 2 0 0 1-2-2zM21 13h-4v7h2a2 2 0 0 0 2-2z',
  game: 'M8 20H3v-7h2a2 2 0 0 0 0-4H3V4h6v1a2 2 0 0 0 4 0V4h6v5h1a2 2 0 0 1 0 4h-1v7h-6v-2a2.5 2.5 0 0 0-5 0z',
  quiz: 'M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0M8 12l3 3 5-6',
  bible: 'M12 7Q8 4 2 5v13q6-1 10 2 4-3 10-2V5q-6-1-10 2v13',
};

function syncCardOnline(link, item, t) {
  if (!item.href) return;
  const offline = navigator.onLine === false;
  link.dataset.offline = offline ? '1' : '0';
  const note = link.querySelector('small');
  if (note) note.textContent = offline ? t('libraryOfflineNote') : t(item.note, { n: item.minutes });
}

function card(t, item, open) {
  const link = document.createElement(item.href ? 'a' : 'button');
  link.className = 'learn-card';
  link.dataset.activity = item.kind;
  if (item.href) {
    link.href = item.href;
    link.rel = 'noreferrer';
    link.addEventListener('click', (e) => {
      if (navigator.onLine === false) {
        e.preventDefault();
        const notice = $('learnNotice');
        if (notice) { notice.textContent = t('libraryOffline'); notice.hidden = false; }
      }
    });
  } else {
    link.type = 'button';
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', () => open(item.kind));
  }
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(icon.namespaceURI, 'path');
  path.setAttribute('d', icons[item.kind]);
  icon.append(path);
  const type = document.createElement('span');
  type.textContent = t(item.kind + 'Label');
  const title = document.createElement('strong');
  title.textContent = t(item.title);
  const note = document.createElement('small');
  note.textContent = item.href ? t(item.note, { n: item.minutes }) : t(item.kind + 'Note');
  link.append(icon, type, title, note);
  syncCardOnline(link, item, t);
  return link;
}

function setupLever(t) {
  const slider = $('leverDistance');
  const beam = $('leverBeam');
  const buttons = $('lever').querySelectorAll('[data-predict]');
  const stepButtons = $('lever').querySelectorAll('[data-step]');
  const doorButtons = $('lever').querySelectorAll('[data-door]');
  const alone = $('leverAlone'), answer = $('leverAnswer'), feedback = $('leverFeedback');
  const seen = seenExamples();
  const problem = i => LEVER_ALONE[i % LEVER_ALONE.length];
  const name = i => 'lever:' + problem(i).join('x');
  let turn = 0, errors = 0, young = false;
  function newProblem() {
    const open = LEVER_ALONE.findIndex((_, i) => !seen.has(name(turn + i)));
    if (open > 0) turn += open;
    const [blocks, space] = problem(turn);
    errors = 0;
    $('leverAsk').textContent = t('leverAsk', { blocks, space });
    answer.value = feedback.textContent = '';
    answer.readOnly = false;
  }
  function place() {
    const n = slider.valueAsNumber;
    $('leverCount').textContent = n;
    $('leverBlock').setAttribute('x', 168 + 30 * n);
    $('leverDiagram').setAttribute('aria-label', t('diagram', { n }));
    $('leverCloser').disabled = n <= 1;
    $('leverFarther').disabled = n >= 5;
    beam.removeAttribute('class');
    for (const b of buttons) b.disabled = false;
    $('leverResult').textContent = '';
    $('leverTable').hidden = true;
    $('leverTry').hidden = true;
    $('leverDoorNote').hidden = true;
    $('leverDoorNote').textContent = '';
    for (const b of doorButtons) b.disabled = false;
    $('leverReal').hidden = true;
    $('leverReal').open = false;
  }
  slider.addEventListener('input', place);
  for (const b of stepButtons) b.addEventListener('click', () => {
    const next = Math.max(1, Math.min(5, slider.valueAsNumber + Number(b.dataset.step)));
    if (next === slider.valueAsNumber) return;
    slider.value = String(next);
    place();
  });
  for (const b of doorButtons) b.addEventListener('click', () => {
    const note = $('leverDoorNote');
    const right = b.dataset.door === 'handle';
    note.textContent = t(right ? 'doorRight' : 'doorRetry');
    note.hidden = false;
    if (right) for (const d of doorButtons) d.disabled = true;
  });
  for (const button of buttons) button.addEventListener('click', () => {
    const n = slider.valueAsNumber;
    const result = tilt(n);
    const side = result === 0 ? 'balance' : result < 0 ? 'left' : 'right';
    beam.setAttribute('class', side);
    const comparison = result === 0 ? '=' : result < 0 ? '>' : '<';
    const matched = Number(button.dataset.predict) === result;
    const sum = document.createElement('span');
    sum.className = 'lever-sum'; // the comparison stays on one line
    sum.textContent = '2 × 2 ' + comparison + ' 1 × ' + n;
    $('leverResult').replaceChildren(t(matched ? 'matched' : 'surprise') + ' ' + t(side) + ' · ', sum);
    $('leverDiagram').setAttribute('aria-label', t('diagram', { n }) + ' ' + t(side));
    $('leverRightSpaces').textContent = n;
    $('leverRightEffect').textContent = n;
    $('leverTable').hidden = false;
    if (!matched) $('leverHint').open = true; // a hint right after a mistake
    $('leverTry').hidden = false;
    $('leverReal').hidden = result !== 0;
    for (const b of buttons) b.disabled = true;
    if (alone.hidden && !young) { alone.hidden = false; newProblem(); } // multiplying is for ages 6 and up
    slider.focus();
  });
  alone.addEventListener('submit', (e) => {
    e.preventDefault();
    if (answer.readOnly) { turn++; newProblem(); answer.focus(); return; }
    if (!alone.checkValidity()) return;
    const [blocks, space] = problem(turn);
    if (Number(answer.value) !== blocks * space) {
      errors++;
      feedback.textContent = t('leverWrong', { blocks, space });
      answer.select();
      return;
    }
    const id = name(turn);
    feedback.textContent = t(errors ? 'th_later' : seen.has(id) ? 'th_seen' : 'th_first') + ' ' + t('leverNext');
    seen.add(id);
    answer.readOnly = true;
  });
  return band => {
    young = band === '3-5';
    slider.value = 3;
    $('leverHint').open = false;
    alone.hidden = true;
    place();
  };
}

function setupMath(t) {
  const field = $('mathAnswer'), hint = $('mathHint'), next = $('mathNext');
  const form = $('mathForm'), feedback = $('mathFeedback');
  const again = $('mathAgain'), support = $('mathSupport'), picture = $('coachPicture');
  let band, plan, skill, rounds, transfer, current, solo, review, errors, level, usedHelp;
  let variant = 0, generation = 0, pending = Promise.resolve();

  function record(event) {
    if (!plan) return;
    const data = { event, skill };
    pending = pending.then(() => ask('tutor', data));
  }
  function show(round, independent) {
    current = round;
    solo = independent;
    errors = level = 0;
    $('myTask').hidden = solo || !['9-12','13-15','16-17'].includes(band);
    $('myTask').open = false;
    again.hidden = next.hidden = support.hidden = picture.hidden = true;
    picture.textContent = '';
    field.value = feedback.textContent = '';
    form.hidden = false;
    hint.hidden = solo;
    $('coach').hidden = !plan;
    if (plan) $('coachPhase').textContent = t(review ? 'coachReview' : solo ? 'alone' : 'coach_'+plan.mode);
    $('mathStep').textContent = t(solo ? (review ? 'reviewNow' : 'alone') : round.instruction || 'practice');
    $('mathQuestion').textContent = round.question;
    field.setAttribute('aria-describedby', 'mathQuestion mathStep');
  }
  async function begin(age, enabled, task = null, chosen = null) {
    const token = ++generation;
    band = age;
    usedHelp = review = false;
    current = plan = null;
    skill = task ? 'groups' : chosen || skills[band];
    $('coach').hidden = form.hidden = hint.hidden = next.hidden = again.hidden = support.hidden = picture.hidden = true;
    field.value = feedback.textContent = $('mathQuestion').textContent = $('mathStep').textContent = '';
    if (enabled) {
      await pending;
      if (token !== generation) return;
      const p = await ask('tutor', { skill, event:'plan' });
      if (token !== generation) return;
      if (['steps','practice','stretch'].includes(p?.mode) && Number.isInteger(p.variant) && p.variant >= 1 && p.variant <= 96) {
        plan = p;
        if (p.skill === 'groups' && !task && ['13-15','16-17'].includes(band)) skill = p.skill;
        review = !task && p.review === true;
      }
    }
    if (plan) {
      ({rounds, solo:transfer} = lesson(skill,plan,task));
    } else if (task) {
      rounds = homeworkPair(...task);
      transfer = rounds.pop();
    } else {
      rounds = [exercise(band,false,variant)];
      transfer = exercise(band,true,variant);
    }
    show(review ? transfer : rounds.shift(), review);
    if ($('lesson').open) field.focus();
  }
  $('taskForm').addEventListener('submit', e => {
    e.preventDefault();
    const task = ['factor','addend','total'].map(id => Number($(id).value));
    if (!homeworkPair(...task)) { $('taskError').textContent = t('wholeOnly'); return; }
    $('taskError').textContent = '';
    begin(band,!!plan,task);
  });
  function explain(text) {
    usedHelp = true;
    if (plan && current.picture) {
      picture.textContent = current.picture;
      picture.hidden = false;
    }
    feedback.textContent = text;
  }
  hint.addEventListener('click', () => {
    if (!current || solo || level >= 2) return;
    explain(t(current.hint + ++level));
    hint.hidden = level === 2;
    field.focus();
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (!current || !form.checkValidity() || form.hidden) return;
    const value = Number(field.value), fits = current.check(value);
    if (solo && !errors) record(review ? (fits ? 'reviewFirst' : 'reviewRetry') : (fits ? 'first' : 'retry'));
    if (fits) {
      if (!solo && rounds.length) { show(rounds.shift(),false); field.focus(); return; }
      if (!solo) record(usedHelp ? 'hinted' : 'guided');
      feedback.textContent = t(solo ? (plan ? 'reflect' : 'explain') : 'solved');
      form.hidden = support.hidden = true;
      next.hidden = solo;
      again.hidden = !solo;
      (solo ? again : next).focus();
    } else {
      errors++;
      if (!solo && current.mistake) {
        if (plan) explain(t(current.mistake(value)));
        else feedback.textContent = t(current.mistake(value)) + (level ? ' ' + t(current.hint + level) : '');
      } else feedback.textContent = t('retry') + (level ? ' ' + t(current.hint + level) : '');
      support.hidden = !solo || !plan;
      field.select();
    }
  });
  next.addEventListener('click', () => { show(transfer,true); field.focus(); });
  function reset(age,enabled,chosen) {
    $('taskForm').reset();
    $('taskError').textContent = '';
    begin(age,enabled,null,chosen);
  }
  for (const button of [again,support]) button.addEventListener('click', () => {
    variant++;
    reset(band,!!plan,plan ? skill : null);
  });
  $('lesson').addEventListener('close', () => {
    generation++;
    rounds = current = plan = transfer = null;
    $('taskForm').reset();
    $('mathQuestion').textContent = picture.textContent = field.value = '';
  });
  return reset;
}

export function setupLearning(t) {
  const shelf = $('learn'), dialog = $('lesson');
  applyI18n(t, shelf);
  const startStudy = setupStudy(t,dialog, async ()=>{
    const r=await fetch(new URL('../data/topics.json',import.meta.url));
    if(!r.ok)throw Error('Study topics unavailable');
    return r.json();
  });
  const resetLever = setupLever(t), resetMath = setupMath(t), openBook = setupAudio(t), resetCool = setupCooling(t, ask), openThink = setupThink(t, ask);
  const speak = setupSpeak(t, t.lang);
  let current, activeState, inUse = false, currentLinks = [];
  const syncNetwork = () => {
    for (const { link, item } of currentLinks) syncCardOnline(link, item, t);
    const notice = $('learnNotice');
    if (notice && navigator.onLine !== false) { notice.hidden = true; notice.textContent = ''; }
  };
  window.addEventListener('online', syncNetwork);
  window.addEventListener('offline', syncNetwork);
  dialog.addEventListener('close', () => { inUse = false; });
  return state => {
    activeState=state;
    eraseSeen(state?.lessonsErased);
    const items = learningChoices(state);
    const band = state?.config?.ageBand;
    if(state?.study && items.length && !state.timeOver) items.unshift({kind:'study',title:'study'});
    const key = band + '/' + state?.study?.version + '/' + !!state?.study?.online + '/' + !!state?.tutor + '/' + items.map(item => item.kind).join('/');
    if (key === current) return; // A clock refresh must not reset a child's work.
    current = key;
    if (dialog.open) dialog.close();
    shelf.hidden = items.length === 0;
    function open(kind) {
      if (dialog.open) return;
      // The browser reports a closed lesson a moment later, and each lesson clears itself then: wait for that first.
      if (inUse) { dialog.addEventListener('close', () => { if (key === current) open(kind); }, { once: true }); return; }
      inUse = true;
      for (const panel of dialog.querySelectorAll('section')) panel.hidden = panel.id !== (kind === 'shop' ? 'think' : kind);
      $('lessonTitle').textContent = t(kind);
      if (kind === 'study') startStudy(activeState);
      if (kind === 'lever') resetLever(band);
      if (kind === 'math') resetMath(band, state.tutor === true);
      if (kind === 'cool') resetCool(band, state.tutor === true);
      if (kind === 'shop' || kind === 'think') openThink(kind, state.tutor === true, band);
      // The child sees what the family sees; the maths lesson says it in its own panel.
      $('lessonPrivacy').hidden = !(state.tutor === true && ['cool', 'shop', 'think'].includes(kind));
      speak(['lever', 'math', 'cool', 'shop', 'think'].includes(kind) ? dialog.querySelector('section:not([hidden])') : null);
      dialog.showModal();
      if (kind === 'audiobook') openBook();
    }
    const cards = items.map(item => card(t, item, open));
    currentLinks = items.map((item, i) => ({ item, link: cards[i] })).filter(({ item }) => !!item.href);
    const notice = $('learnNotice');
    if (notice && navigator.onLine !== false) { notice.hidden = true; notice.textContent = ''; }
    $('learnCards').replaceChildren(...cards);
  };
}
