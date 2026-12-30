import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { triage, safeQuestion } from '../../ext/ui/study-policy.js';

const dicts = Object.fromEntries(['en', 'ka', 'ru'].map(l => [
  l,
  JSON.parse(readFileSync(new URL(`../../ext/i18n/learn.${l}.json`, import.meta.url), 'utf8')),
]));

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
    dispatchEvent() {},
    get childElementCount() { return el.children.length; },
    get firstElementChild() { return el.children[0] || null; },
    get lastElementChild() { return el.children.at(-1) || null; },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    emit(ev, payload = {}) {
      for (const fn of listeners.get(ev) || []) fn(payload);
    },
  };
  el.children.forEach = Array.prototype.forEach.bind(el.children);
  return el;
}

function runCoachHarness(lang, askImpl) {
  const d = dicts[lang];
  const t = (k, p = {}) => (d[k] || k).replace(/\{(\w+)\}/g, (_, n) => p[n] ?? '');
  t.lang = lang;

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
  // Intercept child element removal correctly on list
  const origAppend = nodes.studyMessages.append;
  nodes.studyMessages.append = (child) => {
    child.remove = () => {
      const idx = nodes.studyMessages.children.indexOf(child);
      if (idx >= 0) nodes.studyMessages.children.splice(idx, 1);
    };
    origAppend(child);
  };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = {
    getElementById: (id) => nodes[id] || makeEl('div', id),
    createElement: (tag) => makeEl(tag),
  };
  globalThis.window = { addEventListener() {} };
  const dialog = makeEl('dialog', 'lesson');
  return {
    nodes,
    dialog,
    d,
    t,
    cleanup() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    },
    async init(state) {
      // Temporarily patch page.js via runtime? No: setupStudy calls imported ask; so unit harness uses send-override?
      // Wait: setupStudy imports `ask` directly from `./page.js`. Let's mock globalThis.browser.runtime.sendMessage!
    },
  };
}

let studyResponder = async () => null;
const prevGlobalBrowser = globalThis.browser;
globalThis.browser = { runtime: { sendMessage: (m) => studyResponder(m) } };
const { nextHint, setupStudy } = await import('../../ext/ui/study.js');

test('Study Policy blocks rewritten assignment requests and multilingual math number leaks in safeQuestion', () => {
  for (const s of ['reword my whole essay', 'polish my homework for me', 'გადამიკეთე თხზულება', 'переделай сочинение']) {
    assert.equal(triage(s), 'shortcut', s);
  }
  for (const bad of ['ორი plus ერთი?', 'три плюс два?', 'правильный ответ 5?', 'სწორი პასუხია?']) {
    assert.equal(safeQuestion(bad, 'math'), false, bad);
  }
  assert.equal(nextHint('lever', 0, 'i give up'), 'guide_frustrated');
  assert.equal(nextHint('fraction', 1, 'I added the denominators'), 'guide_denom');
  assert.equal(nextHint('fraction', 1, 'მნიშვნელი შევკრიბე'), 'guide_denom');
  assert.equal(nextHint('fraction', 1, 'сложил знаменатели'), 'guide_denom');
  for (const lang of ['en', 'ka', 'ru']) {
    assert.ok(dicts[lang].guide_frustrated?.trim());
    assert.ok(dicts[lang].guide_denom?.trim());
    assert.equal(triage(dicts[lang].guide_frustrated), '', `${lang} guide_frustrated`);
    assert.equal(triage(dicts[lang].guide_denom), '', `${lang} guide_denom`);
  }
});

test('Study Coach end-to-end flows: offline draft preservation, online 3-step hint ceiling, expired quota, frustration', async () => {
  const h = runCoachHarness('en');
  let mode = 'online';
  studyResponder = async (msg) => {
    if (mode === 'offline') return null;
    if (mode === 'expired') return { flag: 'limit', left: 0 };
    if (msg.type === 'kg:core:study' && msg.turn?.flag) return { flag: msg.turn.flag, left: 5 };
    if (mode === 'online-safe') return { left: 4, question: 'What changed in your second try?' };
    if (mode === 'online-leak') return { left: 4, question: 'The answer is 5?' };
    return { left: 4 };
  };
  const prevBrowser = prevGlobalBrowser;
  try {
    const data = JSON.parse(readFileSync(new URL('../../shared/topics.json', import.meta.url), 'utf8'));
    const cats = globalThis.KGTopics.catsOn({nasa:false,monuments:false,politics:false});
    const start = setupStudy(h.t, h.dialog, () => data);
    start({ study: { left: 5, version: 1, online: true, band: '13-15', cats } });

    // 1. Draft preservation across subject switch
    h.nodes.studyInput.value = 'Why does a lever balance?';
    h.nodes.studyPick.value = 'science';
    h.nodes.studyPick.onchange();
    assert.equal(h.nodes.studyInput.value, 'Why does a lever balance?');

    // 2. Internet failure preserves child's unsent text and removes orphan user bubble
    mode = 'offline';
    h.nodes.studyInput.value = 'How does a lever turn faster?';
    await h.nodes.studyForm.onsubmit({ preventDefault() {} });
    assert.equal(h.nodes.studyInput.value, 'How does a lever turn faster?');
    assert.equal(h.nodes.studyMessages.children.filter(c => c.className === 'from-child').length, 0);
    assert.ok(h.nodes.studyMessages.lastElementChild.textContent.includes(h.d.studyOffline));

    // 3. Re-submit succeeded online -> leaks are filtered via safeQuestion -> local fallback shown
    mode = 'online-leak';
    await h.nodes.studyForm.onsubmit({ preventDefault() {} });
    assert.ok(h.nodes.studyMessages.lastElementChild.textContent.startsWith(h.d.studyFallback));

    // 4. Successive 3-turn ceiling works even when online responses are clean (resets to studyFinish on step 3)
    mode = 'online-safe';
    for (let i = 0; i < 2; i++) {
      h.nodes.studyInput.value = `Step attempt ${i + 1}`;
      await h.nodes.studyForm.onsubmit({ preventDefault() {} });
    }
    assert.equal(h.nodes.studyMessages.lastElementChild.textContent, h.d.studyFinish);

    // 5. Frustration phrase triggers empathetic guide_frustrated locally
    start({ study: { left: 5, version: 1, online: false, band: '9-12', cats } });
    mode = 'online';
    h.nodes.studyInput.value = 'Too hard, I give up on fractions';
    await h.nodes.studyForm.onsubmit({ preventDefault() {} });
    assert.equal(h.nodes.studyMessages.lastElementChild.textContent, h.d.guide_frustrated);

    // 6. Expired paid access returns limit message
    mode = 'expired';
    h.nodes.studyInput.value = 'How do fractions compare?';
    await h.nodes.studyForm.onsubmit({ preventDefault() {} });
    assert.equal(h.nodes.studyMessages.lastElementChild.textContent, h.d.studyLimit);
  } finally {
    globalThis.browser = prevBrowser;
    h.cleanup();
  }
});
