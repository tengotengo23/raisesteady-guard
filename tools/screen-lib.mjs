// RaiseSteady Guard (P2-367): the video screen. Every video the extension may suggest is checked here, at build
// time, from its public watch page: the title, the whole description, the tags, the length, YouTube's own
// family-safe flag and the sign-in (age) gate. Rules, not AI: fixed term lists read by the same matcher the
// extension uses (ext/content/topics.js). Default deny: a page that cannot be read, a missing flag or one clear
// term keeps the video out, and the extension shows only videos that passed (background/videos.js).
//
// Three term lists: the extension's own (shared/topics.json, with its feed-only themes), the build list
// tools/screen-terms.json, and an optional private list outside this repository (GUARD_PRIVATE_TERMS). Each list
// names a category per term; the category's level says what a failing video means for its channel:
//   severe : the video is out and so is its channel (one is enough);
//   creator: the video is out; 3 such videos, or more than a fifth of the channel's checked videos, and the channel is out;
//   topic  : only the video is out;
//   vetted : the video is out unless its channel is a reviewed channel of that kind (channels.json "pri" 1 or more);
//   ignore : the term is not read at all (used for reviewed channels only, through vettedLevels).
// A reviewed channel has been checked by hand and may speak of these things from its own tradition, so sexual,
// identity, occult, violence and activism hits there cost the video but not the channel, and YouTube's age gate
// counts as creator-level (VETTED_LEVELS; a list may add its own). Politics, profanity and restricted stay as they are.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

/** Raise this whenever the rules or a term list change in a way that should re-check every video. */
export const SCREEN_VERSION = 1;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TOPICS_FILE = path.join(ROOT, 'shared', 'topics.json');
export const PUBLIC_TERMS = path.join(ROOT, 'tools', 'screen-terms.json');
export const PRIVATE_TERMS = process.env.GUARD_PRIVATE_TERMS || path.join(ROOT, '..', 'worklog', 'phase-2-grow', 'P2-367', 'screen-terms.json');

const RANK = { topic: 1, vetted: 1, creator: 2, severe: 3 };
/** Levels of the extension's own categories and of the build list's; a term list may add or change its own. */
export const LEVELS = {
  sexual: 'severe', identity: 'severe', occult: 'creator', violence: 'creator', origins: 'topic', bait: 'topic',
  politics: 'creator', activism: 'creator', profanity: 'creator', war: 'topic', hooks: 'topic', commerce: 'topic', romance: 'topic',
  // page facts: YouTube's own 18+ gate takes the channel out; its family-safe flag set to false counts as creator-level
  age: 'severe', restricted: 'creator', page: 'topic',
};
/** Levels on a reviewed channel: the video still goes, the channel keeps its place. Lists may add their own. */
export const VETTED_LEVELS = { sexual: 'topic', identity: 'topic', occult: 'topic', violence: 'topic', activism: 'topic', age: 'creator' };
/** Fields a category is read in (default: all). A brief sponsor line in a description is tolerated. */
export const FIELDS = { commerce: ['title', 'keywords'] };
/** Points of one weight-1 term per field; 2 points fail the video. A weight-2 term fails it anywhere. */
export const POINTS = { title: 2, keywords: 2, desc: 1, transcript: 0.5 };
/**
 * Description lines with a web address describe the linked page (sources, gear, sponsors, contest rules), not the
 * video: only these categories are read in them (a term list may add its own with "linkLineCats").
 */
export const LINK_LINE_CATS = ['identity', 'activism', 'politics'];
const LINK_RE = /https?:\/\/|\bwww\.|\b[a-z0-9-]+\.[a-z]{2,6}\/\S/i;
/** A description line of ten or more comma-separated items, nearly all of one to four words, lists names (supporters, credits): it is not read. */
export function nameList(line) {
  const parts = String(line).split(',');
  return parts.length >= 10 && parts.filter((p) => p.trim().split(/\s+/).length <= 4).length >= parts.length * 0.8;
}
/** The extension's feed terms (ids f-...) were made for titles: the screen reads them in titles and tags only, and a hit costs the video, not the channel. */
const FEED_TERM = /^f-/;
/** YouTube categories that are out whatever the words say. */
const OUT_CATEGORIES = { 'News & Politics': 'politics', Gaming: 'hooks' };
export const MIN_LENGTH_SEC = 60;

let KG = null;
const kg = () => {
  if (!KG) { createRequire(import.meta.url)(path.join(ROOT, 'ext', 'content', 'topics.js')); KG = globalThis.KGTopics; }
  return KG;
};
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
// A term id says its category before the slash ('politics/en'); the extension's own ids use its tags.
const catOfId = (data, id) => (String(id).includes('/') ? String(id).split('/')[0] : kg().categoryOf(data, id));

/**
 * The screen: { screen(meta, opts), levelOf(cat), deny: { channelId: reason }, lists: [names] }.
 * opts: { topics, publicTerms, privateTerms } as parsed JSON (tests), or nothing to read the files.
 * privateTerms === false: build without the private list (the result says so).
 */
export function createScreen(opts = {}) {
  const topics = opts.topics || readJSON(TOPICS_FILE);
  const pub = opts.publicTerms || readJSON(PUBLIC_TERMS);
  let priv = opts.privateTerms;
  if (priv === undefined) priv = fs.existsSync(PRIVATE_TERMS) ? readJSON(PRIVATE_TERMS) : null;
  const lists = [{ name: 'topics', data: topics, m: kg().create(topics, { feed: true }) }, { name: 'build', data: pub, m: kg().create(pub) }];
  if (priv) lists.push({ name: 'private', data: priv, m: kg().create(priv) });
  const levels = { ...LEVELS, ...(pub.levels || {}), ...((priv && priv.levels) || {}) };
  const vettedLevels = { ...VETTED_LEVELS, ...(pub.vettedLevels || {}), ...((priv && priv.vettedLevels) || {}) };
  const fields = { ...FIELDS, ...(pub.fields || {}), ...((priv && priv.fields) || {}) };
  const deny = { ...(pub.deny || {}), ...((priv && priv.deny) || {}) };
  const linkCats = [...LINK_LINE_CATS, ...(pub.linkLineCats || []), ...((priv && priv.linkLineCats) || [])];
  const levelOf =(cat, vetted = false) => (vetted && vettedLevels[cat]) || levels[cat] || 'topic';

  /**
   * One video. meta: watchFields() output (or null when the page could not be read); opts.vetted: the channel is
   * a reviewed channel of its kind; opts.transcript: text, only when one was given to the build. Returns
   * { ok, level, fails: [{ cat, level, term, field }] }, level being the worst failing level or null.
   */
  function screen(meta, { vetted = false, transcript = '' } = {}) {
    const fails = [];
    // The level a hit has on this channel, or null when it does not count here ('ignore', or 'vetted' on a reviewed channel).
    const lev = (cat) => { const l = levelOf(cat, vetted); return l === 'ignore' || (l === 'vetted' && vetted) ? null : l; };
    const fail = (cat, term, field) => { const level = lev(cat); if (level) fails.push({ cat, level, term, field }); };
    if (!meta || typeof meta !== 'object') { fail('page', 'unreadable', 'page'); return done(fails); }
    if (meta.familySafe === false) fail('restricted', 'not-family-safe', 'page');
    else if (meta.familySafe !== true) fail('page', 'no-family-flag', 'page');
    if (meta.ageGate) fail('age', 'age-gate', 'page');
    if (meta.playable === false) fail('page', 'not-playable', 'page');
    if (meta.live) fail('page', 'live', 'page');
    if (!(Number(meta.lengthSec) >= MIN_LENGTH_SEC)) fail('page', 'too-short', 'page');
    if (OUT_CATEGORIES[meta.category]) fail(OUT_CATEGORIES[meta.category], `category:${meta.category}`, 'page');
    const lines = String(meta.desc || '').split(/\n+/).filter((x) => x.trim() && !nameList(x));
    const texts = {
      title: meta.title || '', keywords: (meta.keywords || []).join(' · '),
      desc: lines.filter((x) => !LINK_RE.test(x)).join('\n'), links: lines.filter((x) => LINK_RE.test(x)).join('\n'),
      transcript: String(transcript || ''),
    };
    let points = 0; const soft = [];
    for (const [part, text] of Object.entries(texts)) {
      if (!text) continue;
      const field = part === 'links' ? 'desc' : part; // link lines are part of the description
      for (const l of lists) {
        for (const h of l.m.find(text)) {
          const cat = catOfId(l.data, h.id);
          const feed = l.name === 'topics' && FEED_TERM.test(h.id);
          if (feed && field !== 'title' && field !== 'keywords') continue;
          if (part === 'links' && !linkCats.includes(cat)) continue;
          if ((fields[cat] && !fields[cat].includes(field)) || !lev(cat)) continue;
          const level = feed ? 'topic' : lev(cat);
          if (h.w >= 2) fails.push({ cat, level, term: h.id, field });
          else if (!soft.some((s) => s.term === h.id && s.field === field)) { soft.push({ cat, level, term: h.id, field }); points += POINTS[field] || 0; }
        }
      }
    }
    if (points >= 2) fails.push(...soft);
    return done(fails);
  }
  const done = (fails) => {
    const worst = fails.reduce((w, f) => (RANK[f.level] > (RANK[w] || 0) ? f.level : w), null);
    return { ok: fails.length === 0, level: worst, fails };
  };
  return { screen, levelOf, deny, lists: lists.map((l) => l.name), private: !!priv };
}

/**
 * P2-367 (review M3): why a shipped list may not go into a build, or '' when it may. It must carry the current
 * screen's header, made with all three term lists; allowPublicOnly lets a dev build take a list screened without
 * the private one (screen-videos.mjs --public-only). Pure.
 */
export function screenedProblem(list, { allowPublicOnly = false } = {}) {
  const s = list && typeof list === 'object' ? list.screened : null;
  if (!s || typeof s !== 'object') return 'it has not been screened';
  if (s.version !== SCREEN_VERSION) return `it passed screen version ${s.version}, not ${SCREEN_VERSION}`;
  const lists = Array.isArray(s.lists) ? s.lists : [];
  for (const need of ['topics', 'build', ...(allowPublicOnly ? [] : ['private'])]) if (!lists.includes(need)) return `it was screened without the ${need} term list`;
  return '';
}

/**
 * The channel watch, from one channel's screened videos ([{ ok, level }]): { out, reason }.
 * A severe video takes the channel out; so do 3 creator-level videos, or more than a fifth of those checked.
 */
export function channelVerdict(results) {
  const list = Array.isArray(results) ? results : [];
  const severe = list.filter((r) => r && !r.ok && r.level === 'severe').length;
  const creator = list.filter((r) => r && !r.ok && r.level === 'creator').length;
  if (severe) return { out: true, reason: `${severe} severe` };
  if (creator >= 3 || (list.length && creator / list.length > 0.2)) return { out: true, reason: `${creator} of ${list.length} creator-level` };
  return { out: false, reason: '' };
}
