#!/usr/bin/env node
// RaiseSteady Guard (P2-367): builds the two video lists the extension may suggest, through the video screen
// (tools/screen-lib.mjs). Every candidate's public watch page is read; only videos that pass are written.
//
//   node tools/update-videos.mjs --per 20 --out /tmp/x/candidates.json
//   node tools/screen-videos.mjs --in /tmp/x/candidates.json [--cache dir] [--report file.md] [--dry-run]
//
//   --in file          : channel candidates from update-videos.mjs (required)
//   --values file      : the values list to screen (default shared/values-videos.json, written back in place)
//   --cache dir        : keep each watch page's fields there for 7 days (re-runs read them instead of asking again)
//   --report file.md   : a per-channel report (and file.json with every result)
//   --transcripts dir  : optional <videoId>.txt files, read as a fourth field
//   --public-only      : build without the private term list (otherwise its absence stops the run)
//   --workers n        : pages read at once (default 1)
//   --spacing ms       : pause after each page read (default 3000)
//   --dry-run          : screen and report, write nothing
//
// Per channel: newest first, until 12 videos pass. A channel on a list's deny map, or one the channel watch takes out
// (screen-lib channelVerdict), loses every video in both lists and is named in the header's "suspended" list, which
// the extension honours. If more than a fifth of the pages cannot be read, nothing is written. When YouTube asks us to
// slow down (HTTP 429, or its not-a-bot page), every read waits: 2, 4, 6 ... up to 15 minutes; at the 12th such answer
// in a row the run stops and writes nothing (the cache keeps what was read, so the next run starts where this one
// ended). A sign-in page is never a verdict on a video: it counts as unreadable and is not cached.
// The values list keeps, under "held", the entries whose page could not be read, so the next run checks them again;
// an entry without a valid channelId is left out (the channel watch must see every video).
import { skipRecommendation } from '../ext/background/recommendation-filter.js';
import { isInstitutional } from './score-channels.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchMeta } from './yt-public.mjs';
import { createScreen, channelVerdict, SCREEN_VERSION } from './screen-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = path.join(ROOT, 'shared');
const arg = (name, def = '') => { const i = process.argv.indexOf(name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def; };
const has = (name) => process.argv.includes(name);
const IN = arg('--in');
const VALUES = path.resolve(arg('--values', path.join(SHARED, 'values-videos.json')));
const CACHE = arg('--cache');
const REPORT = arg('--report');
const TRANSCRIPTS = arg('--transcripts');
const DRY = has('--dry-run');
const PER_CHANNEL = 12;
const WORKERS = Math.max(1, Math.min(4, Number(arg('--workers', '1')) || 1));
const SPACING_MS = Math.max(500, Number(arg('--spacing', '3000')) || 3000);
const MAX_SLOWDOWNS = 12;
const CACHE_DAYS = 7;
const MAX_UNREADABLE = 0.2;
const MAX_DROP_LIST = 5000;
const ID_RE = /^[\w-]{11}$/;
const CH_RE = /^UC[\w-]{22}$/;

const die = (msg, code = 1) => { console.error(`[screen-videos] ${msg}`); process.exit(code); };
if (!IN) die('--in <candidates.json> is required (from tools/update-videos.mjs --out)');
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

const screen = createScreen(has('--public-only') ? { privateTerms: false } : {});
if (!screen.private && !has('--public-only')) die('the private term list was not found (GUARD_PRIVATE_TERMS); add --public-only to build with the public lists alone');
const channelList = readJSON(path.join(SHARED, 'channels.json')).channels || [];
const chan = new Map(channelList.map((c) => [c.id, c]));
const vettedOf = (id) => Number((chan.get(id) || {}).pri) >= 1;
const candidates = readJSON(IN).channels || {};
const valuesFile = readJSON(VALUES);
const shippedVideos = (() => { try { return readJSON(path.join(SHARED, 'videos.json')); } catch { return {}; } })();
if (CACHE) fs.mkdirSync(CACHE, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slow = { until: 0, streak: 0, total: 0 }; // HTTP 429 answers: the shared wait
/** A video's watch-page fields: from the cache when fresh, else the page (one retry). null when unreadable. */
async function metaOf(id) {
  const file = CACHE ? path.join(CACHE, `${id}.json`) : '';
  if (file && fs.existsSync(file)) {
    try {
      const c = readJSON(file);
      if (c.meta && Date.now() - Date.parse(c.at) < CACHE_DAYS * 864e5) return { meta: c.meta, cached: true };
    } catch { /* read again */ }
  }
  let meta = null, error = '';
  for (let i = 0; i < 2 && !meta; i++) {
    while (Date.now() < slow.until) await sleep(Math.min(5000, slow.until - Date.now()));
    try { meta = await watchMeta(id); slow.streak = 0; } catch (e) {
      error = e.message;
      if (e.slow || /HTTP 429/.test(error)) { // not a try: wait, then ask again
        slow.total++;
        if (++slow.streak >= MAX_SLOWDOWNS) die(`YouTube keeps asking us to slow down (${error}, ${slow.total} times): nothing written; run again later (the cache keeps what was read)`, 3);
        const wait = Math.min(15, 2 * slow.streak) * 60000;
        if (Date.now() + wait > slow.until) { slow.until = Date.now() + wait; console.error(`\n[screen-videos] ${error}: YouTube asks us to slow down; waiting ${wait / 60000} min`); }
        i--;
        continue;
      }
      if (i === 0) await sleep(2000);
    }
  }
  if (file && meta) fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), meta }));
  await sleep(SPACING_MS);
  return { meta, error };
}
const transcriptOf = (id) => {
  if (!TRANSCRIPTS) return '';
  const f = path.join(TRANSCRIPTS, `${id}.txt`);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
};
async function check(id, channelId, shownTitle = '') {
  const { meta, error } = await metaOf(id);
  // The page must belong to the channel we expect; a moved or re-uploaded video counts as unreadable.
  const page = meta && (!channelId || !meta.channelId || meta.channelId === channelId) ? meta : null;
  // The title we show is screened too when the page's differs (a translated page title, a renamed video).
  const own = page && shownTitle && shownTitle !== page.title ? { ...page, title: `${page.title} · ${shownTitle}` } : page;
  const r = screen.screen(own, { vetted: vettedOf(channelId), transcript: transcriptOf(id) });
  return { id, channelId, ...r, omit: isInstitutional(own?.channel || '', '') || skipRecommendation({ ...own, id, channelId, transcript: transcriptOf(id) }), published: own ? own.published : '', error: own ? '' : error || (meta ? 'other channel' : 'unreadable') };
}
async function pool(items, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } }));
}

// 1. Channel candidates: newest first, until PER_CHANNEL pass.
const feedResults = new Map(); // channelId -> [result], channel feed only
const passedFeed = {};
let done = 0;
const chIds = Object.keys(candidates).filter((id) => CH_RE.test(id));
await pool(chIds, async (ch) => {
  if (screen.deny[ch]) return;
  const list = (candidates[ch] || []).filter((v) => v && ID_RE.test(v.id) && !skipRecommendation(v,ch)).sort((a, b) => String(b.published || '').localeCompare(String(a.published || '')));
  const ok = [];
  for (const v of list) {
    if (ok.length >= PER_CHANNEL) break;
    const r = await check(v.id, ch, String(v.title || ''));
    if (!feedResults.has(ch)) feedResults.set(ch, []);
    feedResults.get(ch).push(r);
    if (r.ok && !r.omit) ok.push({ id: v.id, title: v.title, channel: v.channel, published: r.published || v.published || '' });
  }
  passedFeed[ch] = ok;
  process.stdout.write(`\r[screen-videos] channels ${++done}/${chIds.length}`);
});
process.stdout.write('\n');

// 2. The values list, with the entries a past run could not read (review S2). Each entry must name its channel (S3).
const valuesIn = [...(valuesFile.videos || []), ...(Array.isArray(valuesFile.held) ? valuesFile.held : [])]
  .filter((v, i, a) => v && ID_RE.test(v.id) && a.findIndex((w) => w && w.id === v.id) === i && !skipRecommendation(v));
const values = valuesIn.filter((v) => CH_RE.test(v.channelId || '') && !isInstitutional(v.channel || '', ''));
const noChannel = valuesIn.length - values.length;
const valueResults = new Map();
done = 0;
await pool(values, async (v) => {
  if (screen.deny[v.channelId]) return;
  const r = await check(v.id, v.channelId, String(v.title || ''));
  valueResults.set(v.id, r);
  if (++done % 20 === 0) process.stdout.write(`\r[screen-videos] values ${done}/${values.length}`);
});
process.stdout.write('\n');

// 3. The channel watch, over both lists.
const results = new Map(); // channelId -> [result] from both lists
for (const [id, list] of feedResults) results.set(id, [...list]);
for (const v of values) {
  const r = valueResults.get(v.id);
  if (r) { if (!results.has(v.channelId)) results.set(v.channelId, []); results.get(v.channelId).push(r); }
}
const suspended = {};
for (const id of new Set([...chIds, ...values.map((v) => v.channelId)])) if (id && screen.deny[id]) suspended[id] = 'deny';
for (const [id, list] of results) { const v = channelVerdict(list); if (v.out) suspended[id] = v.reason; }

const all = [...[...feedResults.values()].flat(), ...valueResults.values()];
const unreadable = all.filter((r) => r.fails.some((f) => f.cat === 'page' && (f.term === 'unreadable' || f.term === 'no-family-flag'))).length;
const rate = all.length ? unreadable / all.length : 1;
const contentDrops = (list) => list.filter((r) => !r.ok && r.fails.some((f) => f.cat !== 'page')).map((r) => r.id);
const prevDrop = (o) => (o && o.screened && Array.isArray(o.screened.drop) ? o.screened.drop.filter((x) => ID_RE.test(x)) : []);
const merge = (a, b) => [...new Set([...b, ...a])].slice(0, MAX_DROP_LIST);
// Review S1: a video that passes now, on a channel that is still in, leaves the drop lists of past runs.
const cleared = new Set(all.filter((r) => r.ok && !suspended[r.channelId]).map((r) => r.id));
const pastDrop = (o) => prevDrop(o).filter((x) => !cleared.has(x));
const at = new Date().toISOString();

const feedChannels = {};
for (const c of channelList) if (passedFeed[c.id] && passedFeed[c.id].length && !suspended[c.id]) feedChannels[c.id] = passedFeed[c.id];
const feedDrop = merge(pastDrop(shippedVideos), [...contentDrops([...feedResults.values()].flat()),
  ...Object.keys(suspended).flatMap((id) => (candidates[id] || []).map((v) => v.id))]);
const keptValues = values.filter((v) => { const r = valueResults.get(v.id); return r && r.ok && !r.omit && !suspended[v.channelId]; });
const unreadOnly = (r) => r && !r.ok && r.error !== 'other channel' && r.fails.every((f) => f.term === 'unreadable');
const heldValues = values.filter((v) => unreadOnly(valueResults.get(v.id)) && !suspended[v.channelId]);
const valuesDrop = merge(pastDrop(valuesFile), contentDrops([...valueResults.values()]).concat(values.filter((v) => suspended[v.channelId]).map((v) => v.id)));
const header = (checked, passed, drop) => ({
  version: SCREEN_VERSION, at, lists: screen.lists, checked, passed, unreadable: Math.round(rate * 1000) / 10 + '%',
  suspended: Object.keys(suspended).sort(), drop,
});
const feedChecked = [...feedResults.values()].reduce((n, l) => n + l.length, 0);
const feedPassed = Object.values(feedChannels).reduce((n, l) => n + l.length, 0);
const feedOut = {
  version: 1, note: 'Built by tools/update-videos.mjs and screened by tools/screen-videos.mjs (P2-367). Never edit by hand.',
  built: at.slice(0, 10), screened: header(feedChecked, feedPassed, feedDrop), channels: feedChannels,
};
const valuesOut = { ...valuesFile, screened: header(valueResults.size, keptValues.length, valuesDrop), videos: keptValues, held: heldValues };

// 4. Report.
const tally = {};
for (const r of all) for (const f of r.fails) tally[f.term] = (tally[f.term] || 0) + 1;
const nameOf = (id) => (chan.get(id) || {}).name || (values.find((v) => v.channelId === id) || {}).channel || id;
const lines = [`# Video screen report (${at})`, '', `Lists: ${screen.lists.join(', ')}. Pages checked: ${all.length}; unreadable or no family flag: ${unreadable} (${(rate * 100).toFixed(1)}%).`,
  `Channel feed: ${feedPassed} videos pass from ${Object.keys(feedChannels).length} channels. Values list: ${keptValues.length} of ${values.length} pass; ${heldValues.length} held to check again (unreadable); ${noChannel} left out (no channel).`, '',
  `## Suspended channels (${Object.keys(suspended).length})`, ...Object.entries(suspended).map(([id, why]) => `- ${nameOf(id)} (${id}): ${why}`), '',
  '## Terms that dropped videos', ...Object.entries(tally).sort((a, b) => b[1] - a[1]).map(([t, n]) => `- ${t}: ${n}`), '', '## Per channel'];
for (const [id, list] of [...results.entries()].sort((a, b) => nameOf(a[0]).localeCompare(nameOf(b[0])))) {
  const bad = list.filter((r) => !r.ok);
  lines.push(`- **${nameOf(id)}**${vettedOf(id) ? ' (reviewed)' : ''}: ${list.length - bad.length}/${list.length} pass${suspended[id] ? `; SUSPENDED (${suspended[id]})` : ''}`);
  for (const r of bad) lines.push(`  - ${r.id} [${r.level}] ${r.fails.map((f) => `${f.term}@${f.field}`).join(', ')}${r.error ? ` (${r.error})` : ''}`);
}
if (REPORT) {
  fs.mkdirSync(path.dirname(path.resolve(REPORT)), { recursive: true });
  fs.writeFileSync(REPORT, lines.join('\n') + '\n');
  fs.writeFileSync(REPORT.replace(/\.md$/, '') + '.json', JSON.stringify({ at, suspended, feed: Object.fromEntries(feedResults), values: Object.fromEntries(valueResults) }, null, 1));
}
console.log(`[screen-videos] ${all.length} pages, ${(rate * 100).toFixed(1)}% unreadable; feed ${feedPassed} videos / ${Object.keys(feedChannels).length} channels; values ${keptValues.length}/${values.length}; suspended ${Object.keys(suspended).length}`);
if (rate > MAX_UNREADABLE) die(`more than ${MAX_UNREADABLE * 100}% of the pages could not be read: nothing written`, 2);
if (DRY) { console.log('[screen-videos] dry run: nothing written'); process.exit(0); }
fs.writeFileSync(path.join(SHARED, 'videos.json'), JSON.stringify(feedOut, null, 1) + '\n');
fs.writeFileSync(VALUES, JSON.stringify(valuesOut, null, 1) + '\n');
console.log(`[screen-videos] wrote shared/videos.json and ${path.relative(ROOT, VALUES)}`);
