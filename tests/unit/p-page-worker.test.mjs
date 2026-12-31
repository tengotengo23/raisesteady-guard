// Exercise the worker's real message handlers without starting a browser or contacting an agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const host = 'games.example', url = 'https://' + host + '/private-lesson';
const ext = 'chrome-extension://test/', blocked = ext + 'pages/blocked.html?reason=parent';
const noop = async () => {};
const event = () => {
  const listeners = [];
  return { addListener: f => listeners.push(f), fire: (...args) => listeners.forEach(f => f(...args)) };
};
const store = data => ({
  data, get: async () => structuredClone(data), set: async patch => Object.assign(data, structuredClone(patch)),
  remove: async key => { delete data[key]; },
});

test('page requests through the background worker', async t => {
  const day = new Date().toISOString().slice(0, 10);
  const state = { day, now: day + 'T12:00:00Z', pageOnce: true, block: [host], settingsVersion: 1,
    limits: { browseMin: 1440, videoMin: 1440 }, bedtime: null, used: {} };
  const local = store({ 'kg.agentState': { ...state, block: [], settingsVersion: 0 } });
  const session = store({ 'kg.attempted': { 1: url, 2: url } });
  const tabs = [{ id: 1, url: blocked }, { id: 2, url: blocked }];
  const disk = new Map(), rules = new Map();
  const update = map => async ({ addRules = [], removeRuleIds = [] }) => {
    for (const id of removeRuleIds) map.delete(id);
    for (const rule of addRules) map.set(rule.id, rule);
  };
  const onMessage = event(), onCommitted = event(), onRemoved = event();
  const api = {
    runtime: { id: 'test', getURL: p => ext + p, getManifest: () => ({}), sendMessage: noop, onMessage, onInstalled: event() },
    storage: { local, session, managed: store({agentToken: 'test'}), onChanged: event() },
    tabs: { get: async id => tabs[id-1], query: async () => tabs, sendMessage: noop,
      update: async (id, patch) => Object.assign(tabs[id-1], patch), onRemoved, onActivated: event(), onUpdated: event() },
    windows: { onFocusChanged: event() }, alarms: { onAlarm: event(), get: noop, clear: noop, create: noop },
    idle: { onStateChanged: event() }, webNavigation: { onCommitted, onBeforeNavigate: event() },
    declarativeNetRequest: { getEnabledRulesets: async () => [], updateEnabledRulesets: noop,
      getSessionRules: async () => [...rules.values()], updateSessionRules: update(rules),
      getDynamicRules: async () => [...disk.values()], updateDynamicRules: update(disk) },
  };
  const calls = [];
  let answer = 'none', ref = '', offline = false, watch;
  const fetch = async (raw, opts) => {
    if (raw.startsWith(ext)) return { ok: false };
    const path = new URL(raw).pathname, body = JSON.parse(opts.body || '{}');
    calls.push({ path, body });
    if (offline) throw new Error('unreachable');
    let data = state;
    if (path === '/v1/request') {
      ref = body.page?.ref;
      answer = 'pending';
      data = { ok: true };
    }
    if (path === '/v1/request-state') data = { state: answer, remainingMs: 60000 };
    if (path === '/v1/page-open') data = { ok: body.ref === ref, domain: host, remainingMs: 60000 };
    return { ok: true, status: 200, json: async () => structuredClone(data) };
  };
  const original = { chrome: globalThis.chrome, fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
  t.after(() => Object.assign(globalThis, original));
  Object.assign(globalThis, { chrome: api, fetch, setTimeout: (fn, delay) => {
    if (delay === 10000) watch = fn;
    else return original.setTimeout(fn, delay).unref();
  } });
  await import('../../ext/background/main.js');
  const send = (id, type, fields = {}) => new Promise(resolve => {
    const tab = tabs[id-1];
    onMessage.fire({ type: 'kg:core:' + type, kind: 'site', domain: host, page: true, ...fields },
      { id: 'test', tab: { ...tab }, frameId: 0, url: tab.url }, resolve);
  });
  await t.test('startup applies new blocks even if the first usage reply repeats the state', async () => {
    assert.deepEqual(await send(1, 'page-info'), { page: { path: '/private-lesson' } });
  });
  await t.test('recent answers do not suppress a new request without an intermediate poll', async () => {
    assert.equal((await send(1, 'request')).ok, true);
    assert.equal((await send(2, 'request')).dup, true);
    answer = 'expired';
    assert.equal((await send(1, 'request')).ok, true);
    assert.equal(calls.filter(c => c.path === '/v1/request').length, 2);
  });
  await t.test('a legacy agent cannot interpret a page request as a site request', () => {
    const ask = calls.find(c => c.path === '/v1/request');
    assert.equal(ask.body.kind, 'page');
  });
  await t.test('a second tab cannot spend an approval before the original tab', async () => {
    answer = 'approved';
    const other = await send(2, 'page-go');
    assert.ok(!other.ok && !other.url);
    assert.ok(!calls.some(c => c.path === '/v1/page-open'));
    assert.deepEqual(await send(1, 'page-go'), { ok: true, url });
    assert.ok(rules.size && [...rules.values()].every(r => r.condition.tabIds.join() === '1'));
    assert.ok(![...rules.values()].some(r => r.condition.urlFilter?.startsWith('|http:')), 'no HTTPS downgrade');
  });
  await t.test('a content warning on a page visit does not write its private path to disk', async () => {
    tabs[0].url = url;
    onCommitted.fire({ tabId: 1, frameId: 0, url });
    assert.equal((await send(1, 'page-flag', { reason: 'content', why: 'words' })).ok, true);
    assert.ok(!JSON.stringify([local.data, [...disk.values()], tabs[0].url]).includes('private-lesson'));
  });
  await t.test('quick repeated history restorations must each be blocked', async () => {
    for (let i = 0; i < 2; i++) {
      tabs[0].url = url;
      onCommitted.fire({ tabId: 1, frameId: 0, url });
      await send(1, 'config');
      assert.ok(tabs[0].url.startsWith(blocked));
    }
  });
  await t.test('the first failed visit check removes its rules even if the browser rejects the first removal', async () => {
    const page = 'https://' + host + '/second-lesson';
    api.webNavigation.onBeforeNavigate.fire({ tabId: 1, frameId: 0, url: page });
    answer = 'none';
    assert.equal((await send(1, 'request')).ok, true);
    answer = 'approved';
    assert.deepEqual(await send(1, 'page-go'), { ok: true, url: page });
    tabs[0].url = page;
    onCommitted.fire({ tabId: 1, frameId: 0, url: page });
    const dnr = api.declarativeNetRequest;
    dnr.updateSessionRules = async () => {
      dnr.updateSessionRules = update(rules);
      throw new Error('transient browser failure');
    };
    offline = true;
    watch();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rules.size, 0);
    assert.ok(tabs[0].url.startsWith(blocked));
    onRemoved.fire(1);
  });
});
