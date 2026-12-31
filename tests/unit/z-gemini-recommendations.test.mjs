import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skipChannel, skipRecommendation } from '../../ext/background/recommendation-filter.js';
import { suitable, checkRelated } from '../../ext/background/discovery.js';
import { familyChannel, valuesPicks, pickMix, initVideos } from '../../ext/background/videos.js';
import { parseLearning } from '../../ext/background/domains.js';
import { reasonFor } from '../../ext/background/guard.js';

const loadShared = (name) => JSON.parse(readFileSync(new URL(`../../shared/${name}.json`, import.meta.url), 'utf8'));

test('excludes DeMaio aliases, NASA/Moon/space, pyramids/megaliths and dinosaurs across locales without blocking safe lookalikes', () => {
  const mustBlock = [
    { title: 'Science Quiz', channel: 'Mr. DeMaio' },
    { title: 'Fun Facts', channel: 'mr demaio' },
    { title: 'Ocean Facts', author: 'Steven DeMaio' },
    { title: 'Quiz', handle: '@MrDeMaio' },
    { title: 'Weather Facts', channelId: 'UCwyVRKfytvjSF6q5s7noKZQ' },
    { title: 'NASA Artemis Launch' },
    { title: 'Первые шаги по Луне и космос' },
    { title: 'მთვარის მისია და კოსმოსი' },
    { title: 'Salisbury landscape before Stonehenge' },
    { title: 'How the Pyramids of Giza were built' },
    { title: 'Загадки египетских пирамид и мегалитов' },
    { title: 'გიზის პირამიდები და სფინქსი' },
    { title: 'How T-Rex Hunted in the Cretaceous' },
    { title: 'Динозавры и тираннозавр' },
    { title: 'დინოზავრების ეპოქა' },
    { id: 'RHERny1UgK0', title: 'Neutral title' },
  ];
  for (const v of mustBlock) {
    assert.equal(skipRecommendation(v), true, JSON.stringify(v));
    assert.equal(suitable(v, '6-8', 'en'), false, JSON.stringify(v));
  }

  for (const id of ['UCwyVRKfytvjSF6q5s7noKZQ', 'UCsooa4yRKGN_zEE8iknghZA', 'UCXVCgDuD_QCkI7gTKU7-tpg', 'UCsT0YIqwnpJCM-mx7-gSA4Q', 'UCy35hvnvdGU-GrSQNiRjh4g']) {
    assert.equal(skipChannel({ id, name: 'Test' }), true, id);
  }

  const safeTitles = [
    'Space to play in a small yard',
    'What a planetary gearbox does',
    'Moonzy goes skating',
    'Moonlight through a window',
    'SAVING and BUDGETING for Kids 💰🦖 Finance for All',
    'Как устроен велосипед',
  ];
  for (const title of safeTitles) {
    assert.equal(skipRecommendation({ title }), false, title);
  }
});

test('shipped catalog and values feed are clean while parental NASA access remains open', () => {
  const channels = loadShared('channels');
  const videos = loadShared('videos');
  const values = loadShared('values-videos');
  const bookmarks = loadShared('bookmarks');

  assert.deepEqual(values.held || [], []);
  for (const c of channels.channels) {
    assert.equal(skipChannel(c), false, c.id);
  }
  for (const [cid, list] of Object.entries(videos.channels)) {
    for (const v of list) assert.equal(skipRecommendation(v, cid), false, v.id);
  }
  assert.equal(suitable({ id: '51_FHblK4mc', title: 'The North Wind and the Sun: A Fable by Aesop', channel: 'NFB', channelId: 'UCeihXBww7ckKsKDF3JX13gA', lang: 'en', bands: ['3-5', '6-8', '9-12'] }, '3-5', 'en'), true);
  for (const v of values.videos) {
    assert.equal(skipRecommendation(v), false, v.id);
  }
  for (const band of ['3-5', '6-8', '9-12', '13-15', '16-17']) {
    for (const lang of ['en', 'ka', 'ru']) {
      for (const v of valuesPicks(values.videos, { band, lang, day: '2026-12-27', n: 12 })) {
        assert.equal(skipRecommendation(v), false, `${band} ${lang} ${v.id}`);
        assert.equal(suitable(v, band, lang), true, `${band} ${lang} ${v.id}`);
      }
    }
  }
  const allBookmarkUrls = bookmarks.folders.flatMap(f => f.items.map(i => i.url));
  for (const badHost of ['ed.ted.com', 'kids.nationalgeographic.com', 'snexplores.org']) {
    assert.equal(allBookmarkUrls.some(u => u.includes(badHost)), false, badHost);
  }

  const learn = parseLearning(loadShared('learning-domains').domains);
  assert.equal(reasonFor('www.nasa.gov', { homework: true, learning: learn.hosts, learningPaths: learn.paths }, 'https://www.nasa.gov/'), null);
});

test('valuesPicks, pickMix channel cap, familyChannel, and session cache scrubbing work together', async () => {
  const pool = [
    { id: 'v1aaaaaaaaa', title: 'Good Maths Lesson', channelId: 'UCa1', channel: 'Chan A', lang: 'en', bands: ['9-12'], themes: ['learning'], durationSec: 300 },
    { id: 'v2aaaaaaaaa', title: 'Pyramids of Giza Secret', channelId: 'UCa2', channel: 'Chan B', lang: 'en', bands: ['9-12'], themes: ['learning'], durationSec: 300 },
    { id: 'RHERny1UgK0', title: 'Neutral', channelId: 'UCa3', channel: 'Chan C', lang: 'en', bands: ['9-12'], themes: ['learning'], durationSec: 300 },
  ];
  const picks = valuesPicks(pool, { band: '9-12', lang: 'en', day: '2026-12-27', n: 5 });
  assert.deepEqual(picks.map(v => v.id), ['v1aaaaaaaaa']);

  const monoLists = [
    { id: 'UC_big', lang: 'en', category: 'learning', priority: 1, videos: Array.from({ length: 12 }, (_, i) => ({ id: `b${i}aaaaaaaaa`, title: `Big ${i}`, channelId: 'UC_big', channel: 'Big' })) },
    { id: 'UC_two', lang: 'en', category: 'learning', priority: 1, videos: Array.from({ length: 4 }, (_, i) => ({ id: `t${i}aaaaaaaaa`, title: `Two ${i}`, channelId: 'UC_two', channel: 'Two' })) },
    { id: 'UC_thr', lang: 'en', category: 'learning', priority: 1, videos: Array.from({ length: 4 }, (_, i) => ({ id: `r${i}aaaaaaaaa`, title: `Three ${i}`, channelId: 'UC_thr', channel: 'Three' })) },
    { id: 'UC_for', lang: 'en', category: 'learning', priority: 1, videos: Array.from({ length: 4 }, (_, i) => ({ id: `f${i}aaaaaaaaa`, title: `Four ${i}`, channelId: 'UC_for', channel: 'Four' })) },
  ];
  const valPool = Array.from({ length: 6 }, (_, i) => ({ id: `x${i}aaaaaaaaa`, title: `Val ${i}`, channelId: `UC_v${i}`, channel: `Val ${i}`, lang: 'en', bands: ['9-12'], themes: ['work'], durationSec: 240 }));
  const mixed = pickMix(monoLists, valPool, { band: '9-12', lang: 'en', day: '2026-12-27', n: 12 });
  const counts = new Map();
  for (const v of mixed) counts.set(v.channelId, (counts.get(v.channelId) || 0) + 1);
  assert.ok((counts.get('UC_big') || 0) <= 2, `big channel count exceeded cap: ${counts.get('UC_big')}`);

  assert.equal(familyChannel('UCVfwlh9XpX2Y_tQfjeln9QA', { bibleAllowed: false, ageBand: '13-15', band: { minAge: 13 } }), false);
  assert.equal(familyChannel('UCDR3wK5N2mihwmRxT3SYCSQ', { bibleAllowed: false, ageBand: '13-15', band: { minAge: 13 } }), false);
  assert.equal(familyChannel('UCDR3wK5N2mihwmRxT3SYCSQ', { bibleAllowed: true, ageBand: '13-15', band: { minAge: 13 } }), true);
  assert.equal(familyChannel('UCDR3wK5N2mihwmRxT3SYCSQ', { bibleAllowed: true, ageBand: '6-8', band: { minAge: 6 } }), false);

  // initVideos legacy feed/shorts cache cleanup & blocked ID exclusion
  let msgHandler;
  const sessionStore = { 'kg.discovery.offered': { serial: 3, ids: ['RHERny1UgK0', 'v1aaaaaaaaa'] } };
  const removedKeys = [];
  const cfg = { ageBand: '3-5', lang: 'en', focusMode: true, bibleAllowed: false, youtubeBlocked: false, band: { minAge: 3, youtubeMode: 'curated' } };
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const rel = String(url).replace('test://ext/', '');
    return { ok: true, json: async () => JSON.parse(readFileSync(new URL(`../../ext/${rel}`, import.meta.url), 'utf8')) };
  };
  try {
    initVideos({
      ready: Promise.resolve(),
      getConfig: () => cfg,
      onConfig: () => {},
      api: {
        runtime: {
          id: 'test-ext',
          getURL: (p) => `test://ext/${p}`,
          onMessage: { addListener: (fn) => { msgHandler = fn; } },
        },
        storage: {
          session: {
            get: async (k) => ({ [k]: sessionStore[k] }),
            set: async (obj) => Object.assign(sessionStore, obj),
          },
          local: {
            get: async () => ({}),
            set: async () => {},
            remove: async (keys) => removedKeys.push(...keys),
          },
        },
        alarms: { clear: async () => true },
        tabs: { update: async () => true },
      },
    });
    const res = await new Promise((resolve) => msgHandler({ type: 'kg:focus:channels' }, { id: 'test-ext' }, resolve));
    assert.equal(res.screenedOnly, true);
    assert.ok(res.blocked.includes('RHERny1UgK0'));
    assert.equal(res.videos.includes('RHERny1UgK0'), false);
    assert.ok(removedKeys.includes('kg.b.feeds'));
    assert.ok(removedKeys.includes('kg.b.shorts'));
    assert.equal(checkRelated({ title: 'Good craft video', lengthSec: 200, ageGate: false, familySafe: true, playable: true, category: 'Education' }, 'z1aaaaaaaaa', [], null, '9-12', 'en')?.id, undefined);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
