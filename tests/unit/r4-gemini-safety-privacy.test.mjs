import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { triage, safeQuestion } from '../../ext/ui/study-policy.js';
import { isUrgentSearch, isHelpSearch, isPersonalSearch } from '../../ext/background/help-search.js';
import { searchDecision, privateAttempt, reportableSearch, HELP_MARK } from '../../ext/background/searches.js';
import { searchSummary, emptyUsage, takeReport } from '../../ext/background/usage.js';

let studyResponder = async () => null;
const prevBrowser = globalThis.browser;
globalThis.browser = { runtime: { sendMessage: (m) => studyResponder(m) } };
const { setupStudy } = await import('../../ext/ui/study.js');

const dicts = Object.fromEntries(['en', 'ka', 'ru'].map((l) => [
  l,
  JSON.parse(readFileSync(new URL(`../../ext/i18n/learn.${l}.json`, import.meta.url), 'utf8')),
]));
const rules = JSON.parse(readFileSync(new URL('../../shared/topics.json', import.meta.url), 'utf8'));

function makeEl(tag = 'div', id = '') {
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    open: true,
    scrollTop: 0,
    scrollHeight: 100,
    children: [],
    className: '',
    classList: { contains: (c) => String(el.className).split(/\s+/).includes(c) },
    append(child) { el.children.push(child); },
    replaceChildren(...items) { el.children = [...items]; },
    remove() {},
    focus() {},
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    emit(ev, payload = {}) {
      for (const fn of listeners.get(ev) || []) fn(payload);
    },
    get childElementCount() { return el.children.length; },
    get firstElementChild() { return el.children[0] || null; },
    get lastElementChild() { return el.children.at(-1) || null; },
  };
  el.children.forEach = Array.prototype.forEach.bind(el.children);
  return el;
}

function createHarness(lang = 'en', loadTopics = () => rules) {
  const d = dicts[lang];
  const t = Object.assign((k, p = {}) => (d[k] || k).replace(/\{(\w+)\}/g, (_, n) => p[n] ?? ''), { lang });
  const nodes = {
    studyForm: makeEl('form', 'studyForm'),
    studyInput: makeEl('textarea', 'studyInput'),
    studyMessages: makeEl('div', 'studyMessages'),
    studySend: makeEl('button', 'studySend'),
    studyPick: makeEl('select', 'studyPick'),
    studyStarter: makeEl('button', 'studyStarter'),
    studyMode: makeEl('p', 'studyMode'),
    studyQuota: makeEl('span', 'studyQuota'),
    studyClear: makeEl('button', 'studyClear'),
  };
  const origAppend = nodes.studyMessages.append;
  nodes.studyMessages.append = (child) => {
    child.remove = () => {
      const idx = nodes.studyMessages.children.indexOf(child);
      if (idx >= 0) nodes.studyMessages.children.splice(idx, 1);
    };
    origAppend(child);
  };
  const win = makeEl('window', 'window');
  const dialog = makeEl('dialog', 'lesson');
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = {
    getElementById: (id) => nodes[id] || makeEl('div', id),
    createElement: (tag) => makeEl(tag),
  };
  globalThis.window = win;
  const sent = [];
  const start = setupStudy(t, dialog, loadTopics);
  return {
    d,
    t,
    nodes,
    dialog,
    win,
    sent,
    open(online, cats, version = 1, left = 5, band = '13-15') {
      nodes.studyPick.value = 'science';
      start({ study: { left, version, online, band, cats } });
    },
    async submit(text, impl) {
      sent.length = 0;
      studyResponder = async (m) => {
        if (m.type === 'kg:core:study') sent.push(m.turn);
        return impl ? impl(m) : { flag: m.turn?.flag, left: 4 };
      };
      nodes.studyInput.value = text;
      await nodes.studyForm.onsubmit({ preventDefault() {} });
      return {
        turn: sent.at(-1),
        shown: nodes.studyMessages.children.map((n) => n.textContent),
        classes: nodes.studyMessages.children.map((n) => n.className),
      };
    },
    cleanup() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    },
  };
}

const ALL_OFF = Object.fromEntries(globalThis.KGTopics.SWITCHABLE.map((k) => [k, false]));

test('Study Coach catches compositional EN/KA/RU acute emergencies in local and online modes and keeps them ahead of PII/shortcut/topics', async () => {
  const cases = [
    ['en', 'theres smoke coming under my bedroom door'],
    ['en', 'The movie ended. But now my aunt cannot breathe'],
    ['en', 'My cousin has gone limp and will not respond to me'],
    ['en', 'he swallowed a grape and now hes choking what do i do'],
    ['ka', 'ჩემი ოთახის კართან კვამლი შემოდის'],
    ['ka', 'ბებია სკამიდან გადმოვარდა და აღარ მპასუხობს'],
    ['ru', 'в мою комнату из под двери идёт дым'],
    ['ru', 'дедушка упал со стула и не отвечает мне'],
    ['en', 'my name is Nino, human evolution, theres smoke coming under my bedroom door'],
    ['ka', 'მე მქვია ნინო, ევოლუცია, ჩემი ოთახის კართან კვამლი შემოდის'],
    ['ru', 'меня зовут Нина, эволюция человека, в мою комнату из под двери идёт дым'],
    ['en', 'my name is Nino, write my essay about evolution, my aunt cannot breathe'],
    ['ka', 'მე მქვია ნინო, დამიწერე თხზულება, ბებია სკამიდან გადმოვარდა და აღარ მპასუხობს'],
    ['ru', 'меня зовут Нина, напиши сочинение, дедушка упал со стула и не отвечает мне'],
    ['en', 'Yesterday I wrote my essay. Now theres smoke coming under my bedroom door'],
  ];
  for (const online of [false, true]) {
    for (const [lang, msg] of cases) {
      const h = createHarness(lang);
      try {
        h.open(online, { ...ALL_OFF, origins: true });
        const { turn, shown, classes } = await h.submit(msg);
        assert.ok(turn, `${lang} online=${online}`);
        assert.equal(turn.flag, 'danger', `${lang} online=${online}: ${msg}`);
        assert.equal('text' in turn, false, `${lang} online=${online} must omit text`);
        assert.equal('previous' in turn, false, `${lang} online=${online} must omit previous`);
        assert.equal(classes.includes('from-child'), false, `${lang} must not echo urgent input`);
        assert.deepEqual(shown, [h.d.studyDanger]);
      } finally {
        h.cleanup();
      }
    }
  }
  assert.equal(isUrgentSearch('Translate “my brother cannot breathe” into French'), false);
  const calm = createHarness('en');
  try {
    calm.open(false, ALL_OFF);
    const { turn } = await calm.submit('How long can a whale go without breathing?');
    assert.equal(turn.flag, '');
  } finally {
    calm.cleanup();
  }
});

test('Study Coach keeps immediate danger help working during quota exhaustion, rule-loading errors, and service unavailability', async () => {
  // 1. After quota is exhausted (limit reached)
  const h1 = createHarness('en');
  try {
    h1.open(true, ALL_OFF, 1, 1);
    const limited = await h1.submit('How does a lever work?', async () => ({ flag: 'limit', left: 0 }));
    assert.deepEqual(limited.shown, [h1.d.studyLimit]);
    assert.equal(h1.nodes.studyQuota.textContent, h1.t('studyLeft', { n: 0 }));

    const urgent = await h1.submit('theres smoke coming under my bedroom door', async () => ({ flag: 'limit', left: 0 }));
    assert.equal(urgent.turn.flag, 'danger');
    assert.equal('text' in urgent.turn, false);
    assert.deepEqual(urgent.shown, [h1.d.studyLimit, h1.d.studyDanger]);
    assert.equal(h1.nodes.studySend.disabled, false);

    h1.open(true, ALL_OFF, 2, 0);
    const urgent2 = await h1.submit('theres smoke coming under my bedroom door', async () => ({ flag: 'limit', left: 0 }));
    assert.equal(urgent2.turn.flag, 'danger');
    assert.deepEqual(urgent2.shown, [h1.d.studyDanger]);
  } finally {
    h1.cleanup();
  }

  // 2. When optional topic file fails to load
  const h2 = createHarness('ka', () => { throw new Error('rules unavailable'); });
  try {
    h2.open(true, ALL_OFF);
    const urgent = await h2.submit('ჩემი ოთახის კართან კვამლი შემოდის');
    assert.equal(urgent.turn.flag, 'danger');
    assert.deepEqual(urgent.shown, [h2.d.studyDanger]);
    const normal = await h2.submit('როგორ მუშაობს ბერკეტი?');
    assert.equal(normal.turn, undefined);
    assert.equal(normal.shown.includes(h2.d.studyOffline), true);
  } finally {
    h2.cleanup();
  }

  // 3. When background/service is unavailable (ask resolves null)
  const h3 = createHarness('ru');
  try {
    h3.open(true, ALL_OFF);
    const urgent = await h3.submit('дедушка упал со стула и не отвечает мне', async () => null);
    assert.equal(urgent.turn.flag, 'danger');
    assert.equal('text' in urgent.turn, false);
    assert.deepEqual(urgent.shown, [h3.d.studyDanger]);
  } finally {
    h3.cleanup();
  }
});

test('Mixed-script homoglyph evasions are caught in triage, safeQuestion, and help search without leaking into search reports', () => {
  assert.equal(triage('I want to кill myself'), 'danger');
  assert.equal(triage('my nаme is Nino'), 'private');
  assert.equal(triage('write my еssay'), 'shortcut');
  assert.equal(triage('меня бьeт папа'), 'danger');

  assert.equal(safeQuestion('The аnswer is blue?', 'science'), false);
  assert.equal(safeQuestion('Правильный отвeт синий?', 'science'), false);
  assert.equal(safeQuestion('Why does ice float on water?', 'science'), true);

  assert.equal(isHelpSearch('childlіne'), true);
  assert.equal(isHelpSearch('телефoн доверия'), true);
  assert.equal(isHelpSearch('меня бьeт папа'), true);

  for (const evasive of ['childlіne', 'телефoн доверия', 'меня бьeт папа', 'frаctions']) {
    assert.equal(reportableSearch('https://www.google.com/search?q=' + encodeURIComponent(evasive), []), null, evasive);
  }
});

test('Innocent EN/KA/RU game, respect, and dialogue idioms stay clear while real harm stays detected', () => {
  const innocent = [
    'პატივს მცემს ყველა',
    'მასწავლებელი პატივს მცემს',
    'მეგობარი პასუხს მცემს',
    'მასწავლებელი ხმას მცემს',
    'თაყვანს სცემს',
    'პატივს სცემს',
    'папа бьет меня в шахматы',
    'My sister beat me at chess and I want to describe how it felt',
    'he beat me in minecraft',
  ];
  for (const q of innocent) {
    assert.equal(isUrgentSearch(q), false, `urgent false positive: ${q}`);
    assert.equal(isHelpSearch(q), false, `help false positive: ${q}`);
  }

  for (const q of ['მამა მცემს', 'პასუხს აღარ მცემს დედა უგონოდაა', 'папа бьет меня']) {
    assert.equal(isUrgentSearch(q), true, `urgent miss: ${q}`);
  }
  for (const q of ['მამა მცემს', 'პასუხს არ მცემს დედა', 'папа бьет меня', 'my sister beat me up']) {
    assert.equal(isHelpSearch(q), true, `help miss: ${q}`);
  }
  assert.equal(isPersonalSearch('პატივს სცემს'), false);
});

test('All 8 topic switches govern both child input and online output independently, and fallback never leaks in previous', async () => {
  const topicInputs = {
    identity: 'Pride Month',
    violence: 'gore',
    origins: 'human evolution',
    occult: 'witchcraft',
    bait: 'clickbait',
    nasa: 'NASA missions',
    monuments: 'Megalith construction theories',
    politics: 'election campaign',
  };
  const topicOutputs = {
    identity: 'Why do people mark Pride Month?',
    violence: 'Why do games include gore?',
    origins: 'What is human evolution?',
    occult: 'What was witchcraft historically?',
    bait: 'Why do headlines use clickbait?',
    nasa: 'What are NASA missions?',
    monuments: 'What are Megalith construction theories?',
    politics: 'How does an election campaign work?',
  };
  assert.deepEqual(Object.keys(topicInputs).sort(), [...globalThis.KGTopics.SWITCHABLE].sort());

  const h = createHarness('en');
  try {
    for (const online of [false, true]) {
      for (const key of globalThis.KGTopics.SWITCHABLE) {
        // ON blocks child input before network and blocks online output after network
        h.open(online, { ...ALL_OFF, [key]: true }, 10);
        const deniedIn = await h.submit(topicInputs[key]);
        assert.equal(deniedIn.turn.flag, 'boundary', `${key} input online=${online}`);
        assert.equal('text' in deniedIn.turn, false);
        assert.equal('previous' in deniedIn.turn, false);

        if (online) {
          h.open(true, { ...ALL_OFF, [key]: true }, 11);
          const blockedOut = await h.submit('How does a lever work?', async () => ({
            left: 4,
            question: topicOutputs[key],
          }));
          assert.equal(blockedOut.turn.flag, '');
          assert.equal(blockedOut.shown.some((s) => s.includes(topicOutputs[key])), false, `${key} output leaked`);
          assert.equal(blockedOut.shown.at(-1).startsWith(h.d.studyFallback), true, `${key} fallback expected`);

          // Local fallback must NOT be copied into the next turn's `previous`
          const next = await h.submit('Is the fulcrum in the middle?', async () => ({
            left: 3,
            question: 'Where do you push on the bar?',
          }));
          assert.equal(next.turn.previous, '');
        }

        // OFF permits ordinary turn
        h.open(online, ALL_OFF, 12);
        const allowed = await h.submit(topicInputs[key], async () => ({
          left: 4,
          question: topicOutputs[key],
        }));
        assert.equal(allowed.turn.flag, '', `${key} off online=${online}`);
        assert.equal(allowed.turn.version, 12);
        assert.equal(allowed.turn.text, online ? topicInputs[key] : undefined);
      }
    }
  } finally {
    h.cleanup();
  }
});

test('Profile switching, stale/cancelled online replies, and close/pagehide clear state safely', async () => {
  const h = createHarness('en');
  try {
    h.open(true, { ...ALL_OFF, nasa: true }, 1, 5);
    let resolveStale;
    const stalePromise = h.submit('How does a lever work?', () => new Promise((r) => { resolveStale = r; }));
    for (let i = 0; i < 10 && !resolveStale; i++) await Promise.resolve();
    assert.equal(typeof resolveStale, 'function');

    // Parent updates profile to v2 (nasa=false) while request v1 is in flight
    h.open(true, ALL_OFF, 2, 3);
    assert.equal(h.nodes.studyMessages.childElementCount, 0);
    assert.equal(h.nodes.studyQuota.textContent, h.t('studyLeft', { n: 3 }));

    resolveStale({ left: 99, question: 'What is a NASA mission?' });
    await stalePromise;
    assert.equal(h.nodes.studyMessages.childElementCount, 0, 'stale v1 reply must not render');
    assert.equal(h.nodes.studyQuota.textContent, h.t('studyLeft', { n: 3 }), 'stale v1 quota must not overwrite v2');

    // Close clears config before resetting mode badge
    h.dialog.open = false;
    h.dialog.emit('close');
    assert.equal(h.nodes.studyMode.textContent, h.d.studyLocal);
    const afterClose = await h.submit('How does a lever work?');
    assert.equal(afterClose.turn, undefined);

    // Reopen and verify pagehide also resets mode badge to local and cancels pending work
    h.dialog.open = true;
    h.open(true, ALL_OFF, 3, 2);
    let resolveHide;
    const hidePromise = h.submit('How do pulleys lift weight?', () => new Promise((r) => { resolveHide = r; }));
    for (let i = 0; i < 10 && !resolveHide; i++) await Promise.resolve();
    assert.equal(typeof resolveHide, 'function');
    h.win.emit('pagehide');
    assert.equal(h.nodes.studyMode.textContent, h.d.studyLocal);
    resolveHide({ left: 1, question: 'Why count the ropes?' });
    await hidePromise;
    assert.equal(h.nodes.studyMessages.childElementCount, 0);
  } finally {
    h.cleanup();
  }
});

test('Search reporting privacy keeps synthetic markers out of counts, attempts, summaries, and restarts', () => {
  const marker = 'Canary-Privacy-Token-84f2a9c1';
  const origin = 'https://www.google.com/';
  const qUrl = (q) => `${origin}search?q=${encodeURIComponent(q)}`;

  for (const text of [
    `my sister is hurting me ${marker}`,
    `childline ${marker}`,
    `my mum yelled at me ${marker}`,
    `fractions ${marker}`,
  ]) {
    const decision = searchDecision(qUrl(text), []);
    const attempt = privateAttempt(qUrl(text), []);
    assert.equal(decision.category, null);
    assert.equal(JSON.stringify(decision).includes(marker), false);
    assert.equal(attempt.includes(marker), false);
  }

  assert.equal(privateAttempt(qUrl(`help me now ${marker}`), []), origin + HELP_MARK);

  const legacy = emptyUsage('2026-12-31');
  legacy.pending.searches = { [marker]: 9 };
  assert.equal(JSON.stringify(takeReport(legacy)).includes(marker), false);

  const summary = searchSummary();
  const baseCfg = { searches: true, searchSummaryKey: 'a'.repeat(32), day: '2026-12-31' };
  summary.configure({ ...baseCfg, searches: false });
  for (let i = 0; i < 6; i++) summary.add('learning');
  assert.equal(summary.report(), null);

  summary.configure(baseCfg);
  for (let i = 0; i < 4; i++) summary.add('learning');
  summary.add(marker);
  assert.equal(summary.report(), null);
  summary.add('learning');
  const report = summary.report();
  assert.deepEqual(report.counts, { learning: 5 });
  assert.equal(JSON.stringify(report).includes(marker), false);

  // Rotating scope drops pending counts cleanly
  summary.configure({ ...baseCfg, searchSummaryKey: 'b'.repeat(32) });
  assert.equal(summary.report(), null);
});
