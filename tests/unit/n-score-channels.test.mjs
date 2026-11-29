// RaiseSteady Guard (P2-294): the pure parts of tools/score-channels.mjs on fixtures; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { parseAbout, parseRss, uploads, languageGuess, subsOf, scoreChannel, themeWords, renderMd, OUTS, RULES, isInstitutional, HOOK_RE } from '../../tools/score-channels.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sandbox = {}; sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ext', 'content', 'topics.js'), 'utf8'), sandbox);
const topics = sandbox.KGTopics.create(JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'topics.json'), 'utf8')), { feed: true });
const themes = themeWords(JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'values-queries.json'), 'utf8')));
const NOW = Date.parse('2026-11-29T12:00:00Z');
const ctx = { matchTitle: (t) => topics.matchTitle(t), themes, now: NOW };
const day = (n) => new Date(NOW - n * 86400000).toISOString().slice(0, 10);

// Fixture: the shape of a channel About page's ytInitialData (metadata and header rows only).
const aboutData = {
  metadata: { channelMetadataRenderer: { title: 'Jane Maker', externalId: 'UCabcdefghijklmnopqrstuv', vanityChannelUrl: 'http://www.youtube.com/@JaneMaker', description: "Hi, I'm Jane. I build furniture in my garage workshop and explain how every tool works." } },
  header: { pageHeaderRenderer: { content: { pageHeaderViewModel: { metadata: { contentMetadataViewModel: { metadataRows: [
    { metadataParts: [{ text: { content: '@JaneMaker' } }] },
    { metadataParts: [{ text: { content: '812K subscribers' } }, { text: { content: '1.2K videos' } }] },
  ] } } } } } },
};
const rssXml = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
<entry><yt:videoId>aaaaaaaaaa1</yt:videoId><title>How a dovetail joint works &amp; why</title><published>2026-11-20T10:00:00+00:00</published></entry>
<entry><yt:videoId>aaaaaaaaaa2</yt:videoId><title>Quick tip #shorts</title><published>2026-11-18T10:00:00+00:00</published></entry>
<entry><yt:videoId>aaaaaaaaaa3</yt:videoId><title>Building a bookshelf from one board</title><published>2026-11-10T10:00:00+00:00</published></entry>
</feed>`;
const tab = [
  { id: 'aaaaaaaaaa1', title: 'How a dovetail joint works & why', lengthSec: 900, ago: '9 days ago' },
  { id: 'aaaaaaaaaa3', title: 'Building a bookshelf from one board', lengthSec: 1200, ago: '2 weeks ago' },
  { id: 'aaaaaaaaaa4', title: 'Fixing a wobbly chair', lengthSec: 700, ago: '1 month ago' },
];

test('parseAbout reads id, handle, name, about, subscribers and video count from the header rows', () => {
  const a = parseAbout(aboutData);
  assert.equal(a.id, 'UCabcdefghijklmnopqrstuv');
  assert.equal(a.handle, '@JaneMaker');
  assert.equal(a.name, 'Jane Maker');
  assert.equal(a.subs, 812000);
  assert.equal(a.videoCount, 1200);
  assert.match(a.about, /garage workshop/);
  assert.deepEqual(parseAbout({}), { id: '', handle: '', name: '', about: '', subs: 0, subsConflict: null, videoCount: 0 });
});

test('subsOf handles K, M and plain counts', () => {
  assert.equal(subsOf('1.23M subscribers'), 1230000);
  assert.equal(subsOf('160K subscribers'), 160000);
  assert.equal(subsOf('12,345 subscribers'), 12345);
  assert.equal(subsOf('1.2K videos'), 0);
});

test('parseRss keeps id, unescaped title and date', () => {
  const r = parseRss(rssXml);
  assert.equal(r.length, 3);
  assert.deepEqual(r[0], { id: 'aaaaaaaaaa1', title: 'How a dovetail joint works & why', published: '2026-11-20' });
  assert.deepEqual(parseRss(''), []);
});

test('uploads merges the Videos tab and the feed: feed-only items in the tab range count as Shorts', () => {
  const u = uploads(tab, parseRss(rssXml), NOW);
  assert.equal(u.length, 4);
  assert.equal(u[0].id, 'aaaaaaaaaa1');
  assert.equal(u[0].date, '2026-11-20'); // the exact feed date wins over the "ago" text
  const short = u.find((x) => x.id === 'aaaaaaaaaa2');
  assert.equal(short.short, true);
  assert.equal(u.filter((x) => !x.short).length, 3);
});

test('languageGuess by script', () => {
  assert.equal(languageGuess(['How things work', 'Building a shed']), 'en');
  assert.equal(languageGuess('Как устроен мир: простая физика'), 'ru');
  assert.equal(languageGuess('ზღაპრები ბავშვებისთვის'), 'ka');
  assert.equal(languageGuess(''), '');
});

const maker = (over = {}) => ({
  name: 'Jane Maker', handle: '@JaneMaker', subs: 812000,
  about: "Hi, I'm Jane. I build furniture in my garage workshop and explain how every tool works. Honesty, courage and patience: a story in every build.",
  uploads: Array.from({ length: 20 }, (_, i) => ({ id: `v${i}`, title: ['How a dovetail joint works', 'Building a bookshelf', 'Fixing a wobbly chair', 'Why wood moves', 'Drawing the plan for a desk'][i % 5] + ` ${i}`, lengthSec: 900 + i * 10, date: day(3 + i * 4), short: false })),
  ...over,
});

test('an independent maker with long-form cadence scores high and has no out', () => {
  const s = scoreChannel(maker(), ctx);
  assert.deepEqual(s.out, []);
  assert.ok(s.score >= 80, `score ${s.score} reasons ${s.reasons}`);
  for (const r of ['long-form-cadence', 'craft-fit', 'independent', 'first-person', 'named-person', 'plain-titles']) assert.ok(s.reasons.includes(r), r);
  assert.ok(s.reasons.every((r) => RULES[r] !== undefined || OUTS.includes(r)));
});

test('institutional publishers are a hard out by name or handle, word-bounded', () => {
  assert.deepEqual(scoreChannel(maker({ name: 'PBS Space Time', handle: '@pbsspacetime' }), ctx).out, ['institutional']);
  assert.equal(scoreChannel(maker({ name: 'SciShow Kids', handle: '@SciShowKids' }), ctx).score, 0);
  assert.deepEqual(scoreChannel(maker({ name: 'BBC Earth', handle: '@bbcearth' }), ctx).out, ['institutional']);
  assert.deepEqual(scoreChannel(maker({ name: 'Nat Geo Kids', handle: '@NatGeoKids' }), ctx).out, ['institutional']);
  assert.deepEqual(scoreChannel(maker({ name: 'TED-Ed', handle: '@TEDEd' }), ctx).out, ['institutional']);
  assert.deepEqual(scoreChannel(maker({ name: 'NASA Goddard', handle: '@NASAGoddard' }), ctx).out, ['institutional']);
  // "abc" inside a word does not count; "Veritasium" is not on the list.
  assert.deepEqual(scoreChannel(maker({ name: 'Fabcraft', handle: '@fabcraft' }), ctx).out, []);
  assert.deepEqual(scoreChannel(maker({ name: 'Veritasium', handle: '@veritasium' }), ctx).out, []);
});

test('filter categories as the main subject are an out; a small share is a minus', () => {
  const dark = maker({ uploads: maker().uploads.map((u, i) => (i < 8 ? { ...u, title: `Yoga for kids: morning flow ${i}` } : u)) });
  const s = scoreChannel(dark, ctx);
  assert.ok(s.out.includes('topic-main'), s.reasons.join(' '));
  const some = maker({ uploads: maker().uploads.map((u, i) => (i < 2 ? { ...u, title: `Halloween special ${i}` } : u)) });
  const t = scoreChannel(some, ctx);
  assert.deepEqual(t.out, []);
  assert.ok(t.reasons.includes('topic-some'));
});

test('Shorts over a third, hook formats and dead channels are outs', () => {
  const shorts = maker({ uploads: maker().uploads.map((u, i) => (i < 8 ? { ...u, short: true, lengthSec: 0 } : u)) });
  assert.ok(scoreChannel(shorts, ctx).out.includes('shorts-heavy'));
  const hook = maker({ uploads: maker().uploads.map((u, i) => (i < 5 ? { ...u, title: `Toy unboxing challenge ${i}` } : u)) });
  assert.ok(scoreChannel(hook, ctx).out.includes('hook-format'));
  const dead = maker({ uploads: maker().uploads.map((u, i) => ({ ...u, date: day(400 + i * 4) })) });
  assert.ok(scoreChannel(dead, ctx).out.includes('dead'));
  const quiet = maker({ uploads: maker().uploads.map((u, i) => ({ ...u, date: day(200 + i * 4) })) });
  const q = scoreChannel(quiet, ctx);
  assert.deepEqual(q.out, []);
  assert.ok(q.reasons.includes('quiet'));
});

test('size bands and hyped titles move the score', () => {
  const big = scoreChannel(maker({ subs: 25e6 }), ctx);
  const small = scoreChannel(maker(), ctx);
  assert.ok(big.reasons.includes('big-brand') && small.reasons.includes('independent'));
  assert.ok(small.score > big.score);
  const hype = scoreChannel(maker({ uploads: maker().uploads.map((u, i) => (i < 8 ? { ...u, title: `INSANE BUILD GONE RIGHT!!! ${i}` } : u)) }), ctx);
  assert.ok(hype.reasons.includes('hype-titles'));
  assert.ok(hype.score < small.score);
  assert.ok(scoreChannel({ name: '', handle: '', about: '', uploads: [] }, ctx).score <= 100);
});

test('themeWords and renderMd', () => {
  assert.ok(themes.has('honesty') || themes.has('courage'));
  const md = renderMd([{ id: 'UCabcdefghijklmnopqrstuv', handle: '@JaneMaker', name: 'Jane Maker', lang: 'en', score: 90, out: [], reasons: ['independent'], measures: { subs: 812000, uploads90: 7, medianLen: 900, shortsShare: 0 } }], '2026-11-29');
  assert.match(md, /\| 1 \| 90 \| {2}\| Jane Maker \(@JaneMaker\) \| UCabcdefghijklmnopqrstuv \| en \| 812000 \| 7 \| 15 \| 0% \| independent \|/);
});

// Fix round (P2-294): institutional list gaps, short tokens only as whole words or network names.
test('institutional gaps closed: schools, publishers, broadcasters and the Russian state names', () => {
  for (const [name, handle] of [['MIT OpenCourseWare', '@mitocw'], ['Harvard University', '@harvard'], ['Scholastic', '@Scholastic'], ['KiKA', '@kika'], ['Natural History Museum', '@NaturalHistoryMuseum'], ['Crash Course Kids', '@crashcoursekids'], ['Disney Junior', '@disneyjunior'], ['Fox Kids', '@FoxKids'], ['Sky News', '@SkyNews'], ['TED Talks', '@TED'], ['RT Documentary', '@RTDocumentary'], ['ABC Australia', '@abcaustralia'], ['DW Kids', '@dwkids'], ['NOVA PBS', '@novapbs']]) {
    assert.ok(isInstitutional(name, handle), `${name} should be institutional`);
    assert.deepEqual(scoreChannel(maker({ name, handle }), ctx).out, ['institutional'], name);
  }
});

test('short tokens inside ordinary names are not institutional', () => {
  for (const [name, handle] of [['Little Fox Crafts', '@littlefoxcrafts'], ["Ted's Workshop", '@tedsworkshop'], ['Sky Blue Crafts', '@skybluecrafts'], ['Basteln mit Anna', '@bastelnmitanna'], ['Art for Kids Hub', '@ArtforKidsHub'], ['Robert Murray-Smith', '@robertmurraysmith'], ['Fabcraft', '@fabcraft'], ['Nova the Painter', '@novathepainter'], ['Mister Ted Reads', '@misterted']]) {
    assert.equal(isInstitutional(name, handle), false, `${name} should not be institutional`);
    assert.deepEqual(scoreChannel(maker({ name, handle }), ctx).out, [], name);
  }
});

test('no dated uploads: score 0 with the reason no-upload-dates, never a default 45', () => {
  const undated = maker({ uploads: maker().uploads.map((u) => ({ ...u, date: '' })) });
  const r = scoreChannel(undated, ctx);
  assert.deepEqual(r.out, ['no-upload-dates']);
  assert.equal(r.score, 0);
  assert.ok(OUTS.includes('no-upload-dates'));
  const none = scoreChannel(maker({ uploads: [] }), ctx);
  assert.ok(none.out.includes('no-upload-dates'));
  assert.equal(none.score, 0);
});

test('parseAbout prefers the header subscriberCountText and flags a row that disagrees', () => {
  const data = JSON.parse(JSON.stringify(aboutData));
  data.header.pageHeaderRenderer.content.pageHeaderViewModel.subscriberCountText = { content: '1.75M subscribers' };
  data.header.pageHeaderRenderer.content.pageHeaderViewModel.metadata.contentMetadataViewModel.metadataRows[1].metadataParts[0].text.content = '242K subscribers';
  const a = parseAbout(data);
  assert.equal(a.subs, 1750000);
  assert.deepEqual(a.subsConflict, { header: 1750000, rows: 242000 });
  // Agreeing counts: no conflict; a plain string header also works.
  data.header.pageHeaderRenderer.content.pageHeaderViewModel.subscriberCountText = '240K subscribers';
  const b = parseAbout(data);
  assert.equal(b.subs, 240000);
  assert.equal(b.subsConflict, null);
  assert.equal(parseAbout(aboutData).subsConflict, null);
});

test('HOOK_RE: "challenge" counts only in bait phrasing', () => {
  for (const t of ['Coding Challenge #178: Snake game', 'The Marshmallow Challenge explained', 'Weekly Drawing Challenge: a tree', 'Our maths challenge for November']) assert.equal(HOOK_RE.test(t), false, t);
  for (const t of ['$100 Slime Challenge', '24 Hours Challenge in a box fort', 'Last To Leave Challenge wins $10,000', 'Spicy Food Challenge gone wrong', 'Extreme Hide and Seek Challenge', 'Challenge accepted!']) assert.equal(HOOK_RE.test(t), true, t);
  const fine = maker({ uploads: maker().uploads.map((u, i) => (i < 6 ? { ...u, title: `Coding Challenge #${i}: fractals` } : u)) });
  assert.equal(scoreChannel(fine, ctx).out.includes('hook-format'), false);
});
