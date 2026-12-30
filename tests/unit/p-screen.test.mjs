// P2-367: the video standard. The build-time screen (tools/screen-lib.mjs), the mix the extension shows
// (ext/background/videos.js pickMix), the extension's fail-closed runtime and the shipped lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createScreen, channelVerdict, screenedProblem, nameList, SCREEN_VERSION, MIN_LENGTH_SEC } from '../../tools/screen-lib.mjs';
import { watchFields, wallOf } from '../../tools/yt-public.mjs';
import { pickMix, mixSlots, groupOrder, twoToOne, alternate, langRank, channelsFor, screenedParts, initVideos } from '../../ext/background/videos.js';

const read = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const TOPICS = read('../../shared/topics.json'), BUILD = read('../../tools/screen-terms.json');
const pub = createScreen({ topics: TOPICS, publicTerms: BUILD, privateTerms: false });
const page = (title, more = {}) => ({ id: 'x', title, desc: '', keywords: [], lengthSec: 600, live: false, familySafe: true, category: 'Education', ageGate: false, playable: true, ...more });
const tsb = {}; tsb.globalThis = tsb;
vm.runInNewContext(readFileSync(new URL('../../ext/content/topics.js', import.meta.url), 'utf8'), tsb);
const FEED_T = tsb.KGTopics.create(TOPICS, { feed: true });

// ---- the screen ----

test('screen: a plain page passes; page facts fail by default (no flag, short, live, not playable, sign-in gate, unreadable, news, games)', () => {
  assert.equal(pub.screen(page('How bridges hold up')).ok, true);
  const term = (meta) => pub.screen(meta).fails.map((f) => f.term);
  assert.deepEqual(term(page('A', { familySafe: null })), ['no-family-flag']);
  assert.equal(pub.screen(page('A', { familySafe: false })).level, 'creator');
  assert.deepEqual(term(page('A', { lengthSec: MIN_LENGTH_SEC - 1 })), ['too-short']);
  assert.equal(pub.screen(page('A', { lengthSec: MIN_LENGTH_SEC })).ok, true);
  assert.deepEqual(term(page('A', { live: true })), ['live']);
  assert.deepEqual(term(page('A', { playable: false })), ['not-playable']);
  assert.equal(pub.screen(page('A', { ageGate: true })).level, 'severe');
  assert.deepEqual(term(null), ['unreadable']);
  assert.equal(pub.screen(page('A', { category: 'News & Politics' })).fails[0].cat, 'politics');
  assert.equal(pub.screen(page('A', { category: 'Gaming' })).fails[0].cat, 'hooks');
});

test('screen: clear terms fail a video anywhere, harmless look-alikes pass', () => {
  for (const t of ['Star Wars Lego build', 'Tug of war physics', 'Swiss army knife tricks', 'How bridges hold up']) assert.equal(pub.screen(page(t)).ok, true, t);
  const lvl = (t, more) => pub.screen(page(t, more)).level;
  assert.equal(lvl('Trump rally speech'), 'creator');
  assert.equal(lvl('War of 1812'), 'topic');
  assert.equal(lvl('Minecraft survival'), 'topic');
  assert.equal(lvl('Evolution of whales'), 'topic');
  assert.equal(lvl('Halloween costume party'), 'creator');
  assert.equal(lvl('sexy dance'), 'severe');
  assert.equal(lvl('drag queen story hour'), 'severe');
  assert.equal(lvl('Building a shed', { desc: 'Today: pride parade for kids' }), 'severe');
  assert.equal(lvl('Building a shed', { keywords: ['shed', 'minecraft'] }), 'topic');
});

test('screen: soft words add up (2 points fail: title or tags 2, description 1); one term counts once per field', () => {
  assert.equal(pub.screen(page('United Nations')).ok, false);
  assert.equal(pub.screen(page('A day out', { desc: 'We walked past the United Nations' })).ok, true);
  assert.equal(pub.screen(page('A day out', { desc: 'senators at the white house' })).ok, true, 'one term id, one point');
  assert.equal(pub.screen(page('A day out', { keywords: ['united nations'] })).ok, false);
});

test('screen: sponsor words count only in titles and tags', () => {
  assert.equal(pub.screen(page('Promo code inside')).ok, false);
  assert.equal(pub.screen(page('Making paper', { desc: 'Promo code inside: thanks to our sponsor' })).ok, true);
});

test('screen: a description line with a web address is read only for identity, activism and politics (or what a list adds); name lists are not read', () => {
  // the line describes the linked page (gear, sources, contest rules), not the video
  assert.equal(pub.screen(page('Building a shed', { desc: 'Mouse: Razer Naga X https://amzn.to/abc' })).ok, true);
  assert.equal(pub.screen(page('Building a shed', { desc: 'Mouse: Razer Naga X' })).level, 'severe', 'the same words without the address are read');
  assert.equal(pub.screen(page('Building a shed', { desc: 'Today: pride parade for kids https://example.org/x' })).level, 'severe');
  assert.equal(pub.screen(page('Building a shed', { desc: "The author's protest: https://example.org/x" })).ok, true, 'one soft word in a description is one point');
  assert.equal(pub.screen(page('The protest')).level, 'creator');
  const list = (extra) => createScreen({ topics: TOPICS, publicTerms: BUILD, privateTerms: { version: 1, levels: { extra: 'severe' }, terms: [['extra/t', 'zzqx', 2]], ...extra } });
  const linked = page('Building a shed', { desc: 'More: zzqx https://example.org/x' });
  assert.equal(list({}).screen(linked).ok, true);
  assert.equal(list({ linkLineCats: ['extra'] }).screen(linked).level, 'severe', 'a list can ask for its own categories in link lines');
  // supporters and credits: ten or more short comma-separated names
  const names = 'Thanks to: Ann Lee, Bo Naga, Cy Do, Di Ek, Ed Fa, Flo Go, Gil Ho, Hal Ix, Ivy Jo, Jo Ka, Kim Lu, Lou Ma';
  assert.equal(nameList(names), true);
  assert.equal(nameList('one, two, three'), false);
  assert.equal(nameList(Array.from({ length: 12 }, () => 'this clause has many more than four words in it').join(',')), false);
  assert.equal(pub.screen(page('Building a shed', { desc: names })).ok, true);
});

test('screen: the feed terms (made for titles) count in titles and tags only, and cost the video, not the channel', () => {
  assert.equal(pub.screen(page('Building a shed', { desc: 'Playlist: Primitive Weapons' })).ok, true);
  assert.equal(pub.screen(page('Building a shed', { desc: '03:10 Prison' })).ok, true);
  for (const m of [page('Primitive weapons'), page('Building a shed', { keywords: ['weapons'] })]) {
    const v = pub.screen(m);
    assert.equal(v.ok, false);
    assert.equal(v.level, 'topic');
    assert.ok(v.fails.some((f) => f.term === 'f-dark'));
  }
});

test('screen: format words (asmr, let\'s play) count only in titles: tags and blurbs often carry them as search words', () => {
  assert.equal(pub.screen(page('ASMR slime sounds')).level, 'topic');
  assert.equal(pub.screen(page("Let's play Minecraft")).ok, false);
  assert.equal(pub.screen(page('The Riemann hypothesis', { keywords: ['tibees', 'tibees asmr'] })).ok, true);
  assert.equal(pub.screen(page('Sharing song', { desc: 'Let’s play together!' })).ok, true);
});

test('screen: folk and fairy tales with soldiers pass; other soldier titles cost the video', () => {
  assert.equal(pub.screen(page('Сказка о солдате', { desc: 'Русская народная сказка' })).ok, true);
  assert.equal(pub.screen(page('The soldier and the stone soup', { desc: 'An old fairy tale' })).ok, true);
  assert.equal(pub.screen(page('Каша из топора', { desc: 'Как находчивый солдат перехитрил нерадивых хозяев. Хороша оказалась каша из топора!' })).ok, true);
  assert.equal(pub.screen(page('Солдат на посту')).level, 'topic');
  // the matcher reads an unless in every folded form of the text ("топора!" folds to "toпopai")
  const m = tsb.KGTopics.create({ terms: [['war/ru', 'солдат{L}', 2, 'каш{L} из топора']] });
  assert.equal(m.find('Солдат сварил кашу. Хороша оказалась каша из топора!').length, 0);
  assert.equal(m.find('Солдат на посту!').length, 1);
});

test('screen: on a reviewed channel most hits cost the video, not the channel', () => {
  assert.equal(pub.screen(page('sexy dance')).level, 'severe');
  assert.equal(pub.screen(page('sexy dance'), { vetted: true }).level, 'topic');
  assert.equal(pub.screen(page('sexy dance'), { vetted: true }).ok, false, 'the video still goes');
  assert.equal(pub.screen(page('Trump rally speech'), { vetted: true }).level, 'creator', 'politics stays creator-level');
});

test('channel watch: one severe video, three creator-level ones or more than a fifth take a channel out; topic-level never does', () => {
  const ok = (n) => Array.from({ length: n }, () => ({ ok: true, level: null }));
  const bad = (level, n) => Array.from({ length: n }, () => ({ ok: false, level }));
  assert.equal(channelVerdict([...bad('severe', 1), ...ok(11)]).out, true);
  assert.equal(channelVerdict([...bad('creator', 2), ...ok(10)]).out, false);
  assert.equal(channelVerdict([...bad('creator', 3), ...ok(17)]).out, true);
  assert.equal(channelVerdict([...bad('creator', 1), ...ok(3)]).out, true);
  assert.equal(channelVerdict([...bad('topic', 6), ...ok(6)]).out, false);
  assert.equal(channelVerdict([]).out, false);
  assert.equal(channelVerdict(null).out, false);
});

// ---- the mix ----

const vid = (p, i) => `${p}${String(i).padStart(11 - p.length, '0')}`;
const ch = (id, p, { lang = 'en', kind = 'learn', pri = 0, n = 12 } = {}) => ({
  channelId: id, lang, kind, pri, videos: Array.from({ length: n }, (_, i) => ({ id: vid(p, i), title: `Video ${p} ${i}`, channel: id, channelId: id, published: 0 })),
});
const vals = (p, n, band = '9-12', lang = 'en') => Array.from({ length: n }, (_, i) => ({ id: vid(p, i), title: `Fable ${p} ${i}`, channel: 'Stories', channelId: `UC${p}${i}`, lang, bands: [band], themes: [`t${i}`] }));
const FULL = [
  ch('o1', 'oa', { pri: 2 }), ch('o2', 'ob', { pri: 2 }), ch('o3', 'oc', { pri: 2 }),
  ch('c1', 'ca', { pri: 1 }), ch('c2', 'cb', { pri: 1 }),
  ch('r1', 'ra'), ch('r2', 'rb'), ch('r3', 'rc'), ch('r4', 'rd'),
  ch('k1', 'ka', { kind: 'cartoon' }), ch('k2', 'kb', { kind: 'cartoon' }),
];
const groupOf = (id) => ({ o: 'f2', c: 'f1', r: 'r', k: 'k', v: 'k' })[id[0]];
const count = (out) => out.reduce((a, v) => { a[groupOf(v.id)] = (a[groupOf(v.id)] || 0) + 1; return a; }, {});

test('mix slots: one cartoon place in ten; featured and the rest take turns, featured first', () => {
  assert.equal(mixSlots(12).join(''), 'frfrkfrfrfrf');
  assert.equal(mixSlots(10).join(''), 'frfrkfrfrf');
  assert.equal(mixSlots(20).filter((s) => s === 'k').length, 2);
  assert.deepEqual(mixSlots(0), []);
});

test('mix: with full pools one in ten is from the cartoon group; featured (two of pri 2 for one of pri 1) and the rest share the others, featured first', () => {
  assert.deepEqual(count(pickMix(FULL, vals('v', 10), { band: '9-12', lang: 'en', day: '2026-12-14', n: 12 })), { f2: 4, f1: 2, r: 5, k: 1 }, 'the grid: half featured');
  const out = pickMix(FULL, vals('v', 10), { band: '9-12', lang: 'en', day: '2026-12-14', n: 20 });
  assert.equal(out.length, 20);
  assert.deepEqual(count(out), { f2: 6, f1: 3, r: 9, k: 2 });
  assert.equal(groupOf(out[0].id), 'f2', 'a featured video comes first');
  assert.equal(new Set(out.map((v) => v.id)).size, 20);
  for (const v of out) assert.deepEqual(Object.keys(v).sort(), ['channel', 'channelId', 'id', 'published', 'title']);
});

test('mix: the cartoon group takes turns between cartoons and values videos', () => {
  const out = pickMix(FULL, vals('v', 10), { band: '9-12', lang: 'en', day: '2026-12-14', n: 40 });
  const k = out.filter((v) => groupOf(v.id) === 'k');
  assert.equal(k.length, 4);
  assert.equal(k.filter((v) => v.id[0] === 'v').length, 2);
});

test('mix: a group that runs short lends its place (featured to the rest, cartoons to featured), nothing is left empty', () => {
  const noF = FULL.filter((l) => !(l.pri >= 1));
  assert.deepEqual(count(pickMix(noF, vals('v', 5), { band: '9-12', day: 'd', n: 10 })), { r: 9, k: 1 });
  const noK = FULL.filter((l) => l.kind !== 'cartoon');
  assert.deepEqual(count(pickMix(noK, [], { band: '9-12', day: 'd', n: 10 })), { f2: 4, f1: 2, r: 4 });
  assert.deepEqual(count(pickMix(FULL.filter((l) => l.kind === 'cartoon'), [], { band: '9-12', day: 'd', n: 10 })), { k: 10 });
  assert.deepEqual(count(pickMix([], vals('v', 12), { band: '9-12', day: 'd', n: 10 })), { k: 10 });
  assert.deepEqual(pickMix([], [], { band: '9-12', day: 'd', n: 10 }), []);
  assert.deepEqual(pickMix(null, null), []);
});

test('mix: same day, band and language give the same list; other days another', () => {
  const a = pickMix(FULL, vals('v', 10), { band: '9-12', day: '2026-12-14', n: 12 }).map((v) => v.id).join();
  assert.equal(pickMix(FULL, vals('v', 10), { band: '9-12', day: '2026-12-14', n: 12 }).map((v) => v.id).join(), a);
  const others = ['2026-12-15', '2026-12-16', '2026-12-17'].map((day) => pickMix(FULL, vals('v', 10), { band: '9-12', day, n: 12 }).map((v) => v.id).join());
  assert.ok(others.some((o) => o !== a));
});

test('mix: excluded ids, doubles, bad ids and titles the fixed rules catch stay out', () => {
  const lists = [ch('r1', 'ra', { n: 6 }), { channelId: 'r2', lang: 'en', kind: 'learn', pri: 0, videos: [{ id: vid('ra', 1), title: 'double' }, { id: 'bad id', title: 'x' }, { id: vid('rz', 1), title: 7 }, { id: vid('rz', 2), title: 'Halloween costume party' }] }];
  const out = pickMix(lists, [{ ...vals('v', 1)[0], title: 'yoga for kids' }], { band: '9-12', day: 'd', n: 12, exclude: [vid('ra', 0)], topics: FEED_T });
  const ids = out.map((v) => v.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(!ids.includes(vid('ra', 0)) && !ids.includes(vid('rz', 1)) && !ids.includes(vid('rz', 2)) && !ids.includes(vid('v', 0)) && !ids.includes('bad id'));
  assert.equal(ids.length, 5);
});

test('languages: own first, then (for Georgian) Russian, then no speech, then English; a busy channel waits after its first few', () => {
  assert.deepEqual(['ka', 'ru', 'none', 'en', 'es'].map((l) => langRank(l, 'ka')), [0, 1, 2, 3, 4]);
  assert.deepEqual(['ru', 'none', 'en', 'ka'].map((l) => langRank(l, 'ru')), [0, 2, 3, 4]);
  assert.equal(langRank(undefined, 'en'), 0);
  const order = groupOrder([ch('e1', 'ea'), ch('n1', 'na', { lang: 'none' }), ch('u1', 'ua', { lang: 'ru' }), ch('g1', 'ga', { lang: 'ka', n: 12 })], { lang: 'ka', seed: 's', cap: 3 });
  assert.deepEqual(order.slice(0, 12).map((v) => v.id.slice(0, 2)), ['ga', 'ga', 'ga', 'ua', 'ua', 'ua', 'na', 'na', 'na', 'ea', 'ea', 'ea']);
  assert.equal(order.length, 48);
  const two = groupOrder([ch('e1', 'ea'), ch('e2', 'eb')], { seed: 's', cap: 2 });
  assert.deepEqual(new Set(two.slice(0, 2).map((v) => v.id.slice(0, 2))), new Set(['ea', 'eb']), 'channels take turns');
  assert.deepEqual(twoToOne([1, 2, 3, 4, 5], ['a', 'b']), [1, 2, 'a', 3, 4, 'b', 5]);
  assert.deepEqual(alternate([1, 2, 3], ['a']), [1, 'a', 2, 3]);
});

test('channels: no-speech channels join every language; Georgian gets the Russian cartoons but not other Russian channels', () => {
  const list = [
    { id: `UC${'a'.repeat(22)}`, bands: ['3-5'], lang: 'ru', kind: 'cartoon' },
    { id: `UC${'b'.repeat(22)}`, bands: ['3-5'], lang: 'ru', kind: 'learn' },
    { id: `UC${'c'.repeat(22)}`, bands: ['3-5'], lang: 'none', kind: 'cartoon' },
    { id: `UC${'d'.repeat(22)}`, bands: ['3-5'], lang: 'ka', kind: 'learn' },
  ];
  assert.deepEqual(channelsFor(list, '3-5', 'ka').map((c) => c.id[2]), ['a', 'c', 'd']);
  assert.deepEqual(channelsFor(list, '3-5', 'en').map((c) => c.id[2]), ['c']);
  assert.deepEqual(channelsFor(list, '3-5', 'ru').map((c) => c.id[2]), ['a', 'b', 'c']);
});

test('screen header: only a screened list counts; bad ids in it are ignored', () => {
  assert.equal(screenedParts({ channels: {} }).ok, false);
  assert.equal(screenedParts(null).ok, false);
  const p = screenedParts({ screened: { version: 1, suspended: [`UC${'a'.repeat(22)}`, 'UCbad', 7], drop: [vid('d', 1), 'bad id', null] } });
  assert.equal(p.ok, true);
  assert.deepEqual([...p.suspended], [`UC${'a'.repeat(22)}`]);
  assert.deepEqual(p.drop, [vid('d', 1)]);
});

// ---- the runtime: fail closed ----

const A = `UC${'a'.repeat(22)}`, B = `UC${'b'.repeat(22)}`, C = `UC${'c'.repeat(22)}`;
function fakeExtension(files) {
  const asked = [], removed = [], cleared = [];
  let listener = null;
  const api = {
    runtime: { id: 'me', getURL: (p) => `ext://kg/${p}`, onMessage: { addListener: (f) => { listener = f; } } },
    storage: { local: { set: async () => {}, remove: async (k) => { removed.push(...k); } } },
    alarms: { clear: async (n) => { cleared.push(n); return true; } },
  };
  const ctx = { api, ready: Promise.resolve(), getConfig: () => ({ ageBand: '9-12', lang: 'en', focusMode: true, band: {} }), onConfig: () => {}, feedTopics: () => null };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const rel = String(url).replace('ext://kg/', '');
    if (String(url).startsWith('ext://kg/') && files[rel]) return { ok: true, json: async () => JSON.parse(JSON.stringify(files[rel])) };
    throw new Error('no network in this test');
  };
  initVideos(ctx);
  const ask = (msg) => new Promise((res) => listener(msg, { id: 'me' }, res));
  return { ask, asked, removed, cleared, restore: () => { globalThis.fetch = realFetch; } };
}
// Dated today: since P2-418 (G13) a review without a date, or older than 180 days, offers nothing.
const AT = new Date().toISOString();
const shipped = (screened) => ({
  'data/channels.json': { channels: [
    { id: A, bands: ['9-12'], lang: 'en', kind: 'learn', pri: 2 },
    { id: B, bands: ['9-12'], lang: 'en', kind: 'learn', pri: 0 },
    { id: C, bands: ['9-12'], lang: 'en', kind: 'learn', pri: 0 },
  ] },
  'data/videos.json': { ...(screened ? { screened: { version: SCREEN_VERSION, at: AT, suspended: [C], drop: [vid('xa', 9)] } } : {}), channels: {
    [A]: Array.from({ length: 6 }, (_, i) => ({ id: vid('aa', i), title: `A ${i}`, channel: 'A', published: '2026-12-01' })),
    [B]: Array.from({ length: 6 }, (_, i) => ({ id: vid('bb', i), title: `B ${i}`, channel: 'B', published: '2026-12-01' })),
    [C]: Array.from({ length: 6 }, (_, i) => ({ id: vid('cc', i), title: `C ${i}`, channel: 'C', published: '2026-12-01' })),
  } },
  'data/values-videos.json': { ...(screened ? { screened: { version: SCREEN_VERSION, at: AT, suspended: [], drop: [vid('xv', 1)] } } : {}), videos: vals('vv', 4) },
});

test('runtime: nothing is asked of YouTube; the grid, the side column and the curated list come from the screened lists only', async () => {
  const x = fakeExtension(shipped(true));
  try {
    const grid = await x.ask({ type: 'kg:focus:videos', ageBand: '9-12', lang: 'en', limit: 12 });
    assert.equal(grid.videos.length, 12);
    assert.equal(grid.saved, false);
    assert.equal(grid.stale, false);
    assert.ok(grid.videos.every((v) => /^(aa|bb|vv)/.test(v.id)), 'only screened, not suspended');
    const side = await x.ask({ type: 'kg:focus:side', ageBand: '9-12', lang: 'en', exclude: [vid('aa', 0)] });
    assert.ok(side.videos.length >= 8 && side.videos.every((v) => /^(aa|bb|vv)/.test(v.id) && v.id !== vid('aa', 0)));
    const cur = await x.ask({ type: 'kg:focus:channels', ageBand: '9-12' });
    assert.deepEqual(cur.channels.map((c) => c.id), [A, B]);
    assert.deepEqual(cur.blocked.sort(), [vid('xa', 9), vid('xv', 1)].sort());
    assert.ok(x.asked.length > 0 && x.asked.every((u) => u.startsWith('ext://kg/data/')), x.asked.join(' '));
    assert.deepEqual(x.removed.sort(), ['kg.b.feeds', 'kg.b.shorts']);
    assert.deepEqual(x.cleared, ['kg-b-videos']);
  } finally { x.restore(); }
});

test('runtime: lists without a screen header are not used at all', async () => {
  const x = fakeExtension(shipped(false));
  try {
    const grid = await x.ask({ type: 'kg:focus:videos', ageBand: '9-12', lang: 'en', limit: 12 });
    assert.deepEqual(grid.videos, []);
    const cur = await x.ask({ type: 'kg:focus:channels', ageBand: '9-12' });
    assert.deepEqual(cur.videos, []);
  } finally { x.restore(); }
});

test('runtime: a screen header without a date offers nothing (P2-418, G13)', async () => {
  for (const name of ['data/videos.json', 'data/values-videos.json']) {
    const files = shipped(true);
    delete files[name].screened.at;
    const x = fakeExtension(files);
    try {
      const grid = await x.ask({ type: 'kg:focus:videos', ageBand: '9-12', lang: 'en', limit: 12 });
      assert.deepEqual(grid.videos, [], name);
      const cur = await x.ask({ type: 'kg:focus:channels', ageBand: '9-12' });
      assert.deepEqual(cur.videos, [], name);
    } finally { x.restore(); }
  }
});

test('runtime: curated 3-5 pages get every screened id and nothing else; blocked ids and suspended channels never show (review M2, S1, N4)', async () => {
  const files = shipped(true);
  files['data/videos.json'].screened.drop.push(vid('aa', 5)); // failed the screen in one list
  files['data/values-videos.json'].videos.push({ ...vals('vs', 1)[0], channelId: C }, { ...vals('vb', 1)[0], id: vid('aa', 5) });
  const x = fakeExtension(files);
  try {
    const cur = await x.ask({ type: 'kg:focus:channels', ageBand: '9-12' });
    assert.equal(cur.screenedOnly, true);
    const want = [0, 1, 2, 3, 4].map((i) => vid('aa', i)).concat([0, 1, 2, 3, 4, 5].map((i) => vid('bb', i)), [0, 1, 2, 3].map((i) => vid('vv', i)));
    assert.deepEqual([...cur.videos].sort(), want.sort());
    const out = (v) => v.id === vid('aa', 5) || /^(vs|cc)/.test(v.id);
    const grid = await x.ask({ type: 'kg:focus:videos', ageBand: '9-12', lang: 'en', limit: 12 });
    assert.ok(grid.videos.length === 12 && !grid.videos.some(out), grid.videos.map((v) => v.id).join(' '));
    const side = await x.ask({ type: 'kg:focus:side', ageBand: '9-12', lang: 'en' });
    assert.ok(side.videos.length >= 8 && !side.videos.some(out));
  } finally { x.restore(); }
});

test('the 3-5 page shows and plays only screened videos when the background sends its list (review M2)', () => {
  const fctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../../ext/content/focus-youtube.js', import.meta.url), 'utf8'), fctx);
  const { curatedItemOk, curatedWatchVerdict } = fctx.__kgFocusYt;
  const allowed = new Set(['aaaaaaaaaa1']), blocked = new Set(['bbbbbbbbbb1']);
  const item = (o) => curatedItemOk({ channelOk: true, allowed, blocked, screenedOnly: true, ...o });
  assert.equal(item({ vid: 'aaaaaaaaaa1' }), true, 'screened, picked channel');
  assert.equal(item({ vid: 'cccccccccc1' }), false, 'picked channel, never screened');
  assert.equal(item({ vid: '' }), false, 'no video link');
  assert.equal(item({ vid: 'aaaaaaaaaa1', channelOk: false }), false, 'other channel');
  assert.equal(item({ vid: 'aaaaaaaaaa1', shorts: true }), false, 'a Short');
  assert.equal(item({ vid: 'bbbbbbbbbb1' }), false, 'failed the screen');
  assert.equal(item({ vid: 'cccccccccc1', screenedOnly: false }), true, 'without a screened list: the channel decides');
  let asked = 0;
  const watch = (vidId, screenedOnly = true) => curatedWatchVerdict({ vid: vidId, allowed, blocked, screenedOnly, byChannel: () => { asked++; return 'ok'; } });
  assert.equal(watch('aaaaaaaaaa1'), 'ok');
  assert.equal(watch('cccccccccc1'), 'block', 'a curated channel\'s unscreened video does not play');
  assert.equal(watch('bbbbbbbbbb1'), 'block');
  assert.equal(asked, 0, 'the channel is not asked with a screened list');
  assert.equal(watch('cccccccccc1', false), 'ok');
  assert.equal(watch('bbbbbbbbbb1', false), 'block', 'blocked stays blocked');
  const src = readFileSync(new URL('../../ext/content/focus-youtube.js', import.meta.url), 'utf8');
  assert.match(src, /curatedOnly = r\.screenedOnly === true;/);
  assert.match(src, /const verdict = curatedWatchVerdict\(\{ vid, allowed: curatedVids, blocked: curatedBlocked, screenedOnly: curatedOnly,/);
  assert.match(src, /if \(curatedItemOk\(\{ channelOk: good, shorts: [^)]+\), vid: wv \? wv\[1\] : '', allowed: curatedVids, blocked: curatedBlocked, screenedOnly: curatedOnly \}\)\)/);
});

// ---- the watch page reader (tools/yt-public.mjs) ----

const VD = { videoId: 'abcdefghijk', title: 'How bridges work', shortDescription: 'Beams and arches.', keywords: ['bridges'], channelId: A, author: 'Builders', lengthSeconds: '300' };
const MF = { playerMicroformatRenderer: { isFamilySafe: true, category: 'Education', publishDate: '2026-12-01T00:00:00-08:00' } };
const player = (ps, more = {}) => ({ videoDetails: VD, microformat: MF, playabilityStatus: ps, ...more });

test('watchFields and wallOf: an age gate is a verdict; a sign-in or not-a-bot page never is (review M1)', () => {
  const ok = player({ status: 'OK' });
  assert.deepEqual({ ...watchFields(ok), desc: '' }, { id: 'abcdefghijk', title: 'How bridges work', desc: '', keywords: ['bridges'], channelId: A, channel: 'Builders',
    lengthSec: 300, live: false, familySafe: true, category: 'Education', published: '2026-12-01', ageGate: false, playable: true });
  assert.equal(wallOf(ok), '');
  for (const ps of [{ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' }, { status: 'AGE_VERIFICATION_REQUIRED' }, { status: 'AGE_CHECK_REQUIRED' },
    { status: 'CONTENT_CHECK_REQUIRED', reason: 'The following content may contain suicide or self-harm topics.' },
    { status: 'LOGIN_REQUIRED', errorScreen: { playerErrorMessageRenderer: { reason: { simpleText: 'Sign in to confirm your age' }, subreason: { runs: [{ text: 'This video may be inappropriate for some users.' }] } } } },
    { status: 'UNPLAYABLE', reason: 'This video is age-restricted' }]) {
    assert.equal(watchFields(player(ps)).ageGate, true, JSON.stringify(ps));
    assert.equal(wallOf(player(ps)), '', JSON.stringify(ps));
  }
  const bot = { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you\u2019re not a bot', errorScreen: { playerErrorMessageRenderer: { subreason: { simpleText: 'This helps protect our community.' } } } };
  assert.equal(wallOf(player(bot)), 'bot');
  assert.equal(watchFields(player(bot)).ageGate, false, 'the bot page is not an age gate');
  assert.equal(wallOf({ playabilityStatus: bot }), 'bot', 'even without the video details');
  assert.equal(watchFields({ playabilityStatus: bot }), null);
  const members = { status: 'LOGIN_REQUIRED', reason: 'Join this channel to get access to members-only content like this video.' };
  assert.equal(wallOf(player(members)), 'sign-in');
  assert.equal(watchFields(player(members)).ageGate, false);
  const gone = player({ status: 'ERROR', reason: 'Video unavailable' });
  assert.equal(wallOf(gone), '');
  assert.equal(watchFields(gone).playable, false);
  assert.equal(watchFields(gone).ageGate, false);
  assert.equal(watchFields(player({ status: 'OK' }, { videoDetails: { ...VD, isLiveContent: true } })).live, true, 'recorded streams stay out');
  assert.equal(watchFields(player({ status: 'OK' }, { videoDetails: { ...VD, videoId: 'bad' } })), null);
});

test('watchMeta: a not-a-bot page and HTTP 429 ask us to slow down; a sign-in page is unreadable; an age gate is read', async () => {
  const realFetch = globalThis.fetch;
  const pageWith = (p, status = 200) => async () => ({ ok: status === 200, status, text: async () => `<script>var ytInitialPlayerResponse = ${JSON.stringify(p)};var meta = {};</script>` });
  const { watchMeta } = await import('../../tools/yt-public.mjs');
  const err = async (p, status) => { globalThis.fetch = pageWith(p, status); try { await watchMeta('abcdefghijk'); return null; } catch (e) { return e; } };
  try {
    let e = await err(player({ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you\u2019re not a bot' }));
    assert.ok(e && e.slow === true, 'not-a-bot: slow down');
    e = await err(player({ status: 'OK' }), 429);
    assert.ok(e && e.slow === true && /HTTP 429/.test(e.message), 'HTTP 429: slow down');
    e = await err(player({ status: 'OK' }), 500);
    assert.ok(e && !e.slow, 'HTTP 500: unreadable, no wait');
    e = await err(player({ status: 'LOGIN_REQUIRED', reason: 'This video is private. Sign in if you have been granted access.' }));
    assert.ok(e && !e.slow && /sign-in/.test(e.message), 'other sign-in: unreadable');
    globalThis.fetch = pageWith(player({ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' }));
    assert.equal((await watchMeta('abcdefghijk')).ageGate, true);
    globalThis.fetch = pageWith(player({ status: 'OK' }));
    assert.equal((await watchMeta('abcdefghijk')).playable, true);
  } finally { globalThis.fetch = realFetch; }
});

// ---- the shipped lists ----

const SHIPPED_V = read('../../shared/videos.json'), SHIPPED_VAL = read('../../shared/values-videos.json');
const CHANNELS = read('../../shared/channels.json').channels;

test('shipped lists passed the current screen with all three term lists (review M3: on every machine)', () => {
  for (const [name, f] of [['videos.json', SHIPPED_V], ['values-videos.json', SHIPPED_VAL]]) {
    assert.ok(f.screened && f.screened.version === SCREEN_VERSION, `${name}: screen version ${f.screened && f.screened.version}`);
    for (const l of ['topics', 'build', 'private']) assert.ok(f.screened.lists.includes(l), `${name}: screened without the ${l} list`);
    assert.equal(screenedProblem(f), '', name);
  }
});

test('shipped videos: only listed, not suspended channels; every title passes the lists', () => {
  const ids = new Set(CHANNELS.map((c) => c.id)), pri = new Map(CHANNELS.map((c) => [c.id, Number(c.pri) || 0]));
  const sus = new Set(SHIPPED_V.screened.suspended);
  const full = createScreen({ topics: TOPICS, publicTerms: BUILD });
  for (const [id, list] of Object.entries(SHIPPED_V.channels)) {
    assert.ok(ids.has(id), `${id} is not in channels.json`);
    assert.ok(!sus.has(id), `${id} is suspended but ships`);
    for (const v of list) assert.equal(full.screen(page(v.title), { vetted: pri.get(id) >= 1 }).ok, true, `${id}: ${v.title}`);
  }
  for (const v of SHIPPED_VAL.videos) assert.equal(full.screen(page(v.title), { vetted: pri.get(v.channelId) >= 1 }).ok, true, v.title);
});

test('screenedProblem: what the build refuses (review M3)', () => {
  const ok = { screened: { version: SCREEN_VERSION, lists: ['topics', 'build', 'private'] } };
  assert.equal(screenedProblem(ok), '');
  assert.match(screenedProblem({ channels: {} }), /not been screened/);
  assert.match(screenedProblem(null), /not been screened/);
  assert.match(screenedProblem({ screened: { version: SCREEN_VERSION - 1, lists: ['topics', 'build', 'private'] } }), /screen version/);
  const pubOnly = { screened: { version: SCREEN_VERSION, lists: ['topics', 'build'] } };
  assert.match(screenedProblem(pubOnly), /without the private term list/);
  assert.equal(screenedProblem(pubOnly, { allowPublicOnly: true }), '', 'a dev build may take it');
  assert.match(screenedProblem({ screened: { version: SCREEN_VERSION, lists: ['private'] } }, { allowPublicOnly: true }), /without the topics term list/);
  assert.match(screenedProblem({ screened: { version: SCREEN_VERSION } }), /without the topics/);
});

test('the build refuses such lists before copying anything; public-only lists only in a dev build', () => {
  const src = readFileSync(new URL('../../tools/build-ext.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{ screenedProblem \} from '\.\/screen-lib\.mjs';/);
  const check = src.indexOf("for (const f of ['videos.json', 'values-videos.json'])"), copy = src.indexOf("mkdirSync(join(EXT, 'data')");
  assert.ok(check > 0 && check < copy, 'the check runs before the copy');
  assert.match(src.slice(check, copy), /const why = screenedProblem\(readJSON\(join\(SHARED, f\)\), \{ allowPublicOnly: publicOnly \}\);\s+if \(why\) fail\(/);
  assert.match(src.slice(0, check), /if \(publicOnly && !devOnly\) fail\(/);
});
