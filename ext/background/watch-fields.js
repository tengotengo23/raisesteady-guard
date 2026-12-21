// Shared by the catalogue builder and the browser. Parse JSON as data only.
const ID_RE = /^[\w-]{11}$/;
const CH_RE = /^UC[\w-]{22}$/;
const clean = (s, n = 200) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** The JSON object that follows `marker` in a page (balanced braces, strings respected), or null. Pure. */
export function jsonAfter(html, marker) {
  const s = String(html || '');
  const at = s.indexOf(marker);
  if (at < 0) return null;
  const start = s.indexOf('{', at + marker.length);
  if (start < 0 || start - (at + marker.length) > 8) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; } }
  }
  return null;
}

// The page's own words on why it will not play: its reason, messages and error screen.
const textOf = (t) => (t && typeof t === 'object' ? t.simpleText || (Array.isArray(t.runs) ? t.runs.map((r) => (r && r.text) || '').join('') : '') : String(t || ''));
const reasonOf = (ps) => {
  const er = (ps.errorScreen || {}).playerErrorMessageRenderer || {};
  return [ps.reason, ...(Array.isArray(ps.messages) ? ps.messages : []), er.reason, er.subreason].map(textOf).join(' ');
};
// YouTube's age gate and its content warnings (self-harm and the like); a plain sign-in page is not one (review M1).
const AGE_RE = /confirm your age|age[- ]restrict|inappropriate for some users/i;
const ageGated = (ps) => ps.status !== 'OK' && (/^(AGE_|CONTENT_CHECK)/.test(String(ps.status || '')) || !!ps.desktopLegacyAgeGateReason || AGE_RE.test(reasonOf(ps)));
const BOT_RE = /not a bot|unusual traffic|automated quer/i;

/** P2-367 (review M1): a sign-in wall that says nothing about the video. 'bot' when YouTube asks us to prove we are
 *  not a bot (it wants us to slow down), 'sign-in' for any other sign-in page that is not an age gate (private or
 *  members-only videos), '' otherwise. Such a page is unreadable: never a verdict on the video. Pure. */
export function wallOf(p) {
  const ps = (p && typeof p === 'object' && p.playabilityStatus) || {};
  if (!ps.status || ps.status === 'OK' || ageGated(ps)) return '';
  if (BOT_RE.test(reasonOf(ps))) return 'bot';
  return ps.status === 'LOGIN_REQUIRED' ? 'sign-in' : '';
}

/** P2-367: what the screen reads of a video's public watch page (its ytInitialPlayerResponse): title, the whole
 *  description, tags, length, YouTube's family-safe flag, live state (recorded streams too) and the age gate.
 *  Captions are never read. Pure. */
export function watchFields(p) {
  if (!p || typeof p !== 'object') return null;
  const vd = p.videoDetails || {}, mf = (p.microformat || {}).playerMicroformatRenderer || {}, ps = p.playabilityStatus || {};
  if (!ID_RE.test(vd.videoId || '')) return null;
  return {
    id: vd.videoId, title: clean(vd.title, 300), desc: String(vd.shortDescription || '').slice(0, 12000),
    keywords: (Array.isArray(vd.keywords) ? vd.keywords : []).slice(0, 60).map((k) => clean(k, 80)),
    channelId: CH_RE.test(vd.channelId || '') ? vd.channelId : '', channel: clean(vd.author, 100),
    lengthSec: Number(vd.lengthSeconds) || 0, live: vd.isLiveContent === true || vd.isLive === true || vd.isUpcoming === true,
    familySafe: mf.isFamilySafe === true ? true : mf.isFamilySafe === false ? false : null,
    category: clean(mf.category, 60), published: clean(mf.publishDate, 30).slice(0, 10),
    ageGate: ageGated(ps),
    playable: ps.status === 'OK',
  };
}
