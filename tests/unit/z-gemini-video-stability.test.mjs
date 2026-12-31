import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { initVideos } from '../../ext/background/videos.js';

const readJSON = (rel) => JSON.parse(readFileSync(new URL('../../' + rel, import.meta.url), 'utf8'));

test('initVideos fails closed when a screening list is unavailable and recovers once valid lists load', async (t) => {
  const prevFetch = globalThis.fetch;
  let listener = null;
  let failVideos = true;
  const cfg = { ageBand: '3-5', lang: 'en', focusMode: true, band: { youtubeMode: 'curated' } };
  const api = {
    runtime: {
      id: 'me',
      getURL: (p) => 'ext://kg/' + p,
      onMessage: { addListener: (fn) => { listener = fn; } },
    },
    storage: {
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), set: async () => {} },
    },
    alarms: { clear: async () => true },
  };
  globalThis.fetch = async (url) => {
    const rel = String(url).replace('ext://kg/', '');
    if (rel === 'data/videos.json' && failVideos) return { json: async () => ({}) };
    return { json: async () => readJSON('ext/' + rel) };
  };
  try {
    initVideos({ api, ready: Promise.resolve(), getConfig: () => cfg, onConfig: () => {}, feedTopics: () => null, canSuggest: () => true });
    const ask = (msg) => new Promise((res) => listener(msg, { id: 'me' }, res));
    const down = await ask({ type: 'kg:focus:channels', ageBand: '3-5' });
    assert.equal(down.checksReady, false);
    assert.deepEqual(down.videos, []);
    assert.equal(down.ageBand, '3-5');
    assert.equal(down.youtubeMode, 'curated');
    failVideos = false;
    const up = await ask({ type: 'kg:focus:channels', ageBand: '3-5' });
    assert.equal(up.checksReady, true);
    assert.ok(up.videos.length > 0);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
