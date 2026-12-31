// Parse locally. Only a fixed broad category may cross the reporting boundary.
// Google, Bing, DuckDuckGo, Yahoo, Ecosia, Yandex and YouTube search; trimmed, lower case, at most 100 characters.

import { isHelpSearch, isPersonalSearch, isUrgentSearch } from './help-search.js';

export const MAX_SEARCH_LEN = 100;

const ENGINES = [
  // [host test, path test, query parameter]
  [(h) => /(^|\.)google\.[a-z.]{2,6}$/.test(h) && !/^(mail|docs|drive|maps|news|play|translate)\./.test(h), (p) => p === '/search', 'q'],
  [(h) => /(^|\.)bing\.com$/.test(h), (p) => p === '/search' || p === '/videos/search' || p === '/images/search', 'q'],
  [(h) => /(^|\.)duckduckgo\.com$/.test(h), (p) => p === '/' || p === '/html' || p === '/html/' || p === '/lite' || p === '/lite/', 'q'],
  [(h) => /(^|\.)search\.yahoo\.com$/.test(h), (p) => p.startsWith('/search'), 'p'],
  [(h) => /(^|\.)ecosia\.org$/.test(h), (p) => p === '/search' || p === '/videos' || p === '/images', 'q'],
  [(h) => /(^|\.)yandex\.(ru|com|by|kz|uz|com\.tr|com\.am|com\.ge)$/.test(h) || /(^|\.)ya\.ru$/.test(h), (p) => p === '/search' || p === '/search/' || p === '/video/search' || p === '/images/search', 'text'],
  [(h) => /(^|\.)youtube\.com$/.test(h), (p) => p === '/results', 'search_query'],
];

/** Cleans a search: trimmed, lower case, spaces folded, at most 100 characters; '' when empty. */
export function cleanSearch(q) {
  let s = String(q ?? '').toLowerCase().replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...s];
  if (chars.length > MAX_SEARCH_LEN) s = chars.slice(0, MAX_SEARCH_LEN).join('').trim();
  return s;
}

/** Full local input for topic checks. Never use this result for a report. */
export function searchText(url) {
  let u;
  try { u = new URL(url); } catch { return ''; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  const engine = ENGINES.find(([hostOk, pathOk]) => hostOk(host) && pathOk(decode(u.pathname)));
  if (!engine) return '';
  const words = [];
  for (const fields of [u.searchParams,new URLSearchParams(u.hash.slice(1))]) {
    for (const [k,v] of fields) if (k.toLowerCase()===engine[2]) words.push(decode(v));
  }
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

export const HELP_MARK = '#kg-help';
const MAX_PARTS = 40;
const SUBJECTS = new Map();
for (const [category, list] of Object.entries({
  learning: ['fractions','fractions for kids','algebra','geometry','multiplication table','how to add fractions','წილადები','გეომეტრია','გამრავლების ტაბულა','дроби','геометрия','таблица умножения'],
  nature: ['volcano facts','how do volcanoes work','photosynthesis','water cycle','ფოტოსინთეზი','ვულკანები','წყლის წრებრუნვა','фотосинтез','вулканы','круговорот воды'],
  creative: ['origami','watercolour techniques','paper planes','ორიგამი','ქაღალდის თვითმფრინავი','აკვარელი','оригами','акварель','бумажный самолёт'],
})) for (const phrase of list) SUBJECTS.set(phrase, category);

// Only whole combinations of reviewed concepts and tasks qualify. Never
// discard unknown words to obtain a match. Each row keeps its own grammar.
for (const [category, before, after] of [
  ['learning', ['adding','subtracting','multiplying','dividing'], ['fractions','decimals']],
  ['learning', ['წილადების','ათწილადების'], ['შეკრება','გამოკლება','გამრავლება','გაყოფა']],
  ['learning', ['сложение','вычитание','умножение','деление'], ['дробей','десятичных дробей']],
  ['nature', ['water cycle','photosynthesis','plant life cycle'], ['diagram','drawing','stages']],
  ['nature', ['წყლის წრებრუნვის','ფოტოსინთეზის'], ['სქემა','ეტაპები']],
  ['nature', ['схема','этапы'], ['круговорота воды','фотосинтеза']],
  ['creative', ['origami','paper plane','paper crane'], ['instructions','tutorial','steps']],
  ['creative', ['ორიგამის','ქაღალდის თვითმფრინავის'], ['ინსტრუქცია','გაკვეთილი']],
  ['creative', ['инструкция по','урок по'], ['оригами','рисованию']],
]) for (const a of before) for (const b of after) SUBJECTS.set(a+' '+b, category);

function decode(s) {
  for (let i=0; i<3 && /%[0-9a-f]{2}/i.test(s); i++) {
    try { s=decodeURIComponent(s); } catch { break; }
  }
  return s;
}
const route = /(?:^|[/?&#=])(search(?:_query)?|results?|find|redirect|url|query|поиск|ძიება)(?:[./?#=&]|$)/i;
// Matching a URL for local protection is intentionally broader than trusting
// its origin for a count or retry. Never save a redirector's destination.
const knownOrigin = u => !u.port && /^(?:(?:www|m|html|lite)\.)?(?:google\.(?:com|co\.uk|ge|ru|de|fr|ca|com\.au|co\.in)|bing\.com|duckduckgo\.com|search\.yahoo\.com|ecosia\.org|yandex\.(?:com|ru|by|kz|uz|com\.tr|com\.am|com\.ge)|ya\.ru|youtube\.com)$/i.test(u.hostname);
const queryKey = /^(q|p|query|s|text|search.*|keywords?|term|url|u|src|r|target|next|redirect.*|return.*|dest.*|continue)$/i;
function inspect(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const path=decode(u.pathname), params=[...u.searchParams];
  const engine=ENGINES.find(([hostOk,pathOk])=>hostOk(u.hostname) && pathOk(path));
  const frag=decode(u.hash);
  const sensitive = !!(u.username || u.password || route.test(path) || /%[0-9a-f]{2}|[?&=\s]/i.test(path) ||
    (engine && params.length) || frag ||
    params.some(([k,v])=>queryKey.test(decode(k)) || /[?&#=:/\s]/.test(decode(v)) ||
      !(/^(?:unit|id|page|v|t|list|index|start|feature|autoplay|rel|embed)$/i.test(k) && /^[\w.-]{1,64}$/.test(v))));
  return {u, engine, path, params, frag, sensitive};
}

// Inspect all fields for a plea, including nested and duplicate values. No
// field other than a single unambiguous engine query can contribute a count.
export function searchDecision(raw, helplines = []) {
  const a=inspect(raw);
  const none={category:null,urgent:false,quiet:false};
  if (!a?.sensitive) return none;
  const {u,engine,path,params,frag}=a;
  // The same field twice is also read as one text: "q=my brother&q=is not breathing" is one plea cut in two.
  const values=params.map(([k,v])=>[k.toLowerCase(),decode(v)]), byName=new Map();
  // The same search may continue in the fragment. Keep the original query
  // list intact for reporting, where a fragment always disqualifies a count.
  if (engine && frag) {
    for (const [k,v] of new URLSearchParams(u.hash.slice(1))) {
      if (k.toLowerCase()===engine[2]) values.push([engine[2],decode(v)]);
    }
  }
  for (const [k,v] of values) { const list=byName.get(k); if (list) list.push(v); else byName.set(k,[v]); }
  const repeated=[...byName.values()].filter(v=>v.length>1).map(v=>v.join(' '));
  // A plea can also be spread over different fields, or run on in a bare fragment. The engine's own field may come
  // first or last, so both orders are read.
  const spread=[];
  if (engine && values.length+(frag?1:0)>1) {
    const own=[], rest=[];
    for (const [k,v] of values) (k===engine[2]?own:rest).push(v);
    const tail=frag?[frag]:[];
    spread.push([...values.map(([,v])=>v),...tail].join(' '),[...own,...rest,...tail].join(' '));
  }
  let parts=[path,frag,...new Set(spread),...repeated,...values.map(([,v])=>v)].filter(Boolean)
    .map(s=>s.replace(/[+/?#&=_]/g,' '));
  if (parts.length>MAX_PARTS) parts=[...parts.slice(0,MAX_PARTS),parts.slice(MAX_PARTS).join(' ')]; // a page can send thousands of fields
  const urgent=parts.some(s=>isUrgentSearch(s));
  const quiet=!urgent && parts.some(s=>isHelpSearch(s,helplines) || isPersonalSearch(s,helplines));
  // Accept exactly the extra switch our bundled SafeSearch rule supplies.
  // A different value, duplicate or unrelated field makes the request ambiguous.
  const extra = ['safe=active','adlt=strict','kp=1'][ENGINES.indexOf(engine)];
  const fields = params.filter(([k,v]) => !extra || k+'='+v!==extra);
  if (urgent || quiet || !engine || u.protocol!=='https:' || !knownOrigin(u) ||
      (engine[2]==='p' && path!=='/search') || u.username || u.password || frag ||
      path!==u.pathname || params.length>2 || fields.length!==1 || fields[0][0]!==engine[2]) return {...none,urgent,quiet};
  const value=fields[0][1];
  if (!value || value.length>100 || /[\p{C}%\uFFFD]/u.test(value)) return none;
  return {...none, category: SUBJECTS.get(cleanSearch(value)) || null};
}
export const reportableSearch = (raw, helplines) => searchDecision(raw,helplines).category;
export const sensitiveRoute = raw => !!inspect(raw)?.sensitive;

export function privateAttempt(raw, helplines) {
  const a=inspect(raw);
  if (!a) return '';
  const {u}=a;
  if (u.pathname==='/' && !u.search && u.hash===HELP_MARK) return knownOrigin(u) ? u.origin+'/'+HELP_MARK : HELP_MARK;
  if (a.sensitive) {
    // Unknown redirectors and embedded engines get no saved destination.
    // A synthetic path or a host chosen by a redirect cannot become a grant.
    if (!knownOrigin(u)) return searchDecision(raw,helplines).urgent ? HELP_MARK : '';
    return u.origin+'/'+(searchDecision(raw,helplines).urgent ? HELP_MARK : '');
  }
  return raw;
}

/** Local compatibility helper for tests only (at most 100 characters), or null. */
export const searchQuery = (url) => cleanSearch(searchText(url)) || null;

// A stopped load, or one Guard or the browser blocked: not a broken connection. Firefox gives numbers: stopped,
// redirected, turned into a download, cancelled.
const NOT_BROKEN = /ERR_ABORTED|ERR_BLOCKED_BY|BINDING_ABORTED|ERR_CACHE_MISS|ABORT_ERR|\b(?:215239885[012]|2147500036)\b/i;
/** True when a page did not open because of the connection (DNS, offline, time-out, certificate). */
export const brokenLoad = (error) => typeof error === 'string' && error !== '' && !NOT_BROKEN.test(error);
