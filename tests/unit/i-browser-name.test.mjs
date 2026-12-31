// The name the extension reports to the agent, per browser (P2-194: Yandex
// Browser has its own line on the parent page).
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserName, createAgent } from '../../ext/background/agent.js';

test('usage identifies the installed extension, even when the report was queued before an update', async () => {
  const posts = [];
  let version = '0.5.0';
  const agent = createAgent({
    api: { runtime: { getManifest: () => ({ version }) }, storage: { local: { get: async () => ({}) } } },
    getConfig: () => ({ agentToken: 'local-test', agentPort: 47615 }),
    fetchImpl: async (url, request) => {
      assert.equal(url, 'http://127.0.0.1:47615/v1/usage');
      posts.push(JSON.parse(request.body));
      return { ok: true, status: 200, json: async () => ({ current: true }) };
    },
  });
  const queued = { browser: 'old', extensionVersion: '0.4.3', browseSec: 5 };
  assert.deepEqual(await agent.usage(queued), { current: true });
  version = '0.5.1';
  await agent.usage(queued);
  assert.deepEqual(posts, ['0.5.0', '0.5.1'].map((v) => ({
    browser: browserName(), extensionVersion: v, browseSec: 5,
  })));
});

const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function nameFor(nav) {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  try {
    return browserName();
  } finally {
    if (old) Object.defineProperty(globalThis, 'navigator', old);
    else delete globalThis.navigator;
  }
}

test('each protected browser reports its own name', () => {
  assert.equal(nameFor({ userAgent: CHROME }), 'chrome');
  assert.equal(nameFor({ userAgent: CHROME, userAgentData: { brands: [{ brand: 'Chromium' }, { brand: 'Google Chrome' }] } }), 'chrome');
  assert.equal(nameFor({ userAgent: CHROME, userAgentData: { brands: [{ brand: 'Chromium' }] } }), 'chromium');
  assert.equal(nameFor({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0' }), 'firefox');
  assert.equal(nameFor({ userAgent: CHROME + ' Edg/131.0.0.0' }), 'edge');
  assert.equal(nameFor({ userAgent: CHROME, brave: {} }), 'brave');
  assert.equal(nameFor({ userAgent: CHROME.replace('Chrome/131.0.0.0', 'Chrome/128.0.0.0 YaBrowser/24.10.0.0') }), 'yandex');
  assert.equal(nameFor({ userAgent: CHROME, userAgentData: { brands: [{ brand: 'Chromium' }, { brand: 'Yandex' }] } }), 'yandex');
});

test('no navigator at all is still a name', () => {
  assert.equal(nameFor(undefined), 'chrome');
});
