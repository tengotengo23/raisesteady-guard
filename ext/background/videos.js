// Curated videos and focus mode data. Nothing is fetched at run time (P2-367): every video we suggest comes from the
// built-in lists data/videos.json (tools/update-videos.mjs, then tools/screen-videos.mjs) and data/values-videos.json
// (P2-175: reviewed classic fables, parables and stories), and was screened before the release: its watch page read,
// its title, tags and description checked against the term lists; short, live and unflagged videos left out. A list
// without its screen header is not used at all. A channel the screen suspended (screened.suspended) is left out whole;
// screened.drop names the videos that failed, which the 3-5 curated search hides too. Titles on the topic filter's list
// are always left out of what we suggest, also with the parent's topic switch off (P2-175).
// The mix (pickMix): of every ten places five go to the featured channels (pri 2 and 1, two of pri 2 for one of pri 1),
// four to the other channels and one to the cartoon group (cartoon channels and values videos taking turns); a group
// that runs short lends its place to the next. Same day, band and language, same picks.
// Answers kg:focus:* messages:
//   kg:focus:videos   { ageBand, lang, limit }   -> { videos: [{ id, title, channel, channelId, published }], offline, stale, saved }
//     offline = the browser says it is offline and nothing is shown; stale and saved stay false (no feeds since P2-367)
//   kg:focus:side     { ageBand, lang, exclude } -> { videos: [{ id, title, channel }] }   (the watch page's side column)
//   kg:focus:channels { ageBand }                -> { channels: [{ id, handle, name }], videos: [id], blocked: [id], screenedOnly: true }  (curated search, 3-5)
//   kg:focus:i18n     { lang }                   -> { strings }                            (i18n/focus.<lang>.json over en)
//   kg:focus:state                               -> { focusMode, ageBand, youtubeMode, kids, social, lang }
// Also writes kg.b.focus to storage.local so content scripts know the mode at document_start without waking us.
// The feed helpers (parseFeed, dropShorts, mixVideos, pool) are no longer used at run time; their tests still run.

const K = { feeds: 'kg.b.feeds', shorts: 'kg.b.shorts', focus: 'kg.b.focus' }; // feeds, shorts: left by older versions
const ALARM = 'kg-b-videos';
const ID_RE = /^[\w-]{11}$/;
const BIBLE_CHANNEL = 'UCVfwlh9XpX2Y_tQfjeln9QA';
export function familyChannel(id, cfg) {
  return id !== BIBLE_CHANNEL || (cfg?.bibleAllowed === true && ['9-12','13-15','16-17'].includes(cfg.ageBand));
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
    && !unwanted(topics, v);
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
export function pickMix(lists, values, { band, lang = 'en', day = '', n = 12, exclude = [], topics = null } = {}) {
  const size = Math.max(0, Math.floor(Number(n)) || 0);
  if (!size) return [];
  const ex = new Set((Array.isArray(exclude) ? exclude : []).filter((id) => typeof id === 'string' && ID_RE.test(id)));
  const seed = `${day}|${band}|${lang}`, cap = Math.max(2, Math.ceil(size / 4));
  const ls = (Array.isArray(lists) ? lists : []).filter(Boolean).map((l) => ({
    ...l, videos: (l.videos || []).filter((v) => v && ID_RE.test(v.id) && typeof v.title === 'string' && !ex.has(v.id) && !unwanted(topics, v)),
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
  const out = [], seen = new Set();
  for (const slot of mixSlots(size)) {
    for (const g of lend[slot]) {
      let v;
      while ((v = groups[g].shift()) && seen.has(v.id)) { /* a double: next */ }
      if (v) {
        seen.add(v.id);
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

/** A built-in video ({ id, title, channel, published: 'YYYY-MM-DD' }) in the feed's shape. */
export function builtinVideo(v, channelId) {
  if (!v || !ID_RE.test(v.id) || typeof v.title !== 'string') return null;
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(v.published || '') ? Date.parse(`${v.published}T00:00:00Z`) : 0;
  return { id: v.id, title: String(v.title).slice(0, 200), channel: String(v.channel || '').slice(0, 100), channelId, published: Number.isFinite(ts) ? ts : 0 };
}

/**
 * One list per channel: the feed's videos and the built-in ones, without doubles (the feed's copy wins). Each video
 * carries src 'feed' or 'saved'. Videos the topic filter finds in the title, channel or description are dropped.
 * Since P2-367 the runtime passes no feeds: only the screened built-in list. Each list carries the channel's kind
 * and pri for pickMix.
 * channels: [{ id, lang, kind, pri }]; feeds: { id: { videos } }; builtin: { id: [video] }; topics: matcher or null.
 */
export function mergeLists(channels, feeds, builtin, topics = null) {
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
    return { channelId: c.id, lang: c.lang || 'en', kind: c.kind || 'learn', pri: Number(c.pri) || 0, videos };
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
  let checksReady = false;

  const getJSON = async (rel) => { try { return (await (await fetch(api.runtime.getURL(rel))).json()) || {}; } catch { return {}; } };
  // Only screened lists are used (P2-367): a file without its screen header gives nothing; suspended channels go whole.
  const loadData = async () => {
    if (channels && builtin && values) return;
    const [ch, vid, val] = await Promise.all([getJSON('data/channels.json'), getJSON('data/videos.json'), getJSON('data/values-videos.json')]);
    const v = screenedParts(vid), w = screenedParts(val);
    checksReady = v.ok && w.ok && Array.isArray(vid.screened.drop) && Array.isArray(val.screened.drop);
    const out = new Set([...v.suspended, ...w.suspended]);
    channels = (Array.isArray(ch.channels) ? ch.channels : []).filter((c) => c && !out.has(c.id));
    blocked = [...new Set([...v.drop, ...w.drop])];
    // A video that failed the screen in either list never shows (review S1); values of a suspended channel neither (N4).
    const no = new Set(blocked);
    builtin = {};
    if (v.ok && vid.channels && typeof vid.channels === 'object') {
      for (const [id, list] of Object.entries(vid.channels)) builtin[id] = Array.isArray(list) ? list.filter((x) => x && !no.has(x.id)) : [];
    }
    values = w.ok && Array.isArray(val.videos) ? val.videos.filter((x) => x && !no.has(x.id) && !out.has(x.channelId)) : [];
  };
  // Our picks are always filtered (feedTopics: the matcher whatever the parent's topic switch says).
  const topicFilter = () => (typeof ctx.feedTopics === 'function' ? ctx.feedTopics() : typeof ctx.topics === 'function' ? ctx.topics() : null);
  const bandOf = () => ctx.getConfig()?.ageBand || '9-12';
  const permittedChannels = () => (channels || []).filter(c => familyChannel(c.id, ctx.getConfig()));
  const permittedValues = () => (values || []).filter(v => familyChannel(v.channelId, ctx.getConfig()));

  async function videosFor({ ageBand, lang = 'en', limit = 12 } = {}) {
    await loadData();
    const band = bandOf(ageBand), l = String(lang || 'en'), filter = topicFilter();
    if (ctx.getConfig()?.youtubeBlocked) return { videos: [], offline: false, stale: false, saved: false };
    const n = Math.max(1, Math.min(48, Number(limit) || 12));
    const lists = mergeLists(channelsFor(permittedChannels(), band, l), null, builtin, filter);
    const videos = pickMix(lists, permittedValues(), { band, lang: l, day: localDay(), n, topics: filter });
    const online = globalThis.navigator ? navigator.onLine !== false : true;
    return { videos, offline: !videos.length && !online, stale: false, saved: false };
  }

  async function sideFor({ ageBand, lang = 'en', exclude = [] } = {}) {
    await loadData();
    const band = bandOf(ageBand), l = String(lang || 'en'), filter = topicFilter();
    if (ctx.getConfig()?.youtubeBlocked) return { videos: [] };
    const ex = (Array.isArray(exclude) ? exclude : []).filter((id) => typeof id === 'string' && ID_RE.test(id)).slice(0, 5);
    return { videos: sideColumn(mergeLists(channelsFor(permittedChannels(), band, l), null, builtin, filter), permittedValues(), { band, lang: l, day: localDay(), n: 10, exclude: ex, topics: filter }) };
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
  const writeState = (cfg) => { const s = focusState(cfg); if (s) api.storage.local.set({ [K.focus]: s }).catch(() => {}); };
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
        case 'kg:focus:videos': return videosFor(msg);
        case 'kg:focus:side': return sideFor(msg);
        case 'kg:focus:channels': {
          await loadData();
          const band = bandOf();
          // videos: every video a 3-5 page may show or play (P2-367, review M2): the screened built-in videos of these
          // channels and the values videos of this band (P2-175); screenedOnly says nothing else plays.
          // blocked: videos that failed the screen, a second check.
          const chs = permittedChannels().filter((c) => Array.isArray(c.bands) && c.bands.includes(band) && CH_RE.test(c.id));
          const ids = [...chs.flatMap((c) => (Array.isArray((builtin || {})[c.id]) ? builtin[c.id] : []).map((x) => x && x.id)),
            ...permittedValues().filter((x) => x && Array.isArray(x.bands) && x.bands.includes(band)).map((x) => x.id)];
          return {
            channels: chs.map((c) => ({ id: c.id, handle: c.handle || '', name: c.name || '' })),
            videos: [...new Set(ids.filter((id) => typeof id === 'string' && ID_RE.test(id)))],
            blocked, screenedOnly: true, checksReady,
          };
        }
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
