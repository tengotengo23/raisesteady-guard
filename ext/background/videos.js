// Ordinary picks come from age-matched, pre-screened lists. A separate path checks YouTube's
// proposed follow-ups after playback. Search and parent-approved playback stay independent.
import { skipRecommendation, skipChannel } from './recommendation-filter.js';
import { learningRank, specialist, optional, older, storyDay, suitable, checkRelated, readPublicVideo } from './discovery.js';
import { watchID } from './video-pass.js';

// Answers kg:focus:* messages:
//   kg:focus:videos   { ageBand, lang, limit }   -> { videos: [{ id, title, channel, channelId, published }], offline, stale, saved }
//     offline = the browser says it is offline and nothing is shown; stale and saved stay false (no feeds since P2-367)
//   kg:focus:side     { ageBand, lang, exclude } -> { videos: [{ id, title, channel }] }   (the watch page's side column)
//   kg:focus:after    { current, candidates, hints } -> { videos, found } from this watch page after playback
//   kg:focus:channels { ageBand }                -> { channels: [{ id, handle, name }], videos: [id], blocked: [id], screenedOnly: true }  (curated search, 3-5)
//   kg:focus:i18n     { lang }                   -> { strings }                            (i18n/focus.<lang>.json over en)
//   kg:focus:state                               -> { focusMode, ageBand, youtubeMode, kids, social, lang }
// Also writes kg.b.focus to storage.local so content scripts know the mode at document_start without waking us.
// The feed helpers (parseFeed, dropShorts, mixVideos, pool) are no longer used at run time; their tests still run.

const K = { feeds: 'kg.b.feeds', shorts: 'kg.b.shorts', focus: 'kg.b.focus' }; // feeds, shorts: left by older versions
const ALARM = 'kg-b-videos';
const ID_RE = /^[\w-]{11}$/;
const BIBLE_CHANNELS = new Set(['UCVfwlh9XpX2Y_tQfjeln9QA', 'UCDR3wK5N2mihwmRxT3SYCSQ']);
export function familyChannel(id, cfg) {
  return !BIBLE_CHANNELS.has(id) || (cfg?.bibleAllowed === true && ['9-12','13-15','16-17'].includes(cfg.ageBand));
}
const CH_RE = /^UC[\w-]{22}$/;

// ---- pure parts (unit-tested) ----

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '';
    }
    return Object.prototype.hasOwnProperty.call(ENT, e.toLowerCase()) ? ENT[e.toLowerCase()] : m;
  });
}

const textOf = (xml, tag) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  if (!m) return '';
  let v = m[1].trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(v);
  v = cdata ? cdata[1] : decodeEntities(v.replace(/<[^>]*>/g, ''));
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim();
};
const attrOf = (tagText, attr) => {
  const m = new RegExp(`\\s${attr}="([^"]*)"`).exec(tagText);
  return m ? decodeEntities(m[1]) : '';
};

/**
 * Parse a YouTube channel Atom feed without DOMParser (service workers have none).
 * Only reads the fields we need; everything is treated as text. Returns null for something that is not a feed.
 */
export function parseFeed(xml) {
  if (typeof xml !== 'string' || !/<feed[\s>]/.test(xml)) return null;
  const head = xml.split('<entry>')[0];
  const channelId = textOf(head, 'yt:channelId');
  const out = { channelId: channelId && !channelId.startsWith('UC') ? `UC${channelId}` : channelId, title: textOf(head, 'title'), videos: [] };
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  for (const e of entries) {
    const id = textOf(e, 'yt:videoId');
    if (!ID_RE.test(id)) continue;
    const linkTag = (/<link\s[^>]*rel="alternate"[^>]*>/.exec(e) || [''])[0];
    const href = attrOf(linkTag, 'href');
    const author = (/<author>([\s\S]*?)<\/author>/.exec(e) || ['', ''])[1];
    const published = textOf(e, 'published');
    const ts = Date.parse(published);
    out.videos.push({
      id,
      title: textOf(e, 'title').slice(0, 200),
      channel: textOf(author, 'name').slice(0, 100) || out.title,
      channelId: textOf(e, 'yt:channelId') || out.channelId,
      published: Number.isFinite(ts) ? ts : 0,
      short: shortFromLink(href),
      desc: feedDesc(textOf(e, 'media:description')),
    });
  }
  return out;
}

/**
 * What the filter reads of a video's description (P2-201): its start and its hashtags, which YouTube
 * often puts at the end. The block page reads the description too, so a video we show must pass it.
 */
export function feedDesc(text) {
  const t = String(text || '');
  if (!t) return '';
  const tags = (t.match(/#[\p{L}\p{N}_]+/gu) || []).join(' ').slice(0, 300);
  return `${t.slice(0, 300)} ${tags}`.trim();
}

/** A video we never recommend: its title, channel or description has a word on the topic list (P2-201). */
export function unwanted(topics, v) {
  if (!topics || !v) return false;
  return topics.matchTitle(`${v.title || ''} ${v.channel || ''}`).hit || (!!v.desc && topics.matchTitle(String(v.desc)).hit);
}

/** true = Short, false = normal video, null = cannot tell from the feed link. */
export function shortFromLink(href) {
  if (typeof href !== 'string' || !href) return null;
  if (/^https:\/\/(www\.|m\.)?youtube\.com\/shorts\/[\w-]{11}/.test(href)) return true;
  if (/^https:\/\/(www\.|m\.)?youtube\.com\/watch\?v=[\w-]{11}/.test(href)) return false;
  return null;
}

/** Drop Shorts. `known` = cached answers by video id; unknown entries are dropped too (we never guess "not a Short"). */
export function dropShorts(videos, known = {}) {
  return (videos || []).filter((v) => {
    const s = v.short ?? known[v.id];
    return s === false;
  });
}

/**
 * Mix channels so one busy channel cannot fill the grid: round by round, the newest unused video of each
 * channel; within a round, channels in the wanted language first, then newest first.
 * lists: [{ channelId, lang, videos }] with videos in any order.
 */
export function mixVideos(lists, { limit = 12, lang = 'en', maxAgeDays = 0, now = Date.now() } = {}) {
  const queues = [];
  for (const l of lists || []) {
    let vids = [...(l.videos || [])].filter((v) => v && ID_RE.test(v.id));
    if (maxAgeDays > 0) vids = vids.filter((v) => !v.published || now - v.published <= maxAgeDays * 86400000);
    vids.sort((a, b) => (b.published || 0) - (a.published || 0));
    if (vids.length) queues.push({ match: l.lang === lang, vids });
  }
  const out = [], seen = new Set();
  while (out.length < limit && queues.some((q) => q.vids.length)) {
    const round = queues.filter((q) => q.vids.length)
      .sort((a, b) => (b.match - a.match) || ((b.vids[0].published || 0) - (a.vids[0].published || 0)));
    for (const q of round) {
      if (out.length >= limit) break;
      while (q.vids.length) {
        const v = q.vids.shift();
        if (seen.has(v.id)) continue;
        seen.add(v.id); out.push(v); break;
      }
    }
  }
  return out;
}

// ---- values videos (P2-175) ----
/** A small fixed-seed random number generator (mulberry32) and a string hash: same day, same picks. */
export function seeded(str) {
  let h = 1779033703 ^ String(str).length;
  for (let i = 0; i < String(str).length; i++) { h = Math.imul(h ^ String(str).charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** The local day as 'YYYY-MM-DD'. */
export const localDay = (now = Date.now()) => { const d = new Date(now); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * Today's values videos for a band and language: the language's own first, English to fill up; a shuffle seeded
 * by day, band and language; one per channel and theme first, so the few shown are varied. Pure.
 * pool: [{ id, title, channel, channelId, lang, bands, themes }]; exclude: ids already in the grid.
 */
export function valuesPicks(pool, { band, lang = 'en', day = '', n = 8, exclude = [], topics = null } = {}) {
  if (!Array.isArray(pool) || n <= 0) return [];
  const ex = new Set(exclude);
  const ok = (v) => v && ID_RE.test(v.id) && typeof v.title === 'string' && Array.isArray(v.bands) && v.bands.includes(band) && !ex.has(v.id)
    && !skipRecommendation(v) && suitable(v, band, lang) && !unwanted(topics, v);
  const shuffle = (list, seed) => {
    const a = [...list].sort((x, y) => (x.id < y.id ? -1 : 1)), rnd = seeded(seed);
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const own = shuffle(pool.filter((v) => ok(v) && v.lang === lang), `${day}|${band}|${lang}`);
  const en = lang === 'en' ? [] : shuffle(pool.filter((v) => ok(v) && v.lang === 'en'), `${day}|${band}|en`);
  const order = [...own, ...en];
  const out = [], seen = new Set(), chans = new Set(), themes = new Set();
  // first pass: new channel and new theme; second: new channel; third: anything
  for (const rule of [(v) => !chans.has(v.channelId) && !(v.themes || []).some((t) => themes.has(t)), (v) => !chans.has(v.channelId), () => true]) {
    for (const v of order) {
      if (out.length >= n) break;
      if (seen.has(v.id) || !rule(v)) continue;
      seen.add(v.id); chans.add(v.channelId); for (const t of v.themes || []) themes.add(t);
      out.push({ id: v.id, title: String(v.title).slice(0, 200), channel: String(v.channel || '').slice(0, 100), channelId: v.channelId, published: 0, src: 'values' });
    }
  }
  return out;
}

/** The grid: after every two channel videos one values video; leftovers of either list at the end. Pure. */
export function interleave(channelVids, valuesVids, limit) {
  const out = [], a = [...channelVids], b = [...valuesVids], seen = new Set();
  const push = (v) => { if (v && !seen.has(v.id) && out.length < limit) { seen.add(v.id); out.push(v); } };
  while (out.length < limit && (a.length || b.length)) {
    push(a.shift()); push(a.shift());
    push(b.shift());
  }
  return out;
}

// ---- the mix (P2-367) ----
/** What each place in the list is for: 'k' (the cartoon group) at the fifth place of every ten; the others take turns, 'f' (featured) first, then 'r' (the rest). Pure. */
export function mixSlots(n) {
  const out = [];
  let turn = 0;
  for (let i = 0; i < n; i++) out.push(i % 10 === 4 ? 'k' : turn++ % 2 === 0 ? 'f' : 'r');
  return out;
}

/** The order of languages for a viewer: their own, Russian (for Georgian: the cartoons), no spoken language, English. */
export const langRank = (channelLang, lang) => {
  const c = channelLang || 'en';
  return c === lang ? 0 : c === 'ru' && lang === 'ka' ? 1 : c === 'none' ? 2 : c === 'en' ? 3 : 4;
};

const shuffled = (list, seed, key = (x) => x.id) => {
  const a = [...list].sort((x, y) => (String(key(x)) < String(key(y)) ? -1 : 1)), rnd = seeded(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

/**
 * One group's videos in order: by language (langRank), and within a language one video per channel per round, the
 * channels and each channel's videos shuffled by the seed. At most `cap` videos of a channel come before every
 * other channel's first `cap`; the rest follow at the end. lists: [{ channelId, lang, videos }]. Pure.
 */
export function groupOrder(lists, { lang = 'en', seed = '', cap = 3 } = {}) {
  const tiers = new Map();
  for (const l of lists || []) {
    const r = langRank(l.lang, lang);
    if (!tiers.has(r)) tiers.set(r, []);
    tiers.get(r).push(l);
  }
  const out = [], over = [];
  for (const r of [...tiers.keys()].sort((a, b) => a - b)) {
    const queues = shuffled(tiers.get(r), `${seed}|t${r}`, (l) => l.channelId)
      .map((l) => ({ vids: shuffled(l.videos || [], `${seed}|${l.channelId}`), taken: 0 }));
    while (queues.some((q) => q.vids.length)) {
      for (const q of queues) {
        const v = q.vids.shift();
        if (!v) continue;
        if (q.taken < cap) { out.push(v); q.taken++; } else over.push(v);
      }
    }
  }
  return [...out, ...over];
}

/** a, a, b, a, a, b ... while both last, then whatever is left of either. Pure. */
export function twoToOne(a, b) {
  const out = [], x = [...a], y = [...b];
  while (x.length || y.length) {
    if (x.length) out.push(x.shift());
    if (x.length) out.push(x.shift());
    if (y.length) out.push(y.shift());
  }
  return out;
}

/**
 * The suggestions (P2-367): mixSlots decides what each place is for; featured = channels with pri 2 and 1 (two of
 * pri 2 for one of pri 1), rest = the other channels, cartoon group = cartoon channels and values videos taking turns
 * (which starts is seeded by the day). A group that runs short lends its place: f to r then k, r to f then k, k to f
 * then r. Videos in exclude, doubles and titles the topic filter finds are left out. Same day, band and language,
 * same list. lists: mergeLists() output; values: the values pool. Returns [{ id, title, channel, channelId, published }]. Pure.
 */
export function pickMix(lists, values, { band, lang = 'en', day = '', n = 12, exclude = [], topics = null, limitCartoons = false } = {}) {
  const size = Math.max(0, Math.floor(Number(n)) || 0);
  if (!size) return [];
  const ex = new Set((Array.isArray(exclude) ? exclude : []).filter((id) => typeof id === 'string' && ID_RE.test(id)));
  const seed = `${day}|${band}|${lang}`, cap = Math.max(2, Math.ceil(size / 4));
  const ls = (Array.isArray(lists) ? lists : []).filter(Boolean).map((l) => ({
    ...l, videos: (l.videos || []).filter((v) => v && ID_RE.test(v.id) && typeof v.title === 'string' && !ex.has(v.id) && !skipRecommendation(v,l.channelId) && !unwanted(topics, v)),
  })).filter((l) => l.videos.length);
  const pri = (l) => Number(l.pri) || 0, cartoon = (l) => l.kind === 'cartoon';
  const order = (pick, tag) => groupOrder(ls.filter(pick), { lang, seed: `${seed}|${tag}`, cap });
  const vals = valuesPicks(values, { band, lang, day, n: size, exclude: [...ex], topics });
  const toons = order(cartoon, 'k');
  const valsFirst = seeded(`${seed}|k`)() < 0.5;
  const groups = {
    f: twoToOne(order((l) => !cartoon(l) && pri(l) >= 2, 'f2'), order((l) => !cartoon(l) && pri(l) === 1, 'f1')),
    r: order((l) => !cartoon(l) && pri(l) < 1, 'r'),
    k: valsFirst ? alternate(vals, toons) : alternate(toons, vals),
  };
  const lend = { f: ['f', 'r', 'k'], r: ['r', 'f', 'k'], k: ['k', 'f', 'r'] };
  const out = [], seen = new Set(), perChannel = new Map();
  const chanCap = Math.max(2, Math.floor(size / 6));
  const takeFromGroup = (g) => {
    const q = groups[g];
    let fallback = -1;
    for (let i = 0; i < q.length; i++) {
      const v = q[i];
      if (!v || seen.has(v.id)) continue;
      if (fallback < 0) fallback = i;
      if ((perChannel.get(v.channelId) || 0) < chanCap) {
        q.splice(i, 1);
        return v;
      }
    }
    if (fallback >= 0) return q.splice(fallback, 1)[0];
    return null;
  };
  for (const slot of mixSlots(size)) {
    for (const g of lend[slot]) {
      if (limitCartoons && slot !== 'k' && g === 'k') continue;
      const v = takeFromGroup(g);
      if (v) {
        seen.add(v.id);
        perChannel.set(v.channelId, (perChannel.get(v.channelId) || 0) + 1);
        out.push({ id: v.id, title: String(v.title).slice(0, 200), channel: String(v.channel || '').slice(0, 100), channelId: v.channelId, published: v.published || 0 });
        break;
      }
    }
  }
  return out;
}

/** a, b, a, b ... then whatever is left of either. Pure. */
export function alternate(a, b) {
  const out = [], x = [...a], y = [...b];
  while (x.length || y.length) {
    if (x.length) out.push(x.shift());
    if (y.length) out.push(y.shift());
  }
  return out;
}

// ---- the watch page's side column (P2-294) ----
export const SIDE_MIN = 8, SIDE_MAX = 12;
/**
 * The fixed list beside a video: only screened videos, in the same mix as the grid (pickMix) but its own daily pick.
 * Never anything YouTube suggests. Same day, band and language, same list; the video being watched (and any id in
 * exclude) is left out; 8 to 12 videos. Pure. lists: mergeLists() output; values: the values pool;
 * returns [{ id, title, channel }].
 */
export function sideColumn(lists, values, { band, lang = 'en', day = '', n = 10, exclude = [], topics = null } = {}) {
  const size = Math.max(SIDE_MIN, Math.min(SIDE_MAX, Math.floor(Number(n)) || 10));
  return pickMix(lists, values, { band, lang, day: `side|${day}`, n: size, exclude, topics })
    .map((v) => ({ id: v.id, title: v.title, channel: v.channel }));
}

/**
 * The curated channels for an age band and language (P2-367): the language's own channels, channels without speech
 * and English ones; for Georgian also the Russian cartoons.
 */
export function channelsFor(channels, ageBand, lang) {
  const l = String(lang || 'en'), langs = new Set([l, 'none', 'en']);
  return (channels || []).filter((c) => c && CH_RE.test(c.id) && Array.isArray(c.bands) && c.bands.includes(ageBand)
    && (langs.has(c.lang || 'en') || (l === 'ka' && c.lang === 'ru' && c.kind === 'cartoon')));
}

export const BUILTIN_MAX_AGE_DAYS = 120;
/** Days since the built-in list was made ('YYYY-MM-DD'), or Infinity when unknown. Store builds refuse an old list. */
export function builtinAgeDays(built, now = Date.now()) {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(built || '') ? Date.parse(`${built}T00:00:00Z`) : NaN;
  return Number.isFinite(ms) ? Math.floor((now - ms) / 86400000) : Infinity;
}

export const REVIEW_MAX_DAYS = 180;
/**
 * A review counts for 180 days (P2-418, G13). After that Guard offers nothing from the list until an update brings a
 * new review. A store build already refuses a list older than 120 days, so an updated copy never gets here.
 * A clock set back before the review changes nothing.
 */
export function reviewCurrent(file, now = Date.now()) {
  const at = Date.parse(file?.screened?.at || '');
  return Number.isFinite(at) && now - at <= REVIEW_MAX_DAYS * 86400000;
}

/** A built-in video ({ id, title, channel, published: 'YYYY-MM-DD' }) in the feed's shape. */
export function builtinVideo(v, channelId) {
  if (!v || !ID_RE.test(v.id) || typeof v.title !== 'string') return null;
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(v.published || '') ? Date.parse(`${v.published}T00:00:00Z`) : 0;
  return { id: v.id, title: String(v.title).slice(0, 200), channel: String(v.channel || '').slice(0, 100), channelId, published: Number.isFinite(ts) ? ts : 0 };
}

/**
 * One list per channel: the feed's videos and the built-in ones, without doubles (the feed's copy wins). Each video
 * carries src 'feed' or 'saved'. Videos the topic filter finds in the title, channel or description are dropped.
 * Never repurpose the screening exception field as a recommendation score.
 * channels: [{ id, lang, kind, pri }]; feeds: { id: { videos } }; builtin: { id: [video] }; topics: matcher or null.
 */
export function mergeLists(channels, feeds, builtin, topics = null, band, lang) {
  const ok = (v) => !unwanted(topics, v);
  return (channels || []).map((c) => {
    const seen = new Set(), videos = [];
    for (const v of ((feeds || {})[c.id] && feeds[c.id].videos) || []) {
      if (v && ID_RE.test(v.id) && !seen.has(v.id) && ok(v)) { seen.add(v.id); videos.push({ ...v, src: 'feed' }); }
    }
    for (const raw of ((builtin || {})[c.id]) || []) {
      const v = builtinVideo(raw, c.id);
      if (v && !seen.has(v.id) && ok(v)) { seen.add(v.id); videos.push({ ...v, src: 'saved' }); }
    }
    return { channelId: c.id, lang: c.lang || 'en', kind: c.kind || 'learn', pri: learningRank(c,band), videos: videos.filter(v => suitable(v,band,lang)) };
  });
}

/**
 * What a shipped list may be used for (P2-367): only a list with its screen header counts; screened.suspended
 * channels are left out whole and screened.drop names the videos that failed. Pure.
 */
export function screenedParts(file) {
  const s = file && typeof file === 'object' && file.screened && typeof file.screened === 'object' ? file.screened : null;
  const ids = (a, re) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && re.test(x)) : []);
  return { ok: !!s, suspended: new Set(ids(s && s.suspended, CH_RE)), drop: ids(s && s.drop, ID_RE) };
}

/** What the grid shows: 'grid', 'grid-saved' (with the "Showing saved videos" line), 'offline' or 'empty'. */
export function gridState(res, online) {
  const n = res && Array.isArray(res.videos) ? res.videos.length : 0;
  if (n) return res.saved ? 'grid-saved' : 'grid';
  return online === false ? 'offline' : 'empty';
}

/** Small parallel queue: at most `n` jobs at a time, started `spacing` ms apart. */
export async function pool(items, n, spacing, job) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async (w) => {
    if (spacing) await new Promise((r) => setTimeout(r, w * spacing));
    while (next < items.length) {
      const i = next++;
      try { results[i] = await job(items[i], i); } catch (e) { results[i] = undefined; }
      if (spacing && next < items.length) await new Promise((r) => setTimeout(r, spacing));
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, (_, w) => worker(w)));
  return results;
}

// ---- runtime ----

export function initVideos(ctx) {
  const api = ctx.api;
  let channels = null, builtin = null, values = null, blocked = [], i18nCache = new Map();
  let checksReady = false, reviews = [], loading = null;
  const catalogueIds = new Set(), specialistIds = new Set();

  const getJSON = async (rel) => { try { return (await (await fetch(api.runtime.getURL(rel))).json()) || {}; } catch { return {}; } };
  // Only screened lists are used (P2-367): a file without its screen header gives nothing; suspended channels go whole.
  const loadData = async () => {
    if (checksReady && channels && builtin && values) return;
    if (loading) return loading;
    loading = (async () => {
      try {
        const [ch, vid, val] = await Promise.all([getJSON('data/channels.json'), getJSON('data/videos.json'), getJSON('data/values-videos.json')]);
        const v = screenedParts(vid), w = screenedParts(val);
        const ready = Array.isArray(ch.channels) && v.ok && w.ok && Array.isArray(vid.screened.drop) && Array.isArray(val.screened.drop);
        checksReady = ready;
        reviews = ready ? [vid, val] : [];
        if (!ready) {
          channels = []; builtin = {}; values = []; blocked = [];
          return;
        }
        const out = new Set([...v.suspended, ...w.suspended]);
        channels = ch.channels.filter((c) => c && !skipChannel(c) && !out.has(c.id));
        specialistIds.clear(); catalogueIds.clear();
        for (const c of channels) if (specialist(c)) specialistIds.add(c.id);
        for (const rows of Object.values(vid.channels || {})) if (Array.isArray(rows)) for (const x of rows) catalogueIds.add(x?.id);
        for (const x of Array.isArray(val.videos) ? val.videos : []) catalogueIds.add(x?.id);
        blocked = [...new Set([...v.drop, ...w.drop])];
        // A video that failed the screen in either list never shows (review S1); values of a suspended channel neither (N4).
        const no = new Set(blocked);
        builtin = {};
        if (vid.channels && typeof vid.channels === 'object') {
          for (const [id, list] of Object.entries(vid.channels)) builtin[id] = Array.isArray(list) ? list.filter((x) => x && !skipRecommendation(x,id) && !no.has(x.id)) : [];
        }
        values = Array.isArray(val.videos) ? val.videos.filter((x) => x && !skipRecommendation(x) && !no.has(x.id) && !out.has(x.channelId)) : [];
      } finally {
        loading = null;
      }
    })();
    return loading;
  };
  // Asked on every use: a worker or a tab can stay open past the last day.
  const offers = () => checksReady && reviews.every(r => reviewCurrent(r));
  // Our picks are always filtered (feedTopics: the matcher whatever the parent's topic switch says).
  const topicFilter = () => (typeof ctx.feedTopics === 'function' ? ctx.feedTopics() : typeof ctx.topics === 'function' ? ctx.topics() : null);
  const bandOf = () => ctx.getConfig()?.ageBand || '9-12';
  const dayKey = 'kg.discovery.storyDay', sessionKey = 'kg.discovery.offered';
  const permittedChannels = () => channels.filter(c => !specialist(c));
  const permittedValues = (band,lang) => values.filter(v => suitable(v,band,lang) && !specialistIds.has(v.channelId));
  const canShow = () => {
    const cfg = ctx.getConfig();
    return cfg && cfg.focusMode !== false && !cfg.youtubeBlocked && (!ctx.canSuggest || ctx.canSuggest());
  };

  // Browser session only. These are IDs of cards we offered, never selections or playback history.
  let state = null, queue = Promise.resolve();
  async function rotation() {
    if (state) return state;
    let prev;
    try { prev = (await api.storage.session.get(sessionKey))[sessionKey]; } catch { /* memory only */ }
    const no = new Set(blocked);
    const hideSpec = ctx.getConfig()?.bibleAllowed !== true;
    const specVids = hideSpec ? new Set(channels.filter((c) => specialistIds.has(c.id)).flatMap((c) => (builtin[c.id] || []).map((v) => v.id))) : null;
    state = {
      serial: Number.isSafeInteger(prev?.serial) ? prev.serial : 0,
      ids: Array.isArray(prev?.ids) ? prev.ids.filter(id => typeof id === 'string' && ID_RE.test(id) && !no.has(id) && (!specVids || !specVids.has(id))).slice(-144) : [],
    };
    return state;
  }

  async function story(cfg, lang, day, filter, exclude) {
    if (cfg.bibleAllowed !== true || !older(cfg.ageBand) || !storyDay(day)) return null;
    try {
      const last = (await api.storage.local.get(dayKey))[dayKey];
      if (last && last >= day) return null;
      const choices = channelsFor(channels, cfg.ageBand, lang)
        .flatMap(c => (builtin[c.id] || []).filter(v => optional(c,v)).map(v => builtinVideo(v,c.id)))
        .filter(v => v && !exclude.has(v.id) && !unwanted(filter,v));
      if (!choices.length) return null;
      // Record only the local date. No extra slot on refresh, on another surface or on worker restart.
      await api.storage.local.set({ [dayKey]:day });
      return shuffled(choices,day)[0];
    } catch { return null; }
  }

  function sameProfile(cfg) {
    const current = ctx.getConfig();
    return canShow() && current.ageBand === cfg.ageBand && current.lang === cfg.lang &&
      current.bibleAllowed === cfg.bibleAllowed && current.band?.youtubeMode === cfg.band?.youtubeMode;
  }

  async function recommend({ lang = 'en', limit = 12, exclude = [] }, side, related = [], sourceProfile = null) {
    await loadData();
    if (!offers() || !canShow()) return { videos:[] };
    const recent = await rotation(), cfg = ctx.getConfig(), band = cfg.ageBand, filter = topicFilter();
    lang = cfg.lang || lang;
    if (sourceProfile && !sameProfile(sourceProfile)) return { videos:[] };
    const day = localDay(), seed = day+'|'+(++recent.serial);
    const n = side ? 10 : Math.max(1, Math.min(48, Math.floor(Number(limit)) || 12));
    const omit = new Set((Array.isArray(exclude) ? exclude : []).filter(id => typeof id === 'string' && ID_RE.test(id)).slice(0,5));
    const lists = mergeLists(channelsFor(permittedChannels(),band,lang), null, builtin, filter, band, lang);
    const pool = permittedValues(band,lang);
    const videos = [];
    const add = v => {
      if (!v || omit.has(v.id) || videos.length >= n) return;
      videos.push(v);
      omit.add(v.id);
    };
    for (const v of related) if (!recent.ids.includes(v.id) && videos.length < 3) add(v);
    const found = videos.length;
    // Reuse older offers only when the age/language pool would otherwise leave empty spaces.
    const pick = history => pickMix(lists,pool,{band,lang,day:seed,n,exclude:[...omit,...history],topics:filter,limitCartoons:true});
    const extra = !side && n >= 6 ? await story(cfg,lang,day,filter,new Set([...omit,...recent.ids])) : null;
    // If a small pool runs short, release the oldest cards first, keeping the cartoon quota.
    let selections = pick(recent.ids);
    for (let keep = Math.floor(recent.ids.length / 2); selections.length < n && recent.ids.length; keep = Math.floor(keep / 2)) {
      selections = pick(keep ? recent.ids.slice(-keep) : []);
      if (!keep) break;
    }
    for (const v of selections) add(v);
    if (extra && videos.length >= 6) videos.splice(5,1,extra);
    if (!sameProfile(cfg)) return { videos:[] };
    const ids = videos.map(v => v.id);
    recent.ids = [...recent.ids.filter(id => !ids.includes(id)),...ids].slice(-144);
    try { await api.storage.session.set({[sessionKey]:recent}); } catch { /* memory only */ }
    if (!sameProfile(cfg)) return { videos:[] };
    if (side) return { videos:videos.map(({id,title,channel}) => ({id,title,channel})), found };
    const online = globalThis.navigator ? navigator.onLine !== false : true;
    return { videos, offline: !videos.length && !online, stale:false, saved:false };
  }
  function ordered(...args) {
    const next = queue.then(() => recommend(...args));
    queue = next.catch(() => {});
    return next;
  }

  // Never reveal YouTube's raw end screen. Rebuild cards from screened records or checked metadata.
  async function afterVideo(msg,sender) {
    const id = watchID(sender.url);
    if (!id || sender.frameId !== 0 || id !== msg.current || watchID(sender.tab?.url) !== id || !canShow()) return { videos:[] };
    await loadData();
    const cfg = ctx.getConfig(), band = cfg.ageBand, lang = cfg.lang || 'en', filter = topicFilter();
    const recent = await rotation();
    const fallback = () => ordered({lang:ctx.getConfig()?.lang || 'en',exclude:[id]},true);
    if (!offers() || !filter || !recent.ids.includes(id)) return fallback();
    const sources = channelsFor(permittedChannels(),band,lang);
    const screened = new Map(mergeLists(sources,null,builtin,filter,band,lang).flatMap(l => l.videos.map(v => [v.id,v])));
    const exclude = new Set([id,...blocked,...recent.ids]);
    const candidates = Array.isArray(msg.candidates) ? [...new Set(msg.candidates.slice(0,36)
      .filter(k => typeof k === 'string' && ID_RE.test(k) && !exclude.has(k)))] : [];
    const related = candidates.map(k => screened.get(k)).filter(v => v && sources.some(c => c.id === v.channelId && learningRank(c)));
    const expand = () => sameProfile(cfg) && older(band) && cfg.band?.youtubeMode === 'focus';
    if (related.length < 3 && expand()) {
      // Never retry an existing out-of-band, excluded or previously rejected catalogue entry as a new discovery.
      const known = new Set(sources.filter(c => learningRank(c,band)).flatMap(c => [c.id,c.handle]));
      const hint = k => msg.hints?.[k];
      const outside = candidates.filter(k => !catalogueIds.has(k));
      const fresh = [...outside.filter(k => known.has(hint(k))), ...outside.filter(k => !hint(k))].slice(0,3);
      const checked = await Promise.all(fresh.map(async k => checkRelated(await readPublicVideo(k),k,sources,filter,band,lang)));
      if (!expand()) return fallback();
      related.push(...checked.filter(Boolean));
    }
    if (!sameProfile(cfg)) return fallback();
    return ordered({lang,exclude:[id]},true,related,cfg);
  }

  async function strings(lang) {
    const l = ['en', 'ka', 'ru', 'es', 'zh'].includes(lang) ? lang : 'en';
    if (i18nCache.has(l)) return i18nCache.get(l);
    const get = async (x) => { try { const r = await fetch(api.runtime.getURL(`i18n/focus.${x}.json`)); return r.ok ? await r.json() : {}; } catch { return {}; } };
    const dict = { ...(await get('en')), ...(l === 'en' ? {} : await get(l)) };
    i18nCache.set(l, dict);
    return dict;
  }

  const focusState = (cfg) => {
    if (!cfg) return null;
    const b = cfg.band || {};
    return {
      bibleAllowed: ctx.getConfig()?.bibleAllowed === true,
      focusMode: cfg.focusMode !== false, ageBand: cfg.ageBand, youtubeMode: b.youtubeMode || 'focus',
      kids: Number.isFinite(b.minAge) ? b.minAge < 13 : true, social: b.social || 'block', lang: cfg.lang || 'en',
    };
  };
  const writeState = (cfg) => {
    if (state && cfg && cfg.bibleAllowed !== true && Array.isArray(channels) && builtin) {
      const specVids = new Set(channels.filter((c) => specialistIds.has(c.id)).flatMap((c) => (builtin[c.id] || []).map((v) => v.id)));
      state.ids = state.ids.filter((id) => !specVids.has(id));
    }
    const s = focusState(cfg);
    if (s) api.storage.local.set({ [K.focus]: s }).catch(() => {});
  };
  ctx.onConfig(writeState);

  const whenReady = async () => {
    for (let i = 0; i < 50 && !ctx.ready; i++) await new Promise((r) => setTimeout(r, 20));
    try { await ctx.ready; } catch { /* core failed; answer with defaults */ }
  };

  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('kg:focus:')) return false;
    if (sender.id !== api.runtime.id) return false;
    (async () => {
      await whenReady();
      switch (msg.type) {
        case 'kg:focus:videos': return ordered(msg,false);
        case 'kg:focus:side': return ordered(msg,true);
        case 'kg:focus:after': return afterVideo(msg,sender);
        case 'kg:focus:channels': {
          await loadData();
          const band = bandOf(), lang = ctx.getConfig()?.lang;
          // videos: every video a 3-5 page may show or play (P2-367, review M2): the screened built-in videos of these
          // channels and the values videos of this band (P2-175); screenedOnly says nothing else plays.
          // blocked: videos that failed the screen, a second check.
          const chs = channels.filter(c => c.bands?.includes(band) && CH_RE.test(c.id) &&
            (!specialistIds.has(c.id) || (ctx.getConfig()?.bibleAllowed && older(band) && builtin[c.id]?.some(v => optional(c,v)))));
          const ft = topicFilter();
          const ids = [...chs.flatMap((c) => (builtin[c.id] || []).filter(v => (specialistIds.has(c.id) ? optional(c,v) : suitable(v,band,lang)) && !unwanted(ft,v)).map(v => v.id)),
            ...permittedValues(band,lang).filter((x) => x && Array.isArray(x.bands) && x.bands.includes(band) && !unwanted(ft,x)).map((x) => x.id)];
          const cfg = ctx.getConfig();
          return {
            channels: chs.map((c) => ({ id: c.id, handle: c.handle || '', name: c.name || '' })),
            // An old review closes the list; a parent can still allow one video (checksReady keeps that question open).
            videos: !offers() ? [] : [...new Set(ids.filter((id) => typeof id === 'string' && ID_RE.test(id)))],
            blocked, screenedOnly: true, checksReady,
            ageBand: band, youtubeMode: cfg?.band?.youtubeMode || 'focus',
          };
        }
        // An empty shelf leads to the lessons on the new tab page. They work without the internet.
        case 'kg:focus:lesson':
          if (!sender.tab || sender.frameId !== 0) return { ok:false };
          await api.tabs.update(sender.tab.id, { url:api.runtime.getURL('pages/newtab.html') });
          return { ok:true };
        case 'kg:focus:i18n': return { strings: await strings(String(msg.lang || (ctx.getConfig() || {}).lang || 'en')) };
        case 'kg:focus:state': return focusState(ctx.getConfig()) || { focusMode: true, ageBand: '9-12', youtubeMode: 'focus', kids: true, social: 'block', lang: 'en' };
        default: return { error: 'unknown' };
      }
    })().then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  });

  // No feeds since P2-367: forget what older versions kept (the feed cache, the Shorts answers, the 6-hour alarm).
  try { Promise.resolve(api.alarms.clear(ALARM)).catch(() => {}); } catch { /* alarms unavailable */ }
  try { Promise.resolve(api.storage.local.remove([K.feeds, K.shorts])).catch(() => {}); } catch { /* storage unavailable */ }
  whenReady().then(() => writeState(ctx.getConfig())).catch(() => {});
}
