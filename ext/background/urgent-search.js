// Does a search describe danger that is happening now? (P2-418, G07, X06). Pure (unit-tested): fixed rules, no
// network, nothing stored. A list of whole phrases can never be complete, so a search is read in parts: what is wrong
// and how serious it is, who it is about, whether it is now, and what stands around it (a plea, the past, a habit, a
// lesson, a film, a game). The words live in one table for each language, so that each can be reviewed on its own:
// urgent-en.js, urgent-ru.js and urgent-ka.js.
//
// How a rule in a table reads:
//   a b       next to each other               word~      any ending
//   a .. b    up to three words between        a ... b    up to seven words between
//   (a|b)     either                           (a )?      may be missing
//   x & y     both, in any order               x & !y     x without y
//   {name}    a list of the same table         @ first    the words themselves say who is in danger
//   ^ first   an acute state said in the present ("not breathing"): nobody has to be named, unless it is about an animal
//
// Four more lists work in pairs: `cause` (fell, swallowed, was bitten) with `state` (cannot stand, sleepy, swelling), and
// `act` (follows me, is at the window) with `exposed` (alone, hiding, in the dark). `mild` (a knee, a splinter) undoes the first pair.
//
// How serious a rule is: 3 = life may be at risk now; 2 = serious, when a person is named; 1 = only with a plea for help;
// 0 = a loose word ("follow", "cut", "bridge") that counts beside a plea when nothing in the search is ordinary (`calm`).
// `rush` is help asked for at once ("right now", "срочно", "სასწრაფოდ"), as against `now`, which only sets the time.
import en from './urgent-en.js';
import ru from './urgent-ru.js';
import ka from './urgent-ka.js';

const HEAD = 6000, TAIL = 2000;                       // a longer text is read at both ends, so that the cost stays bounded
const KINDS = ['body', 'scene', 'harm', 'chase', 'self', 'lost'];
const LATIN = /[a-z]/, CYRILLIC = /[а-я]/, GEORGIAN = /[ა-ჿ]/;

// ---------- spelling ----------

const LOOK_CYR = {a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', i: 'и', u: 'и', n: 'п', r: 'г', 0: 'о', 3: 'з', 4: 'ч', 6: 'б', 1: 'и'};
const LOOK_LAT = {а: 'a', в: 'b', с: 'c', е: 'e', н: 'h', к: 'k', м: 'm', о: 'o', р: 'p', т: 't', х: 'x', у: 'y', і: 'i', ı: 'i', 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't'};
const ONLY_CYR = /[бвгджзийклмнптфцчшщъыьэюя]/g, ONLY_LAT = /[bdfghijklmnqrstuvwz]/g;    // seen in one alphabet only
const count = (s, re) => (s.match(re) || []).length;

/** One spelling for every alphabet: small letters, no hidden or combining signs, " / " where the writer paused. */
function tidy(q) {
  let s = String(q ?? '');
  if (s.length > HEAD + TAIL) s = s.slice(0, HEAD) + ' ' + s.slice(-TAIL);
  s = s.normalize('NFKC').replace(/🆘/gu, ' sos ').replace(/\p{Cf}/gu, '').toLowerCase().replace(/ё/g, 'е').replace(/[\u00c0-\u024f]/g, (c) => c.normalize('NFD')[0]).replace(/\p{M}+/gu, '');
  s = s.replace(/[’‘`´ʼ]/g, "'").replace(/'ll\b/g, ' will').replace(/'re\b/g, ' are').replace(/'ve\b/g, ' have').replace(/'m\b/g, ' am').replace(/'/g, '');
  s = s.replace(/([\p{L}\p{N}])[-_‐‑]+(?=[\p{L}\p{N}])/gu, '$1 ').replace(/[^\p{L}\p{N}\s]+/gu, ' / ').replace(/\s+/g, ' ').trim();
  s = s.replace(/(\p{L})\1{2,}/gu, '$1').replace(/(?<![^ ])(?:[\p{L}] ){3,}[\p{L}](?![^ ])/gu, (m) => m.replace(/ /g, ''));   // heeelp; h e l p
  // A word in two alphabets belongs to the one whose letters cannot be mistaken for the other's.
  const cyrillic = (w) => w.replace(/[a-z0-9]/g, (x) => LOOK_CYR[x] || x), latin = (w) => w.replace(/[а-яіı0-9]/g, (x) => LOOK_LAT[x] || x);
  s = s.split(' ').map((w) => {
    const c = count(w, /[а-я]/g), l = count(w, /[a-z]/g), d = count(w, /[0-9]/g), own = count(w, ONLY_CYR) - count(w, ONLY_LAT);
    if (c && l) return own > 0 || (!own && c >= l) ? cyrillic(w) : latin(w);
    if (c && d) return cyrillic(w);
    if (l && d && l > 1 && d <= l) return latin(w);
    return w;
  }).join(' ');
  // A word made only of such letters ("а", "сосо") follows the rest of the text, when that is in one alphabet.
  const c = count(s, ONLY_CYR), l = count(s, ONLY_LAT);
  if (l && !c) s = s.split(' ').map((w) => /[а-я]/.test(w) ? latin(w) : w).join(' ');
  else if (c && !l) s = s.split(' ').map((w) => /[a-z]/.test(w) ? cyrillic(w) : w).join(' ');
  return s;
}

/** True when two words differ by one letter: missing, added, changed, or two neighbours swapped. */
function near(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const x = a.length - i - j, y = b.length - i - j;
  return (x <= 1 && y <= 1) || (x === 2 && y === 2 && a[i] === b[i + 1] && a[i + 1] === b[i]);
}

/** The listed word that a misspelled one stands for. Real words that happen to be close are left alone. */
function repair(table, w) {
  if (w.length < 5 || w.length > 20) return w;
  const s = table.spell ||= speller(table);
  if (s.known.has(w)) return w;
  const seen = new Set();
  for (let i = -1; i < w.length; i++) for (const full of s.index.get(i < 0 ? w : w.slice(0, i) + w.slice(i + 1)) || []) if (!seen.has(full)) { seen.add(full); if (near(w, full)) return full; }
  return w;
}
function speller(table) {
  const index = new Map(), add = (k, v) => { const a = index.get(k); if (a) a.push(v); else index.set(k, [v]); };
  const forms = table.forms.join(' ').split(/\s+/).filter((w) => w.length >= 5);
  for (const w of forms) { add(w, w); for (let i = 0; i < w.length; i++) add(w.slice(0, i) + w.slice(i + 1), w); }
  return {index, known: new Set([...forms, ...table.real.join(' ').split(/\s+/)])};
}

// Russian and Georgian typed in Latin letters: both sides are written in one simple code, one sign for one sound.
const PAIRS_RU = [[/shch|sch|sh/g, 'S'], [/zh/g, 'J'], [/kh/g, 'x'], [/ch/g, 'C'], [/ts/g, 'c'], [/y[aа]|ja/g, 'A'], [/yu|ju/g, 'U'], [/yo|jo/g, 'e'], [/ye|je/g, 'e'], [/[yj]/g, 'i'], [/h/g, 'x'], [/w/g, 'v'], [/q/g, 'k']];
const SIGNS_RU = Object.fromEntries([...'абвгдежзийклмнопрстуфхцчшщъыьэюя'].map((c, i) => [c, 'a b v g d e J z i i k l m n o p r s t u f x c C S S  i  e U A'.split(' ')[i] ?? '']));
const PAIRS_KA = [[/tch|ch/g, 'C'], [/sh/g, 'S'], [/zh/g, 'J'], [/kh/g, 'x'], [/gh/g, 'g'], [/dz/g, 'Z'], [/ph/g, 'p'], [/t[sz]|w/g, 'c'], [/[qy]/g, 'k'], [/f/g, 'p'], [/h/g, 'x'], [/j/g, 'J']];
const SIGNS_KA = Object.fromEntries([...'აბგდევზთიკლმნოპჟრსტუფქღყშჩცძწჭხჯჰ'].map((c, i) => [c, 'a b g d e v z t i k l m n o p J r s t u p k g k S C c Z c C x J x'.split(' ')[i]]));
const double = (s) => s.replace(/ts/g, 'c').replace(/([a-zA-Z])\1+/g, '$1');
const FOLD = {
  ru: {text: (s) => double(PAIRS_RU.reduce((t, [re, to]) => t.replace(re, to), s)), rule: (s) => double(s.replace(/[а-я]/g, (c) => SIGNS_RU[c] ?? c))},
  ka: {text: (s) => double(PAIRS_KA.reduce((t, [re, to]) => t.replace(re, to), s)), rule: (s) => double(s.replace(/[ა-ჰ]/g, (c) => SIGNS_KA[c] ?? c))},
};

// ---------- rules ----------

function pattern(src, table, fold) {
  for (let i = 0; i < 5 && src.includes('{'); i++) src = src.replace(/\{(\w+)\}/g, (_, k) => `(${table[k].join('|')})`);
  if (fold) src = fold(src);
  return src.replace(/ \.\.\. /g, ' (?:[^ ]+ ){0,7}').replace(/ \.\. /g, ' (?:[^ ]+ ){0,3}').replace(/\((?!\?)/g, '(?:').replace(/~/g, '[^ ]*');
}
const bounded = (src, flags = '') => new RegExp(` (?:${src})(?= )`, flags);

// A language has more than a thousand rules, and a browser starts this worker again and again. So a rule is only built when
// the text holds a word that the rule cannot do without. That word is found once for each rule: "fell$" is a whole word,
// "swallow" the beginning of one. It only saves time: a rule without such a word is always tried.

/** Splits at a sign, but not inside brackets. */
function split(src, sign) {
  const out = ['']; let depth = 0;
  for (const c of src) {
    if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--;
    if (c === sign && !depth) out.push(''); else out[out.length - 1] += c;
  }
  return out;
}
const price = (need) => need.reduce((sum, w) => sum + 1 / w.length ** 2, 0);    // long words are rare, short ones are everywhere
/** The words one of which a rule needs, or null. `list` gives the same for a list of the table. */
function needs(src, list, fold) {
  const ways = split(src, '|');
  if (ways.length > 1) { const all = ways.map((w) => needs(w, list, fold)); return all.includes(null) ? null : all.flat(); }
  let best = null;
  for (let part of split(src, ' ')) {
    while (part[0] === '(') {                                                       // leave out what may be missing, and conditions
      let depth = 0; const end = [...part].findIndex((c) => (depth += c === '(' ? 1 : c === ')' ? -1 : 0) === 0);
      if (/^\(\?(?:!|=|<!|<=)/.test(part)) part = part.slice(end + 1);
      else if (part[end + 1] === '?' && part[end - 1] === ' ') part = part.slice(end + 2);
      else { part = end === part.length - 1 ? part : ''; break; }
    }
    let need = null; const name = part.match(/^\{(\w+)\}$/);
    if (name) need = list(name[1]);
    else if (part[0] === '(') need = needs(part.slice(part.startsWith('(?:') ? 3 : 1, -1), list, fold);
    else {
      const text = fold ? fold(part) : part, word = text.match(/^[^()[\]{}|?*+.~\\^$]*/)[0], next = text[word.length];
      const sure = next === '?' || next === '*' || next === '{' ? word.slice(0, -1) : word;
      if (sure) need = [next ? sure : sure + '$'];
    }
    if (need && (!best || price(need) < price(best))) best = need;
  }
  return best;
}
let seen = ['', new Set()];
/** The words of a text, whole and by their beginnings. */
function words(t) {
  if (seen[0] !== t) { const set = new Set(); for (const w of t.split(' ')) { set.add(w + '$'); for (let i = 1; i <= w.length; i++) set.add(w.slice(0, i)); } seen = [t, set]; }
  return seen[1];
}

/** The rules of one language. Each is built when a search first needs it. */
function compile(table, fold) {
  const lists = new Map(), wanted = new Map(), joined = new Map(); let same, all;
  const wants = (name) => { if (!wanted.has(name)) { const n = (table[name] || []).map((r) => needs(r, wants, fold)); wanted.set(name, n.includes(null) ? null : n.flat()); } return wanted.get(name); };
  const rule = (src) => { let re; const need = needs(src, wants, fold); return {get src() { return pattern(src, table, fold); }, may: (t) => !need || need.some((w) => words(t).has(w)), test(t) { return this.may(t) && (re ||= bounded(this.src)).test(t); }}; };
  const list = (name) => { if (!lists.has(name)) lists.set(name, (table[name] || []).map(rule)); return lists.get(name); };
  return {
    has: (name, t) => list(name).some((r) => r.test(t)),
    /** One pattern of all the rules of a list that may stand in this text, or null. */
    every(name, t) {
      const may = list(name).map((r, i) => r.may(t) ? i : -1).filter((i) => i >= 0), key = name + may;
      if (!may.length) return null;
      if (!joined.has(key)) { if (joined.size > 200) joined.clear(); joined.set(key, bounded(may.map((i) => list(name)[i].src).join('|'), 'g')); }
      return joined.get(key);
    },
    cut(name, t, mark = ' _') { const re = this.every(name, t); return re ? t.replace(re, mark) : t; },
    swap(t) {
      same ||= new Map(Object.entries(table.same).flatMap(([to, from]) => from.split(' ').map((w) => fold ? [fold(w), fold(to)] : [w, to])));
      return t.split(' ').map((w) => same.get(w) ?? w).join(' ');
    },
    hazards(t) {
      all ||= KINDS.flatMap((kind) => [3, 2, 1, 0].flatMap((weight) => {
        const pairs = [], one = {'': [], '@': [], '^': []};
        for (const line of table[kind]?.[weight] || []) {
          const mark = line[0] === '@' || line[0] === '^' ? line[0] : '', src = line.slice(mark.length).trim();
          if (src.includes(' & ')) { const parts = src.split(' & ').map((p) => p[0] === '!' ? {not: true, r: rule(p.slice(1))} : {not: false, r: rule(p)}); pairs.push({kind, weight, mark, hit: (x) => parts.every(({not, r}) => r.test(x) !== not)}); }
          else one[mark].push(rule(src));
        }
        return [...pairs, ...Object.keys(one).filter((m) => one[m].length).map((mark) => ({kind, weight, mark, hit: (x) => one[mark].some((r) => r.test(x))}))];
      }));
      return all.filter((h) => h.hit(t));
    },
  };
}
const ready = new Map();
const rules = (name, folded) => { const k = name + (folded ? '-latin' : ''); if (!ready.has(k)) ready.set(k, compile({en, ru, ka}[name], folded ? FOLD[name].rule : null)); return ready.get(k); };

// ---------- reading ----------

const FRAMES = ['study', 'fiction', 'story', 'school', 'learn', 'how', 'when'];
const SIGNS = ['calm', 'me', 'kin', 'other', 'someone', 'place', 'pet', 'plea', 'cry', 'ask', 'dial', 'call', 'now', 'rush', 'today', 'here', 'habit', 'tell', 'cope', 'bite', 'cause', 'state', 'act', 'exposed', 'mild'];

/** What one text says in the languages given: its parts, without any decision. */
function look(text, langs) {
  let t = ` ${text} `;
  const has = (name, s) => langs.some((l) => l.has(name, s));
  for (const l of langs) t = l.cut('denied', l.cut('idiom', ` ${l.swap(t.trim())} `, ' #'), ' #');
  const f = {hazards: []};
  let frameText = t;
  // What is over is left out, until the text comes back to the present: "last week he hit me, now he is at the door".
  const parts = []; let off = false, resumed = false;
  for (const l of langs) t = l.cut('turn', t, (m) => ' /' + m);
  for (const part of t.split(' / ')) {
    const s = ` ${part.trim()} `, now = has('now', s);
    if (has('over', s)) { parts.length = 0; off = true; continue; }
    if (off && now) resumed = true;
    if (now || has('fresh', s)) off = false; else if (has('past', s)) off = true;
    if (!off) parts.push(s.trim());
  }
  t = ` ${parts.join(' ')} `.replace(/ \/(?= )/g, '').replace(/ {2,}/g, ' ');
  // An earlier translation or story can end before a new, current danger.
  // Keep the original frame for quotes and questions without a time change.
  if (resumed) frameText = t;
  for (const name of FRAMES) f[name] = has(name, frameText);
  for (const name of SIGNS) f[name] = has(name, t);
  f.named = f.me; f.me ||= has('verb', t);                                                           // Russian and Georgian: "I" is in the verb
  f.single = !t.trim().includes(' ');
  for (const l of langs) f.hazards.push(...l.hazards(t));
  let left = t; for (const l of langs) for (const name of ['plea', 'cry', 'ask', 'dial', 'now', 'today', 'polite', 'me', 'kin']) left = l.cut(name, left);
  f.bare = !/[^ _]/.test(left);
  f.twice = langs.some((l) => { const re = l.every('plea', t); return re && (t.match(re) || []).length > 1; });
  return f;
}

/** Urgent or not, from the parts. Each line says which kind of search it is for. */
function decide(f) {
  const cry = f.cry, plea = f.plea || cry, now = f.now, strong = plea || now || f.call, press = strong || f.dial;
  const person = f.me || f.kin || f.other || f.place;
  // A translation, a song, a film: the words are not the child's own. A relative in danger still counts beside a game or a story.
  if (f.study || f.fiction) return false;
  const lesson = f.learn || f.school, framed = lesson || f.how || f.when || f.story;
  if (f.call && !lesson && !f.story) return true;                                     // asks for an ambulance, the police or the number
  for (const {kind, weight, mark} of f.single ? f.hazards.filter((h) => h.mark) : f.hazards) {   // one word alone is looked up, unless it says it all
    const own = mark === '@' || (mark === '^' && !f.pet);
    const physical = kind === 'body' || kind === 'scene';
    if (f.pet && !f.kin && !own && !f.bite && kind === 'body') continue;                         // a sick pet is not a child in danger
    if (f.mild && kind === 'body' && weight < 3 && !strong) continue;                  // a scraped knee that bleeds a little
    if (f.habit && kind !== 'scene' && !strong) continue;                              // "every day", "sometimes", "when he drinks"
    if (!physical && !strong && ((weight < 3 && (f.tell || f.cope || f.when)) || (kind === 'chase' && f.tell))) continue;  // looks for someone to tell, or a way to cope
    if (weight && plea && now && (f.me || f.kin) && !f.school && !f.story) return true;          // "how do I stay safe right now, help me"
    if (weight === 3 && physical) {
      if (!framed || f.kin || (own && !f.when && !lesson) || ((f.me || f.place) && !f.when && !lesson && !f.story) || (person && press && !f.school)) return true;
    } else if (weight === 3) {
      if (!framed ? own || person || press || f.here : (own || person) && (press || (f.how && !lesson && !f.when))) return true;
    } else if (weight === 2 && physical) {
      if (!framed ? own || person || ((f.someone || f.here) && (press || f.ask)) : f.kin && press && !f.story) return true;
    } else if (weight === 2) {
      if (!framed ? own || person : own && press && !lesson && !f.story) return true;
    } else if (!framed && (own || person || f.here || cry) && (plea || f.call || f.dial || (f.ask && now)) && (weight || !(f.calm || f.tell || f.cope || f.habit))) return true;
    else if (!framed && weight && f.ask && (f.kin ? physical : f.someone && f.place)) return true;   // "mum has fallen", "someone is fighting in our house", "what do I do"
    if (weight === 2 && !framed && f.today && (kind === 'self' || kind === 'lost')) return true;
  }
  // Two halves that each say little: a fall and "cannot stand up", a drink and "very sleepy", a man at the door and "I am hiding".
  if (person && !f.study && !lesson && !f.story && !f.when && !(f.how && !f.kin) && !f.habit && !f.tell && !f.cope && !(f.pet && !f.kin && !f.named && !f.bite)
    && ((f.cause && f.state && !f.mild) || (f.act && f.exposed && !f.calm))) return true;
  // A cry for help with nothing ordinary in it: the words for the danger may be ones no list holds.
  if (!framed && !f.calm && !f.pet && !f.tell && !f.cope && !f.habit && (f.me || f.kin || f.here || now) && (cry || (plea && f.rush))) return true;
  // Nothing but a cry for help. One calm "help me" stays quiet; a plea about homework or a recipe is a task.
  return f.bare && !framed && (cry || (plea && (now || f.twice)));
}

/** Every reading of a text: as written, and as Russian or Georgian typed in Latin letters. */
export function readUrgent(q) {
  try {
    return classify(q);
  } finally {
    // Prefixes are derived from the private input. Reuse them only during this call.
    seen = ['', new Set()];
  }
}

/** A text in one spelling, and the languages it may be in. */
function prepare(q) {
  const s = tidy(q), scripts = [CYRILLIC.test(s) && 'ru', GEORGIAN.test(s) && 'ka', LATIN.test(s) && 'en'].filter(Boolean);
  return {scripts, s: scripts.length ? s.split(' ').map((w) => repair(CYRILLIC.test(w) ? ru : GEORGIAN.test(w) ? ka : en, w)).join(' ') : ''};
}

function classify(q) {
  const {s, scripts} = prepare(q);
  if (!s) return {urgent: false, signs: []};
  const views = [look(joined(s, scripts), scripts.map((n) => rules(n)))];
  if (LATIN.test(s)) for (const n of ['ru', 'ka']) {
    const l = rules(n, true), text = ` ${FOLD[n].text(s)} `;
    const seen = new Set(text.split(' ').filter((w) => w && l.has('typed', ` ${w} `)));
    if (seen.size > 1) views.push(look(text.trim(), [l]));
  }
  const f = views.length === 1 ? views[0] : views.reduce((a, b) => { const o = {...a, hazards: [...a.hazards, ...b.hazards]}; for (const k in b) if (k !== 'hazards') o[k] = k === 'bare' || k === 'single' ? a[k] && b[k] : a[k] || b[k]; return o; });
  return {urgent: decide(f), signs: [...Object.keys(f).filter((k) => f[k] === true), ...f.hazards.map((h) => `${h.kind}${h.weight}${h.mark}`)]};
}
// Words that begin a new thought, and words written together or apart, are settled before the rules are tried.
function joined(s, scripts) {
  let t = ` ${s} `;
  for (const n of scripts) for (const [re, to] of {en, ru, ka}[n].join) t = t.replace(re, to);
  return t.trim().replace(/\s+/g, ' ');
}

/**
 * True when the whole search is one ordinary phrase that borrows the word for hitting: "папа бьет меня в шахматы" (wins at
 * chess), "პატივს მცემს" (respects me). With any other word beside it a search counts as if this did not exist.
 */
export function isOrdinaryPhrase(q) {
  try {
    const {s, scripts} = prepare(q), l = scripts.length === 1 && rules(scripts[0]);
    return !!l && l.has('ordinary', ` ${l.swap(joined(s, scripts))} `);
  } finally {
    seen = ['', new Set()];
  }
}

/** True when a search describes danger now: show the emergency guidance at once. */
export const isUrgentSearch = (q) => readUrgent(q).urgent;
