import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cachedPosts, parsePosts, refreshBlog, blogURL } from '../../ext/ui/blog.js';
import { TTL, RETRY, visibleItems } from '../../ext/ui/news.js';
import { resolveConfig } from '../../ext/background/config.js';
import { familyChannel } from '../../ext/background/videos.js';
import { reasonFor, buildRules, RULE_ID } from '../../ext/background/guard.js';

const read = file => JSON.parse(readFileSync(new URL('../../ext/' + file, import.meta.url)));
const { bands } = read('data/age-bands.json');
const post = (slug, date = '2025-01-01', lang = 'en') =>
  ({ '@type': 'BlogPosting', datePublished: date, url: blogURL(lang) + '/' + slug, headline: 'Reading & listening' });
const index = (...hasPart) => '<script type="application/ld+json">!</script><script type="application/ld+json">' +
  JSON.stringify({ '@type': 'CollectionPage', hasPart }) + '</script>';

test('Only published first-party articles are shown, once each, newest first', async () => {
  const items = await parsePosts(index(post('a'), post('next','2026-10-11'), post('b','2025-05-02'), post('a'),
    post('bad','2025-02-29'), post('c?utm=1'), post('d/../help'), post('e',undefined,'ru'),
    { ...post('hidden'), headline: '<img src=x>' }, { ...post('fake'), url: 'https://raisesteady.com.invalid/blogs/e' }),
    'en','2026-10-10');
  assert.deepEqual(items.map(i => i.link), ['b','a'].map(s => post(s).url));
  assert.equal(await parsePosts('x'.repeat(262145), 'en'), null);
  assert.equal(await parsePosts('<html>offline</html>', 'en'), null);
  assert.equal((await parsePosts(index(...Array.from('abcdefgh', x => post(x))), 'en')).length, 5);
  assert.deepEqual(cachedPosts('ru', { lang:'en', articles:items }), []);
  assert.deepEqual(cachedPosts('en', { lang:'en', articles:[{...items[0], link:'javascript:alert()'}] }), []);
});

test('One dismissal follows a post across three languages', async () => {
  let hidden = [];
  for (const lang of ['en','ka','ru']) {
    const articles = await parsePosts(index(post('fresh', undefined, lang)), lang);
    assert.equal(visibleItems(articles,'2026-01-01',hidden).length, hidden.length ? 0 : 1);
    hidden = [articles[0].id];
    for (const key of ['blogTitle','newsHow']) assert.ok(read('i18n/core.' + lang + '.json')[key]);
  }
});

test('Off means no fetch. Failed refreshes keep previous articles and wait before retry', async () => {
  const state = {newsChoice:'off'};
  const storage = {get: async () => state, set: async value => Object.assign(state,value)};
  let calls = 0;
  const refresh = () => refreshBlog('en', state.blogCache, storage, async (url, request) => {
    calls++;
    assert.equal(url, 'https://raisesteady.com/blogs');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.referrerPolicy, 'no-referrer');
    assert.equal(request.redirect, 'error');
    return calls === 1 ? new Response(index(post('hello'))) : new Response('bad',{status:503});
  });
  assert.equal(await refresh(), false);
  assert.equal(calls, 0);
  state.newsChoice = 'on';
  assert.equal(await refresh(), true);
  await refresh();
  assert.equal(calls, 1);
  state.blogCache.fetched -= TTL + 1;
  await refresh();
  await refresh();
  assert.equal(calls, 2);
  state.blogCache.tried -= RETRY + 1;
  await refresh();
  assert.equal(calls, 3);
  assert.equal(state.blogCache.articles[0].link, post('hello').url);
});

test('Managed settings win, screening forces focus and Bible activities require age and consent', () => {
  const bible = 'UCVfwlh9XpX2Y_tQfjeln9QA';
  const yes = {screenedOnly:true, blockAI:true, bibleAllowed:true, focusMode:false};
  for (const band of bands) {
    const local = {...yes, ageBand:band.id};
    for (const cfg of [resolveConfig({bands,local}),resolveConfig({bands,managed:{ageBand:band.id},agent:yes})]) {
      assert.equal(cfg.band.youtubeMode, 'curated');
      assert.equal(cfg.focusMode,true);
      assert.equal(cfg.blockAI,true);
      assert.equal(familyChannel(bible,cfg),band.minAge >= 9);
    }
    const defaults = resolveConfig({bands,local,managed:{ageBand:band.id},agent:{}});
    assert.equal(defaults.band.youtubeMode,band.youtubeMode);
    assert.equal(defaults.blockAI,false);
    assert.equal(familyChannel(bible,defaults),false);
    assert.equal(familyChannel('another',defaults),true);
  }
});

test('Known AI, embedded chat and unscreened player routes are covered without blocking unrelated hosts', () => {
  const s = {allow:['chatgpt.com'], block:[], blockAI:true, shorts:'block', curated:true};
  assert.equal(reasonFor('chatgpt.com',s),'ai');
  assert.equal(reasonFor('gemini.google.com',s),'ai');
  assert.equal(reasonFor('chatgpt.com.example.org',s),null);
  assert.equal(reasonFor('chatgpt.com',{...s,blockAI:false}),null);
  assert.equal(reasonFor('www.youtube.com',s,'https://www.youtube.com/live/123'),'curated');
  const rule = id => buildRules(s).find(row => row.id === id);
  assert.ok(rule(RULE_ID.aiMain).priority > rule(RULE_ID.allow).priority);
  assert.ok(rule(RULE_ID.aiFrame).condition.resourceTypes.includes('sub_frame'));
  assert.ok(rule(RULE_ID.ytFrame).condition.requestDomains.includes('youtube-nocookie.com'));
});

import { observePlayer, playedID } from '../../ext/background/playback.js';
test('A visible playing watch page needs consent and two recent observations, without a playlist', () => {
  const url = 'https://www.youtube.com/watch?v=aBcD1234-_x';
  const sender = {url,frameId:0,tab:{url,active:true}};
  assert.equal(observePlayer(null,sender,0,false),null);
  for (const patch of [{frameId:1},{tab:{url,active:false}},{url:url+'&list=a'},{url:url+'X'}])
    assert.equal(observePlayer(null,{...sender,...patch},0,true),null);
  const a = observePlayer(null,sender,0,true);
  assert.equal(playedID(a,15000),null);
  const b = observePlayer(a,sender,15000,true);
  assert.equal(playedID(b,16000),'aBcD1234-_x');
  assert.equal(playedID(b,40000),null);
  assert.equal(playedID(observePlayer(a,sender,50000,true),50001),null);
});

// P2-418, Step 2: the sequence the parent's playback list rests on. Only the browser's own observations count:
// an open page alone is nothing, a played video is one ID however long it plays, and nothing is inferred after it stops.
test('Playback: open alone, 60 s of play, pause, seek, a second tab, then revoke and close', () => {
  const id = 'aBcD1234-_x', url = 'https://www.youtube.com/watch?v=' + id;
  const front = { url, frameId: 0, tab: { url, active: true } };
  const otherUrl = 'https://www.youtube.com/watch?v=zYxW9876-_q';
  const behind = { url: otherUrl, frameId: 0, tab: { url: otherUrl, active: false } };
  // Open alone: no heartbeat, nothing to report.
  assert.equal(playedID(null, 0), null);
  // 60 s of play, a heartbeat every 5 s: nothing before 10 s, then always the same one ID.
  let s = null;
  const early = [], seen = new Set();
  for (let at = 0; at <= 60000; at += 5000) {
    s = observePlayer(s, front, at, true);
    const got = playedID(s, at);
    if (at < 10000) early.push(got);
    else if (got) seen.add(got);
  }
  assert.deepEqual(early, [null, null]);
  assert.deepEqual([...seen], [id]);
  // A seek keeps the heartbeats coming, so the observation goes on from where it started.
  const seek = observePlayer(s, front, 63000, true);
  assert.equal(seek.since, s.since);
  assert.equal(playedID(seek, 63000), id);
  // Pause: the heartbeats stop and the background drops the sample; playing again needs 10 s again.
  const resumed = observePlayer(null, front, 90000, true);
  assert.equal(playedID(resumed, 95000), null);
  assert.equal(playedID(observePlayer(resumed, front, 100000, true), 100000), id);
  // A second video in a tab behind the front one is never observed.
  assert.equal(observePlayer(null, behind, 100000, true), null);
  // Revoke and close: no more heartbeats, so 20 s after the last one nothing is reported.
  assert.equal(playedID(observePlayer(resumed, front, 100000, true), 120001), null);
  // A heartbeat gap longer than 22 s starts over rather than joining two separate plays.
  assert.equal(observePlayer(resumed, front, 123000, true).since, 123000);
});
