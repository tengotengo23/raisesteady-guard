// "Allow this page once" and sites allowed for a while (P2-418): the pure parts, unit-tested.
// The address of a page stays in the background worker (memory and session storage). The agent sees an opaque
// reference and the path, the block page sees the path, and no address goes into a query string, a report or
// a log line. Grants from the agent are never written to storage.local: a restart or lost contact ends them.
import { cleanDomain, hostOf, inDomains } from './domains.js';
import { VIDEO_DOMAINS, AI_DOMAINS } from './guard.js';

// Tracking parameters are dropped; any other query makes a page too vague to open on its own.
const TRACKING = /^(utm_[a-z0-9_]*|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|yclid|_hsenc|_hsmi)$/i;
const PATH_OK = /^\/[\x21-\x7e]{1,199}$/;
const REF_OK = /^[0-9a-f]{32}$/;
// Hosts where one page cannot be told apart from the whole site: players, assistants and search engines. Their
// safe search, suggestion and Restricted Mode rules sit below a page rule, so a page rule there would switch them off.
const SEARCH = /(^|\.)(google\.[a-z]{2,3}(\.[a-z]{2})?|bing\.com|duckduckgo\.com|yahoo\.com|ecosia\.org|yandex\.[a-z]{2,3}(\.[a-z]{2})?|ya\.ru|brave\.com|startpage\.com|qwant\.com)$/;
const SUB_TYPES = ['stylesheet', 'script', 'image', 'font', 'media'];

export const PAGE_PRIORITY = 165; // above the parent's block (160), below the daily limit (200) and everything stricter
export const VISIT_RULE_BASE = 5000; // session rule ids; dynamic rules stay below 2000
export const LIVE_MAX_MS = 60 * 60 * 1000; // no grant lasts longer than an hour from the agent's last answer
export const MOVED_MS = 5 * 60 * 1000; // how long the block page explains that an allowed page went elsewhere
export const CLOCK_BACK_MS = 60 * 1000; // a clock set back by more than this ends every grant

function strip(u) {
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  if (![...u.searchParams.keys()].length) u.search = '';
  u.hash = '';
  return u;
}

/** An address without '#...' and tracking parameters, or null. */
export function docKey(raw) {
  try { return strip(new URL(String(raw || ''))).href; } catch { return null; }
}
/** True when two addresses name the same document (the browser may move http to https on the way). */
const docId = (raw) => { const k = docKey(raw); return k && k.replace(/^http:/, 'https:'); };
export const sameDoc = (a, b) => { const x = docId(a); return !!x && x === docId(b); };
/** True for a site's home page (only '/', no query apart from tracking): there a child asks for the whole site. */
export function isRoot(raw) {
  const k = docKey(raw);
  if (!k) return false;
  const u = new URL(k);
  return (u.protocol === 'http:' || u.protocol === 'https:') && u.pathname === '/' && !u.search;
}

// Hosts with Restricted Mode headers that are not video sites themselves: a rule for a host above them would
// reach them too.
const GUARDED = ['youtubei.googleapis.com', 'youtube.googleapis.com'];
/** False for hosts where only the whole site can be asked for. */
export function pageHostOk(host) {
  if (!host || inDomains(host, VIDEO_DOMAINS) || inDomains(host, AI_DOMAINS) || inDomains(host, GUARDED) || SEARCH.test(host)) return false;
  return ![...VIDEO_DOMAINS, ...AI_DOMAINS, ...GUARDED].some((d) => d.endsWith('.' + host));
}

/** The exact page a child may ask for once ({url, host, path}), or null when it cannot be told apart safely. */
export function pageTarget(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return null; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.port) return null;
  strip(u);
  if (u.search) return null;
  const host = hostOf(u.href);
  if (!host || cleanDomain(host) !== host || !pageHostOk(host)) return null;
  const path = u.pathname;
  if (path === '/' || !PATH_OK.test(path) || /[*^|]/.test(path)) return null;
  return { url: u.href, host, path };
}

/**
 * Session rules for one page in one tab: the page itself (its exact address over https and over http, top frame
 * only) and what it loads from its own host. Never frames, never another tab, never allowAllRequests.
 * `held`: block entries inside the host, which stay blocked.
 */
export function visitRules(ids, tabId, url, host, held = []) {
  const rest = url.replace(/^https?:/, '');
  const source = new URL(url);
  const scope = { tabIds: [tabId], requestMethods: ['get'] };
  const main = (id, scheme) => ({ id, priority: PAGE_PRIORITY, action: { type: 'allow' },
    condition: { ...scope, urlFilter: `|${scheme}${rest}|`, isUrlFilterCaseSensitive: true, resourceTypes: ['main_frame'] } });
  return [
    main(ids[0], 'https:'),
    main(ids[1], 'http:'),
    { id: ids[2], priority: PAGE_PRIORITY, action: { type: 'allow' },
      condition: { ...scope, urlFilter: `|${source.origin}/`, initiatorDomains: [source.hostname],
        requestDomains: [host], ...(held.length ? { excludedRequestDomains: held } : {}), resourceTypes: SUB_TYPES } },
  ];
}

/** Three free session rule ids in a row for a new visit. */
export function freeIds(used) {
  const taken = new Set(used);
  let id = VISIT_RULE_BASE;
  while (taken.has(id) || taken.has(id + 1) || taken.has(id + 2)) id += 3;
  return [id, id + 1, id + 2];
}

/** The agent's grants, checked: sites [{site, until}] and pages [{ref, domain, until, used}], at most an hour each. */
export function liveFrom(st, now) {
  const left = (x) => { const v = Number(x && x.remainingMs); return Number.isFinite(v) && v > 0 ? Math.min(v, LIVE_MAX_MS) : 0; };
  const sites = [], pages = [];
  for (const x of Array.isArray(st && st.sites) ? st.sites : []) {
    const site = cleanDomain(x && x.site), ms = left(x);
    if (site && ms) sites.push({ site, until: now + ms });
  }
  for (const x of Array.isArray(st && st.pages) ? st.pages : []) {
    const ref = String((x && x.ref) || ''), domain = cleanDomain(x && x.domain), ms = left(x);
    if (REF_OK.test(ref) && domain && ms) pages.push({ ref, domain, until: now + ms, used: x.used === true });
  }
  return { sites, pages, at: now };
}

/** Sites open for a while at `now`; none when the clock was set back. */
export function liveSitesAt(live, now) {
  if (!live || !Array.isArray(live.sites) || !(now >= (live.at || 0) - CLOCK_BACK_MS)) return [];
  return live.sites.filter((x) => x.until > now).map((x) => x.site);
}

/** The earliest end among live sites and open visits, or 0. */
export function nextExpiry(live, visits, now) {
  let next = 0;
  const see = (u) => { if (u > now && (!next || u < next)) next = u; };
  for (const x of (live && live.sites) || []) see(x.until);
  for (const v of visits || []) see(v.until);
  return next;
}

/**
 * Why an open page must close now, or null. `fresh`: the agent answered within VISIT_FRESH_MS. `live`: its last
 * grants; an answer newer than the visit that no longer lists the page means the parent took it back.
 */
export function visitEnd(v, { now, fresh, parentMode, live }) {
  if (parentMode) return 'parent-mode';
  if (!fresh) return 'offline';
  if (!(now >= v.at - CLOCK_BACK_MS) || v.until <= now) return 'expired';
  if (live && live.at > v.at) {
    const page = (live.pages || []).find((p) => p.ref === v.ref);
    if (!page || (v.host && (page.domain !== v.host || !page.used))) return 'revoked';
    if (page.until <= now) return 'expired';
  }
  return null;
}
export const VISIT_FRESH_MS = 60 * 1000; // an open page needs an agent answer at least this recent
export const VISIT_WATCH_MS = 10 * 1000; // how often the agent is asked while a page is open

/** The state without the parent's block for this host: anything still in it stops the page too. */
export function withoutBlockFor(s, host) {
  return { ...s, block: (s.block || []).filter((d) => !(host === d || host.endsWith('.' + d))) };
}
/** Block entries strictly inside the host: they still hold while its page is open. */
export const heldUnder = (block, host) => (block || []).filter((b) => b !== host && b.endsWith('.' + host));

/** Every domain a rule list could name for a host (games.example.com: itself and example.com). */
export function hostSuffixes(host) {
  const parts = String(host || '').split('.');
  const out = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join('.'));
  return out;
}
/** True when the text of a category rule file names the host or a domain above it. */
export function inCategoryText(text, host) {
  return !!text && !!host && hostSuffixes(host).some((d) => text.includes(`"${d}"`));
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
/** 32 random bytes as hex: the key for page references, kept for one browser session. */
export const newKeyHex = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export function importPageKey(rawHex) {
  const bytes = new Uint8Array(rawHex.match(/../g).map((h) => parseInt(h, 16)));
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
/** The opaque reference for a page: the first 16 bytes of HMAC-SHA-256 over its address, as hex. */
export async function pageRef(key, url) {
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(url));
  return hex(new Uint8Array(sig).slice(0, 16));
}
