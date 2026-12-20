// feed parser on a saved real feed, Shorts filter, channel mixing, channel choice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseFeed, shortFromLink, dropShorts, mixVideos, channelsFor, decodeEntities, pool, sideColumn, mergeLists, SIDE_MIN, SIDE_MAX } from '../../ext/background/videos.js';
import vm from 'node:vm';

const FIX = new URL('../e2e/fixtures-b/', import.meta.url);
const xml = readFileSync(new URL('feed-sesame.xml', FIX), 'utf8');

test('parses a real YouTube channel feed (Sesame Street, saved 3 Nov 2026)', () => {
  const f = parseFeed(xml);
  assert.equal(f.channelId, 'UCoookXUzPciGrEZEXmh4Jjg');
  assert.equal(f.title, 'Sesame Street');
  assert.equal(f.videos.length, 15);
  const v = f.videos[0];
  assert.equal(v.id, '1FqWyIumLZs');
  assert.match(v.title, /^Elmo's Favorite Nursery Rhymes/);
  assert.equal(v.channel, 'Sesame Street');
  assert.equal(v.published, Date.parse('2026-11-01T12:30:08+00:00'));
  assert.equal(v.short, false);
  assert.equal(f.videos[1].short, true); // r65hiAj3k94 is linked as /shorts/
  for (const x of f.videos) { assert.match(x.id, /^[\w-]{11}$/); assert.ok(!('description' in x)); }
});

test('rejects things that are not feeds and survives hostile text', () => {
  assert.equal(parseFeed('<html><body>consent</body></html>'), null);
  assert.equal(parseFeed(null), null);
  const evil = '<feed><entry><yt:videoId>abcdefghijk</yt:videoId><title>&lt;img src=x onerror=alert(1)&gt; &amp;#38; ok</title>' +
    '<link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk"/><author><name>A&amp;B</name></author><published>bad</published></entry>' +
    '<entry><yt:videoId>../../etc/pa</yt:videoId></entry></feed>';
  const f = parseFeed(evil);
  assert.equal(f.videos.length, 1);
  assert.equal(f.videos[0].title, '<img src=x onerror=alert(1)> &#38; ok'); // text only: the grid sets textContent
  assert.equal(f.videos[0].channel, 'A&B');
  assert.equal(f.videos[0].published, 0);
});

test('decodes numeric and named entities, drops invalid code points', () => {
  assert.equal(decodeEntities('&#x10D3;&#4304; &quot;x&quot; &apos;y&apos; &bogus; &#0; &#xD800;'), 'და "x" \'y\' &bogus;  ');
});

test('Shorts filter: link says it, cache answers the rest, unknown is dropped', () => {
  assert.equal(shortFromLink('https://www.youtube.com/shorts/r65hiAj3k94'), true);
  assert.equal(shortFromLink('https://www.youtube.com/watch?v=1FqWyIumLZs'), false);
  assert.equal(shortFromLink('https://example.com/watch?v=1FqWyIumLZs'), null);
  assert.equal(shortFromLink(''), null);
  const f = parseFeed(xml);
  const kept = dropShorts(f.videos);
  assert.equal(kept.length, f.videos.filter((v) => v.short === false).length);
  assert.ok(kept.length >= 5 && kept.length < 15, `kept ${kept.length}`);
  assert.ok(!kept.some((v) => v.id === 'r65hiAj3k94'));
  const vids = [{ id: 'aaaaaaaaaaa', short: null }, { id: 'bbbbbbbbbbb', short: null }, { id: 'ccccccccccc', short: null }];
  assert.deepEqual(dropShorts(vids, { aaaaaaaaaaa: false, bbbbbbbbbbb: true }).map((v) => v.id), ['aaaaaaaaaaa']);
});

test('mixing: one busy channel cannot fill the grid; newest first; own language first', () => {
  const mk = (ch, n, start, step = 3600e3) => Array.from({ length: n }, (_, i) => ({ id: `${ch}${String(i).padStart(10 - ch.length + 1, '0')}`.slice(0, 11).padEnd(11, 'x'), channelId: ch, published: start - i * step }));
  const now = Date.parse('2026-11-03T00:00:00Z');
  const busy = { channelId: 'A', lang: 'en', videos: mk('A', 15, now, 60e3) };
  const quiet1 = { channelId: 'B', lang: 'en', videos: mk('B', 3, now - 86400e3) };
  const quiet2 = { channelId: 'C', lang: 'ru', videos: mk('C', 3, now - 5 * 86400e3) };
  const out = mixVideos([busy, quiet1, quiet2], { limit: 6, lang: 'en' });
  assert.equal(out.length, 6);
  const count = (c) => out.filter((v) => v.channelId === c).length;
  assert.deepEqual([count('A'), count('B'), count('C')], [2, 2, 2]);
  assert.equal(out[0].channelId, 'A');
  const ru = mixVideos([busy, quiet1, quiet2], { limit: 3, lang: 'ru' });
  assert.equal(ru[0].channelId, 'C'); // the child's language leads each round
  assert.equal(new Set(out.map((v) => v.id)).size, out.length);
  const dup = mixVideos([{ channelId: 'A', videos: [busy.videos[0]] }, { channelId: 'B', videos: [busy.videos[0]] }], { limit: 5 });
  assert.equal(dup.length, 1);
  assert.equal(mixVideos([], { limit: 4 }).length, 0);
  const real = mixVideos([{ channelId: 'UCoookXUzPciGrEZEXmh4Jjg', lang: 'en', videos: dropShorts(parseFeed(xml).videos) }], { limit: 4 });
  assert.equal(real.length, 4);
  assert.ok(real[0].published >= real[1].published);
});

// P2-367: channels without speech (lang 'none') join every language, and Georgian also gets the Russian cartoons.
test('channels for a band: its language, channels without speech and English; Georgian also the Russian cartoons; valid ids only', () => {
  const data = JSON.parse(readFileSync(new URL('../../shared/channels.json', import.meta.url), 'utf8')).channels;
  const en = channelsFor(data, '3-5', 'en');
  const ru = channelsFor(data, '3-5', 'ru');
  const ka = channelsFor(data, '3-5', 'ka');
  assert.ok(en.length > 0 && en.every((c) => c.bands.includes('3-5') && (c.lang === 'en' || c.lang === 'none')));
  assert.ok(en.some((c) => c.lang === 'en'));
  assert.ok(ka.filter((c) => c.lang === 'ru').every((c) => c.kind === 'cartoon') && ka.some((c) => c.lang === 'ru'));
  assert.ok(ru.length > en.length && ru.some((c) => c.lang === 'ru'));
  assert.ok(ka.length > en.length && ka.some((c) => c.lang === 'ka'));
  assert.equal(channelsFor([{ id: 'bad', bands: ['3-5'], lang: 'en' }], '3-5', 'en').length, 0);
  for (const band of ['3-5', '6-8', '9-12', '13-15', '16-17']) assert.ok(channelsFor(data, band, 'en').length >= 3, band);
});

test('pool runs at most n jobs at once', async () => {
  let live = 0, peak = 0;
  const r = await pool([1, 2, 3, 4, 5, 6, 7], 3, 0, async (x) => { live++; peak = Math.max(peak, live); await new Promise((s) => setTimeout(s, 5)); live--; if (x === 4) throw new Error('x'); return x * 2; });
  assert.equal(peak, 3);
  assert.deepEqual(r, [2, 4, 6, undefined, 10, 12, 14]);
});

// ---- the watch page's side column (P2-294): allow-list only, fixed size, daily rotation ----
const DATA = new URL('../../ext/data/', import.meta.url);
const readData = (n) => JSON.parse(readFileSync(new URL(n, DATA), 'utf8'));
const CHANNELS = readData('channels.json').channels, BUILTIN = readData('videos.json').channels, VALUES = readData('values-videos.json').videos;
const BANDS = readData('age-bands.json').bands.map((b) => b.id);
const tsb = {}; tsb.globalThis = tsb;
vm.runInNewContext(readFileSync(new URL('../../ext/content/topics.js', import.meta.url), 'utf8'), tsb);
const FEED_T = tsb.KGTopics.create(JSON.parse(readFileSync(new URL('../../shared/topics.json', import.meta.url), 'utf8')), { feed: true });
const sideOffline = (band, lang, opts = {}) => {
  const list = channelsFor(CHANNELS, band, lang);
  return { list, out: sideColumn(mergeLists(list, {}, BUILTIN, FEED_T), VALUES, { band, lang, day: '2026-11-30', topics: FEED_T, ...opts }) };
};

test('side column offline: built-in list alone gives 8-12 approved videos for every band and language, no doubles, nothing filtered', () => {
  for (const band of BANDS) {
    for (const lang of ['en', 'ka', 'ru']) {
      const { list, out } = sideOffline(band, lang);
      const allowed = new Set();
      for (const c of list) for (const v of BUILTIN[c.id] || []) allowed.add(v.id);
      for (const v of VALUES) if (Array.isArray(v.bands) && v.bands.includes(band)) allowed.add(v.id);
      assert.ok(out.length >= SIDE_MIN && out.length <= SIDE_MAX, `${band}/${lang}: ${out.length}`);
      assert.equal(new Set(out.map((v) => v.id)).size, out.length, `${band}/${lang}: doubles`);
      for (const v of out) {
        assert.match(v.id, /^[\w-]{11}$/);
        assert.ok(allowed.has(v.id), `${band}/${lang}: ${v.id} is not on the allow-list`);
        assert.equal(FEED_T.matchTitle(`${v.title} ${v.channel}`).hit, false, `${band}/${lang}: ${v.title}`);
        assert.deepEqual(Object.keys(v).sort(), ['channel', 'id', 'title']);
      }
    }
  }
});

test('side column leaves out the video being watched and any excluded id', () => {
  const { out } = sideOffline('9-12', 'en');
  const cur = out[0].id, other = out[3].id;
  const again = sideOffline('9-12', 'en', { exclude: [cur, other, 'not-an-id!'] }).out;
  assert.ok(again.length >= SIDE_MIN);
  assert.ok(!again.some((v) => v.id === cur || v.id === other));
});

const sid = (p, i) => `${p}${String(i).padStart(11 - p.length, '0')}`;
const chanList = (cid, lang, n, p) => ({ channelId: cid, lang, videos: Array.from({ length: n }, (_, i) => ({ id: sid(p, i), title: `Counting song ${p}${i}`, channel: cid, published: 0 })) });

test('side column: invalid ids, other bands\' approved videos and unpicked channels never appear', () => {
  const lists = [chanList('UCa', 'en', 6, 'a'), { channelId: 'UCb', lang: 'en', videos: [{ id: 'bad id', title: 'x' }, { id: 'short', title: 'y' }, { id: sid('b', 1), title: 7 }] }];
  const values = [
    ...Array.from({ length: 6 }, (_, i) => ({ id: sid('v', i), title: `Fable ${i}`, channel: 'V', channelId: `UCv${i}`, bands: ['9-12'], lang: 'en' })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: sid('o', i), title: `Older ${i}`, channel: 'O', channelId: `UCo${i}`, bands: ['13-15'], lang: 'en' })),
    { id: '../../etc/x', title: 'evil', channel: 'E', channelId: 'UCe', bands: ['9-12'], lang: 'en' },
  ];
  const out = sideColumn(lists, values, { band: '9-12', lang: 'en', day: 'd' });
  assert.ok(out.length >= SIDE_MIN);
  for (const v of out) assert.match(v.id, /^[av]0+\d+$/, v.id);
  // mergeLists only reads the picked channels: a feed cached for any other channel is ignored
  const merged = mergeLists([{ id: 'UCa', lang: 'en' }], { UCa: { videos: [] }, UCzz: { videos: [{ id: sid('z', 1), title: 'not picked' }] } }, {});
  assert.deepEqual(merged.map((l) => l.channelId), ['UCa']);
  assert.ok(!sideColumn(merged, [], { band: '9-12', day: 'd' }).some((v) => v.id === sid('z', 1)));
});

test('side column drops titles the fixed rules catch, from channels and from the approved pool', () => {
  const bad = 'Halloween costume party';
  assert.equal(FEED_T.matchTitle(bad).hit, true);
  const lists = [chanList('UCa', 'en', 8, 'a')];
  lists[0].videos[2].title = bad;
  const values = Array.from({ length: 6 }, (_, i) => ({ id: sid('v', i), title: i === 1 ? 'yoga for kids' : `Fable ${i}`, channel: 'V', channelId: `UCv${i}`, bands: ['6-8'], lang: 'en' }));
  const out = sideColumn(lists, values, { band: '6-8', lang: 'en', day: 'd', topics: FEED_T, n: 12 });
  assert.ok(out.length >= SIDE_MIN);
  assert.ok(!out.some((v) => v.id === sid('a', 2) || v.id === sid('v', 1)));
});

test('side column size is fixed between 8 and 12 whatever is asked', () => {
  const lists = [chanList('UCa', 'en', 20, 'a'), chanList('UCb', 'en', 20, 'b')];
  assert.equal(sideColumn(lists, [], { band: '9-12', day: 'd', n: 3 }).length, 8);
  assert.equal(sideColumn(lists, [], { band: '9-12', day: 'd', n: 500 }).length, 12);
  assert.equal(sideColumn(lists, [], { band: '9-12', day: 'd', n: 'x' }).length, 10);
  assert.equal(sideColumn(lists, [], { band: '9-12', day: 'd' }).length, 10);
  assert.deepEqual(sideColumn([], [], { band: '9-12' }), []);
  assert.deepEqual(sideColumn(null, null), []);
});

test('side column: same day gives the same list, other days rotate; channels take turns', () => {
  const a = sideOffline('9-12', 'en').out.map((v) => v.id);
  assert.deepEqual(sideOffline('9-12', 'en').out.map((v) => v.id), a);
  const days = ['2026-12-01', '2026-12-02', '2026-12-03'].map((day) => sideOffline('9-12', 'en', { day }).out.map((v) => v.id).join());
  assert.ok(days.some((d) => d !== a.join()));
  const lists = [chanList('UCa', 'en', 10, 'a'), chanList('UCb', 'en', 10, 'b'), chanList('UCc', 'en', 10, 'c')];
  const out = sideColumn(lists, [], { band: '9-12', day: 'd', n: 9 });
  for (const p of ['a', 'b', 'c']) assert.equal(out.filter((v) => v.id.startsWith(p)).length, 3);
});
