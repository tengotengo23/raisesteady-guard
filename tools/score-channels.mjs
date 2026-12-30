#!/usr/bin/env node
// RaiseSteady Guard (P2-294): scores YouTube channels for the recommended feed by fixed rules, so the
// channel list (shared/channels.json) is built the same way every time. Public data only, no API key:
// a channel's About page and Videos tab (tools/yt-public.mjs) and its public RSS feed. No outside code.
//
// Usage: node tools/score-channels.mjs [seeds.txt] [@handle | UC... ...] [--out dir] [--cache dir] [--offline]
//                                       [--concurrency 3] [--model] [--rubric path]
//   seeds.txt   : one channel per line (@handle, UC id or a youtube.com link; # comments allowed)
//   --out dir   : where channel-scores.json and channel-scores.md go (default: the current folder)
//   --cache dir : keep each channel's raw pages there (re-runs read them instead of asking again)
//   --offline   : score from the cache only
//   --model     : also ask a model for a 0-10 "presenter and tone" judgement (needs the key file
//                 ~/Developer/keys/anthropic-server.txt and --rubric path; off by default; the rule score
//                 never depends on it; the key is read, never printed)
//
// The rule score (0-100) and its reasons are bare rule ids. Hard outs (one is enough; the score is then 0):
//   institutional  the channel is a public broadcaster, a legacy network, an agency or one of their studio brands
//   topic-main     the Guard filter categories (shared/topics.json) match a large share of titles and About
//   shorts-heavy   more than a third of the last 30 uploads are Shorts
//   hook-format    a large share of titles are consumption-and-hook formats (unboxing, challenge, prank...)
//   dead           nothing uploaded in 12 months
//   no-upload-dates  no dated upload could be read (page or feed unreadable): scored 0, not 45
// Pluses and minuses: long-form-cadence, long-form-some, theme-fit, craft-fit, independent, mid-size, big-brand,
//   first-person, named-person, plain-titles, hype-titles, topic-some, shorts-some, quiet (see RULES below).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { HEADERS, initialData, videosFrom, agoToDate } from './yt-public.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = path.join(ROOT, 'shared');
const CH_RE = /^UC[\w-]{22}$/;
const clean = (s, n = 400) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const DAY = 86400000;

// ---- fixed word lists (neutral ids; the words are matched on the channel name and handle) ----
// Publisher types that are not independent creators: public broadcasters, legacy networks, government agencies
// and their science and children's arms, big-media explainer brands and their studios.
export const INSTITUTIONAL = [
  'pbs', 'bbc', 'cbeebies', 'bitesize', 'gpb', 'nat ?geo', 'national geographic', 'discovery', 'animal planet', 'smithsonian',
  'nasa', 'noaa', 'ted-?ed', 'tedx', 'scishow', 'complexly', 'crash ?course', 'kika', 'zdf', 'kqed', 'wnet',
  'cnn', 'itv', 'channel 4', 'deutsche welle', 'france tv', 'nhk', 'vox', 'wired', 'buzzfeed', 'disney', 'nickelodeon',
  'nick jr', 'cartoon network', 'netflix', 'hbo', 'mtv', 'warner', 'paramount', 'sony', 'viacom', 'sesame', 'd billions',
  'natural history museum', 'science museum', 'british museum', 'museum', 'university', 'institute', 'institution',
  'college', 'harvard', 'stanford', 'yale', 'princeton', 'columbia', 'oxford', 'cambridge', 'government', 'ministry', 'penguin', 'random house',
  'scholastic', 'hachette', 'common sense media', 'be smart', 'insider science', 'россия', 'первый канал', 'нтв', 'стс', 'карусель', 'мультиландия', 'союзмультфильм', 'рутуб',
];
// Short names that are also ordinary words or letters ("Little Fox", "Ted's Workshop", "mit" in German): they count
// only as the whole channel name or handle, or next to a network word ("Fox Kids", "Sky News", "TED Talks", "MIT OpenCourseWare").
export const INSTITUTIONAL_SHORT = [
  'fox', 'sky', 'ted', 'rt', 'abc', 'nbc', 'cbs', 'cbc', 'dw', 'rai', 'arte', 'esa', 'nih', 'cdc', 'mit', 'ard', 'sbs',
  'rte', 'rté', 'nova', 'vice', 'insider', 'universal', 'national',
];
const NETWORK_WORDS = 'news|kids?|tv|sports?|one|two|arts|nature|documentar\\w*|earth|science|learning|classics?|español|deutsch|russia|america|australia|network|channels?|studios?|digital|media|business|history|family|junior|jr|talks?|play|alpha|opencourseware|learn|films?|board|world|international|latino|conversations';
const INST_FULL_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${INSTITUTIONAL.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
const INST_SHORT_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${INSTITUTIONAL_SHORT.join('|')})[ _.-]?(?:${NETWORK_WORDS})(?![\\p{L}\\p{N}])`, 'iu');
const INST_WHOLE_RE = new RegExp(`^(?:${INSTITUTIONAL_SHORT.join('|')})$`, 'iu');
/** True when a channel name or handle names an institutional publisher. Pure. */
export function isInstitutional(name, handle) {
  const h = String(handle || '').replace(/^@/, '');
  const n = String(name || '').trim();
  return [n, h].some((t) => INST_FULL_RE.test(t) || INST_SHORT_RE.test(t) || INST_WHOLE_RE.test(t.replace(/[^\p{L}\p{N}]+/gu, '')));
}
// Hook formats (titles): consumption, bait and overstimulation.
export const HOOK_RE = /unboxing|unbox|satisfying|toy haul|surprise eggs?|full episodes?|episode compilation|(?:\$[\d,.]+k?|\d+ ?(?:hours?|days?|minutes?|layers?|foods?)|slime|food|eating|spicy|viral|vs\.? \w+|hot|ice|no) challenge\b|challenge (?:accepted|gone wrong)|\b(?:extreme|impossible|last to)\b[^|]{0,30}\bchallenge\b|\bprank|gone wrong|last to leave|\bgiveaway|\btiktok|\broblox|\bminecraft|\bfortnite|\basmr\b|\breacts? to\b|mukbang|try not to|\b24 hours?\b|\b100 layers|\bvs\.? .* vs\b|челлендж|пранк|трейлер|распаковка|анбоксинг|тик ?ток|роблокс|майнкрафт|реакция на|ყველა სერია|შავი პარასკევ/iu;
// Hyped titles: all-caps runs, stacked marks, shock words.
export const HYPE_RE = /!{2,}|\?!|!\?|you won'?t believe|insane|shocking|mind[- ]?blowing|\bomg\b|\bepic\b|craziest|\b(?:[A-ZА-Я]{4,}[ ,:!?-]+){3,}|🤯|😱|🔥/u;
// What the feed is for (public, neutral words): making, building, repairing, explaining, reading aloud, drawing,
// music, gardening, cooking, teaching. en, ru, ka.
export const CRAFT_WORDS = [
  'make', 'making', 'maker', 'build', 'building', 'built', 'repair', 'fix', 'restore', 'explain', 'explained', 'how',
  'why', 'read', 'reading', 'story', 'stories', 'book', 'draw', 'drawing', 'paint', 'sketch', 'music', 'piano', 'guitar',
  'violin', 'song', 'garden', 'gardening', 'farm', 'cook', 'cooking', 'bake', 'recipe', 'teach', 'lesson', 'learn',
  'math', 'maths', 'physics', 'engineering', 'experiment', 'science', 'history', 'nature', 'craft', 'woodwork',
  'workshop', 'forge', 'sew', 'knit', 'homeschool', 'family', 'kids', 'children',
  'делаем', 'мастер', 'строим', 'ремонт', 'объясня', 'почему', 'как', 'читаем', 'сказк', 'рассказ', 'книг', 'рису',
  'музык', 'пианино', 'гитар', 'сад', 'огород', 'готовим', 'рецепт', 'урок', 'учим', 'математик', 'физик', 'истори',
  'природ', 'эксперимент', 'семья', 'дети', 'детей',
  'ვაკეთებთ', 'ვაშენებთ', 'რატომ', 'როგორ', 'ზღაპ', 'წიგნ', 'ვკითხულობ', 'ვხატავთ', 'ხატვა', 'მუსიკ', 'ფორტეპიანო',
  'გიტარ', 'ბაღ', 'ვამზადებთ', 'რეცეპტ', 'გაკვეთილ', 'ვსწავლობთ', 'მათემატიკ', 'ფიზიკ', 'ისტორი', 'ბუნებ',
  'ექსპერიმენტ', 'ოჯახ', 'ბავშვ',
];
const STOP = new Set(['for', 'kids', 'the', 'and', 'with', 'animated', 'story', 'stories', 'explained', 'мультфильм', 'для', 'детей', 'про', 'ბავშვებისთვის', 'ზღაპარი', 'ზღაპრები']);

// ---- rules: id -> points (the total is clamped to 0-100; any out -> 0) ----
export const RULES = {
  base: 40,
  'long-form-cadence': 15, 'long-form-some': 8, 'theme-fit': 12, 'craft-fit': 10, independent: 10, 'mid-size': 4,
  'size-unknown': 5, 'big-brand': 0, 'first-person': 10, 'named-person': 5, 'plain-titles': 5, 'hype-titles': -10,
  'topic-some': -12, 'shorts-some': -10, quiet: -10, 'short-videos': -8,
};
export const OUTS = ['institutional', 'topic-main', 'shorts-heavy', 'hook-format', 'dead', 'no-upload-dates'];

/** Theme words from shared/values-queries.json (every language), 4+ letters, minus stop words. Pure. */
export function themeWords(valuesQueries) {
  const out = new Set();
  for (const t of (valuesQueries && valuesQueries.themes) || []) for (const q of t.queries || []) {
    for (const w of String(q[2] || '').toLowerCase().split(/[^\p{L}]+/u)) if (w.length >= 4 && !STOP.has(w)) out.add(w);
  }
  return out;
}

/** 'en' | 'ru' | 'ka' | '' from the scripts used in the texts. Pure. */
export function languageGuess(texts) {
  const s = (Array.isArray(texts) ? texts : [texts]).join(' ');
  const ka = (s.match(/[Ⴀ-ჿ]/g) || []).length, cyr = (s.match(/[Ѐ-ӿ]/g) || []).length, lat = (s.match(/[a-z]/gi) || []).length;
  const total = ka + cyr + lat;
  if (!total) return '';
  if (ka / total > 0.25) return 'ka';
  if (cyr / total > 0.3) return 'ru';
  return lat / total > 0.5 ? 'en' : '';
}

/** "1.23M subscribers", "160K subscribers", "12,345 subscribers" -> a number; 0 when unknown. Pure. */
export function subsOf(text) {
  const m = /([\d.,]+)\s*([kmb])?\s*subscribers?/i.exec(String(text || ''));
  if (!m) return 0;
  const n = Number(m[1].replace(/,/g, '')) * (m[2] ? { k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] : 1);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/** The About page's facts from its ytInitialData: id, handle, name, about, subs, videoCount. Pure. */
export function parseAbout(data) {
  const md = ((data || {}).metadata || {}).channelMetadataRenderer || {};
  const id = CH_RE.test(md.externalId) ? md.externalId : '';
  const hm = /youtube\.com\/(@[\w.-]+)/i.exec(String(md.vanityChannelUrl || md.channelUrl || '')) || /"canonicalBaseUrl":"\/(@[\w.-]+)"/.exec(JSON.stringify(data || {}));
  const handle = hm ? hm[1] : '';
  // The header's metadata rows carry "N subscribers" and "N videos".
  // The header's own subscriberCountText comes first: the rows also list featured channels' counts (two channels read 7x low).
  const texts = [];
  const counted = [];
  const walk = (o, d) => {
    if (!o || typeof o !== 'object' || d > 30) return;
    if (Array.isArray(o)) { for (const x of o) walk(x, d + 1); return; }
    const sc = o.subscriberCountText;
    if (typeof sc === 'string') counted.push(sc);
    else if (sc && typeof sc === 'object') { if (typeof sc.simpleText === 'string') counted.push(sc.simpleText); if (typeof sc.content === 'string') counted.push(sc.content); }
    if (typeof o.content === 'string') texts.push(o.content);
    if (typeof o.simpleText === 'string') texts.push(o.simpleText);
    for (const v of Object.values(o)) walk(v, d + 1);
  };
  walk((data || {}).header, 0);
  const rowText = texts.find((t) => /subscribers?$/i.test(t.trim())) || '';
  const subsText = counted.find((t) => subsOf(t) > 0) || rowText;
  const a = subsOf(subsText), b = subsOf(rowText);
  const subsConflict = a && b && (a / b > 1.5 || b / a > 1.5) ? { header: a, rows: b } : null;
  const vidText = texts.find((t) => /videos?$/i.test(t.trim())) || '';
  const vm = /([\d.,]+)\s*([km])?\s*videos?/i.exec(vidText);
  const videoCount = vm ? Math.round(Number(vm[1].replace(/,/g, '')) * (vm[2] ? { k: 1e3, m: 1e6 }[vm[2].toLowerCase()] : 1)) : 0;
  return { id, handle, name: clean(md.title, 100), about: clean(md.description, 1500), subs: subsOf(subsText), subsConflict, videoCount };
}

const unxml = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
/** The RSS feed's entries: [{id, title, published}], newest first as the feed lists them. Pure. */
export function parseRss(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const id = (/<yt:videoId>([\w-]{11})<\/yt:videoId>/.exec(e) || [])[1];
    const title = clean(unxml((/<title>([\s\S]*?)<\/title>/.exec(e) || [])[1]), 200);
    const published = ((/<published>([^<]+)<\/published>/.exec(e) || [])[1] || '').slice(0, 10);
    if (id && title) out.push({ id, title, published });
  }
  return out;
}

/** The last uploads from the Videos tab (no Shorts) and the RSS feed (Shorts too): a video on the feed but not on
 *  the tab counts as a Short when the tab reaches back as far as the feed. [{id, title, lengthSec, date, short}],
 *  newest first, at most 30. Pure. */
export function uploads(tabVideos, rssEntries, now = Date.now()) {
  const byId = new Map();
  for (const v of tabVideos || []) byId.set(v.id, { id: v.id, title: v.title, lengthSec: v.lengthSec || 0, date: v.ago ? agoToDate(v.ago, now) : '', short: false });
  const tabDates = [...byId.values()].map((v) => v.date).filter(Boolean).sort();
  const oldestTab = tabDates[0] || '';
  for (const e of rssEntries || []) {
    const t = byId.get(e.id);
    if (t) { if (e.published) t.date = e.published; continue; }
    // Reaches the tab back this far? Then it is missing from the tab on purpose (a Short, a live or a premiere).
    const covered = !oldestTab || !e.published || e.published >= oldestTab;
    byId.set(e.id, { id: e.id, title: e.title, lengthSec: 0, date: e.published || '', short: covered });
  }
  return [...byId.values()].sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 30);
}

const share = (n, d) => (d ? n / d : 0);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const daysAgo = (date, now) => (date ? Math.round((now - Date.parse(date)) / DAY) : Infinity);

/**
 * The rule score of one channel. facts: {name, handle, about, subs, uploads: [{title, lengthSec, date, short}]}.
 * ctx: {matchTitle(text) -> {hit, terms}, themes: Set, now}. Returns {score, out, reasons, measures}. Pure.
 */
export function scoreChannel(facts, ctx) {
  const now = ctx.now || Date.now();
  const f = facts || {};
  const ups = Array.isArray(f.uploads) ? f.uploads : [];
  const reasons = [];
  const m = {};
  m.institutional = isInstitutional(f.name, f.handle) || /^(?:the )?official (?:youtube )?channel of (?:the )?(?:[\w' ]*)\b(?:pbs|bbc|nasa|smithsonian|discovery|national geographic)\b/i.test(f.about || '');
  if (m.institutional) reasons.push('institutional');

  // Guard filter categories on titles and About (a title is one unit, the About text is one unit).
  const units = ups.map((u) => u.title).concat(f.about ? [f.about] : []);
  const hits = units.filter((t) => ctx.matchTitle(t).hit).length;
  m.topicShare = share(hits, units.length);
  if (m.topicShare >= 0.2) reasons.push('topic-main');
  else if (m.topicShare >= 0.05) reasons.push('topic-some');

  m.shortsShare = share(ups.filter((u) => u.short).length, ups.length);
  if (ups.length >= 10 && m.shortsShare > 1 / 3) reasons.push('shorts-heavy');
  else if (m.shortsShare > 0.15) reasons.push('shorts-some');

  m.hookShare = share(ups.filter((u) => HOOK_RE.test(u.title)).length, ups.length);
  if (ups.length >= 5 && m.hookShare >= 0.2) reasons.push('hook-format');

  const dated = ups.filter((u) => u.date);
  m.newestDays = dated.length ? Math.min(...dated.map((u) => daysAgo(u.date, now))) : Infinity;
  if (dated.length && m.newestDays > 365) reasons.push('dead');
  if (!dated.length) reasons.push('no-upload-dates'); // nothing to judge cadence or life by: never a pass

  // Pluses.
  const longs = ups.filter((u) => !u.short && u.lengthSec > 0);
  m.medianLen = median(longs.map((u) => u.lengthSec));
  m.uploads90 = dated.filter((u) => !u.short && daysAgo(u.date, now) <= 90).length;
  if (m.medianLen >= 480 && m.uploads90 >= 6) reasons.push('long-form-cadence');
  else if (m.medianLen >= 360 && m.uploads90 >= 2) reasons.push('long-form-some');
  else if (longs.length && m.medianLen < 180) reasons.push('short-videos');
  if (dated.length && m.newestDays > 120 && m.newestDays <= 365) reasons.push('quiet');

  const text = `${f.about || ''} ${ups.map((u) => u.title).join(' ')}`.toLowerCase();
  const words = new Set(text.split(/[^\p{L}]+/u));
  m.themeHits = [...(ctx.themes || [])].filter((w) => words.has(w)).length;
  if (m.themeHits >= 3) reasons.push('theme-fit');
  m.craftHits = CRAFT_WORDS.filter((w) => text.includes(w)).length;
  if (m.craftHits >= 4) reasons.push('craft-fit');

  m.subs = f.subs || 0;
  if (!m.subs) reasons.push('size-unknown');
  else if (m.subs < 2e6) reasons.push('independent');
  else if (m.subs < 10e6) reasons.push('mid-size');
  else reasons.push('big-brand');

  const about = String(f.about || '');
  if (/(?:^|[^\p{L}])(?:i|i'm|i’m|my|me|we|our|я|мой|моя|мы|наш|მე|ჩემი|ჩვენ)(?![\p{L}])/iu.test(about)) reasons.push('first-person');
  // A person's name: two capitalised words, a "FirstName LastName" handle, or "with <Name>" in the About text.
  if (/^[A-ZА-ЯႠ-ჿ][\p{Ll}]+ [A-ZА-ЯႠ-ჿ][\p{Ll}]+$/u.test(f.name || '') || /(?:^|\s)(?:by|with|from|hosted by|hi,? i'?m|я|меня зовут|მე ვარ)\s+[A-ZА-ЯႠ-ჿ][\p{Ll}]+/u.test(about)) reasons.push('named-person');

  m.hypeShare = share(ups.filter((u) => HYPE_RE.test(u.title)).length, ups.length);
  if (ups.length >= 5 && m.hypeShare >= 0.3) reasons.push('hype-titles');
  else if (ups.length >= 5 && m.hypeShare <= 0.05) reasons.push('plain-titles');

  const out = reasons.filter((r) => OUTS.includes(r));
  let score = RULES.base;
  for (const r of reasons) if (!OUTS.includes(r)) score += RULES[r] || 0;
  score = out.length ? 0 : Math.max(0, Math.min(100, Math.round(score)));
  return { score, out, reasons, measures: m };
}

// ---- network (build time only) ----
async function page(url) {
  const r = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
const seedPath = (seed) => (CH_RE.test(seed) ? `channel/${seed}` : `${seed.startsWith('@') ? seed : '@' + seed}`);

/** The public facts of one channel: About page, Videos tab, RSS feed (cached when a cache folder is given). */
export async function fetchFacts(seed, { cache = '', offline = false } = {}) {
  const key = seed.replace(/[^\w@.-]/g, '_');
  const rd = (n) => { const p = cache && path.join(cache, `${key}.${n}`); return p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; };
  const wr = (n, s) => { if (cache) fs.writeFileSync(path.join(cache, `${key}.${n}`), s); };
  const get = async (n, url) => { let s = rd(n); if (!s) { if (offline) throw new Error(`not cached: ${n}`); s = await page(url); wr(n, s); } return s; };
  const aboutHtml = await get('about.html', `https://www.youtube.com/${seedPath(seed)}/about?hl=en&persist_hl=1`);
  const about = parseAbout(initialData(aboutHtml) || {});
  if (!about.id) throw new Error('no channel id on the About page');
  const tabHtml = await get('videos.html', `https://www.youtube.com/channel/${about.id}/videos?hl=en&persist_hl=1`);
  const tab = videosFrom(initialData(tabHtml) || {}, { channelName: about.name, channelId: about.id });
  let rss = [];
  try { rss = parseRss(await get('rss.xml', `https://www.youtube.com/feeds/videos.xml?channel_id=${about.id}`)); } catch { /* feed off: Shorts share unknown */ }
  const ups = uploads(tab, rss);
  return { seed, ...about, handle: about.handle || (seed.startsWith('@') ? seed : ''), uploads: ups, lang: languageGuess([about.name, about.about, ...ups.map((u) => u.title)]) };
}

// Optional model pass: a 0-10 judgement on presenter and tone, from the private rubric (never stored here).
async function modelPass(facts, rubric, key) {
  const body = {
    model: 'claude-opus-5-5', max_tokens: 200,
    system: 'You judge YouTube channels for a children\'s learning feed by the rubric given. Answer with JSON only: {"score": 0-10, "why": "one short sentence"}.',
    messages: [{ role: 'user', content: `Rubric:\n${rubric}\n\nChannel: ${facts.name} (${facts.handle})\nAbout: ${facts.about}\nSubscribers: ${facts.subs || 'unknown'}\nLast titles:\n${facts.uploads.slice(0, 20).map((u) => `- ${u.title}${u.short ? ' [short]' : ''}`).join('\n')}` }],
  };
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`model HTTP ${r.status}`);
  const j = await r.json();
  const text = ((j.content || []).find((c) => c.type === 'text') || {}).text || '';
  const m = /\{[\s\S]*\}/.exec(text);
  const parsed = m ? JSON.parse(m[0]) : {};
  return { score: Math.max(0, Math.min(10, Number(parsed.score) || 0)), why: clean(parsed.why, 200) };
}

/** The Markdown table of a scored list. Pure. */
export function renderMd(rows, built) {
  const lines = [`# Channel scores (tools/score-channels.mjs, ${built})`, '', `${rows.length} channels, ranked by rule score; 0 = a hard out (the out ids come first in the reasons).`, '',
    '| # | score | model | channel | id | lang | subs | uploads/90d | median min | shorts | reasons |', '|---|---|---|---|---|---|---|---|---|---|---|'];
  rows.forEach((r, i) => {
    const mm = r.measures || {};
    lines.push(`| ${i + 1} | ${r.score} | ${r.model ? r.model.score : ''} | ${r.name} (${r.handle}) | ${r.id} | ${r.lang} | ${mm.subs || '?'} | ${mm.uploads90 ?? ''} | ${mm.medianLen ? Math.round(mm.medianLen / 60) : ''} | ${mm.shortsShare != null ? Math.round(mm.shortsShare * 100) + '%' : ''} | ${[...r.out, ...r.reasons.filter((x) => !r.out.includes(x))].join(' ')} |`);
  });
  return lines.join('\n') + '\n';
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };
  const flag = (name) => argv.includes(name);
  const OUT = path.resolve(arg('--out', '.'));
  const CACHE = arg('--cache', '') ? path.resolve(arg('--cache', '')) : '';
  const OFFLINE = flag('--offline');
  const CONC = Math.max(1, Math.min(6, Number(arg('--concurrency', 3)) || 3));
  const RUBRIC = arg('--rubric', '');
  const KEY_FILE = path.join(os.homedir(), 'Developer', 'keys', 'anthropic-server.txt');
  const MODEL = flag('--model') && RUBRIC && fs.existsSync(KEY_FILE);
  if (flag('--model') && !MODEL) console.log('[score-channels] model pass skipped (needs --rubric path and the key file)');
  const seeds = [];
  const skip = new Set(['--out', '--cache', '--concurrency', '--rubric', '--model', '--offline']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (skip.has(a)) { if (a !== '--model' && a !== '--offline') i++; continue; }
    if (/^@|^UC[\w-]{22}$/.test(a)) seeds.push(a);
    else if (fs.existsSync(a)) for (const line of fs.readFileSync(a, 'utf8').split('\n')) {
      const s = line.replace(/#.*/, '').trim(); if (!s) continue;
      const m = /youtube\.com\/(@[\w.-]+|channel\/(UC[\w-]{22}))/.exec(s);
      seeds.push(m ? (m[2] || m[1]) : s.split(/\s+/)[0]);
    }
  }
  if (!seeds.length) { console.error('no seeds'); process.exit(2); }
  if (CACHE) fs.mkdirSync(CACHE, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });

  const require = createRequire(import.meta.url);
  require(path.join(ROOT, 'ext', 'content', 'topics.js'));
  const topics = globalThis.KGTopics.create(JSON.parse(fs.readFileSync(path.join(SHARED, 'topics.json'), 'utf8')), { feed: true });
  const ctx = { matchTitle: (t) => topics.matchTitle(t), themes: themeWords(JSON.parse(fs.readFileSync(path.join(SHARED, 'values-queries.json'), 'utf8'))), now: Date.now() };
  const key = MODEL ? fs.readFileSync(KEY_FILE, 'utf8').trim() : '';
  const rubric = MODEL ? fs.readFileSync(RUBRIC, 'utf8') : '';

  const rows = [], failed = [], warnings = [];
  let next = 0;
  async function worker() {
    while (next < seeds.length) {
      const seed = seeds[next++];
      try {
        const facts = await fetchFacts(seed, { cache: CACHE, offline: OFFLINE });
        const s = scoreChannel(facts, ctx);
        if (facts.subsConflict) warnings.push(`${facts.handle || seed}: header says ${facts.subsConflict.header} subscribers, the rows say ${facts.subsConflict.rows}; the header count is used`);
        const row = { id: facts.id, handle: facts.handle, name: facts.name, lang: facts.lang, score: s.score, out: s.out, reasons: s.reasons, measures: { ...s.measures, uploads: facts.uploads.length }, seed };
        if (MODEL && !s.out.length) { try { row.model = await modelPass(facts, rubric, key); } catch (e) { row.model = { score: null, why: `failed: ${e.message}` }; } }
        rows.push(row); process.stdout.write(s.out.length ? 'x' : '.');
      } catch (e) { failed.push(`${seed}: ${e.message}`); process.stdout.write('!'); }
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  process.stdout.write('\n');
  const seen = new Set();
  const ranked = rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).sort((a, b) => b.score - a.score || (b.model ? b.model.score : 0) - (a.model ? a.model.score : 0) || a.name.localeCompare(b.name));
  const built = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(OUT, 'channel-scores.json'), JSON.stringify({ built, rules: RULES, outs: OUTS, channels: ranked, failed }, null, 1) + '\n');
  fs.writeFileSync(path.join(OUT, 'channel-scores.md'), renderMd(ranked, built) + (failed.length ? `\nNot read (${failed.length}):\n${failed.map((f) => `- ${f}`).join('\n')}\n` : ''));
  console.log(`[score-channels] ${ranked.length} scored (${ranked.filter((r) => r.out.length).length} out), ${failed.length} failed -> ${OUT}/channel-scores.{json,md}`);
  if (failed.length) console.log(`  ${failed.join('\n  ')}`);
  if (warnings.length) console.log(`[score-channels] ${warnings.length} subscriber-count disagreements:\n  ${warnings.join('\n  ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
