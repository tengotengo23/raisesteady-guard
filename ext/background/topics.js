// Topic filter in the background (P2-161, T1). The matcher is content/topics.js (globalThis.KGTopics).
// topicSearch() is pure (unit-tested); topicsStore() hands the switch and the word list to the page checks
// through storage.local (they read it at page load without waking the background).
import { searchQuery } from './searches.js';
import { inDomains } from './domains.js';

export const TOPICS_KEY = 'kg.topics';

// P2-294: the five switchable categories ('sexual' is always on and has no switch).
export const SWITCHABLE = ['identity', 'violence', 'origins', 'occult', 'bait'];
/** The category switches from the settings: cfg.cats when set (a missing key is on); the legacy
 *  topics:false turns every switchable category off; otherwise all on. */
export function catsOf(cfg) {
  const out = {};
  const c = cfg && cfg.cats && typeof cfg.cats === 'object' ? cfg.cats : null;
  const legacyOff = !!cfg && cfg.topics === false && !c;
  for (const k of SWITCHABLE) out[k] = legacyOff ? false : !(c && c[k] === false);
  return out;
}

/** Helplines are never sent to any block page, by any path (content check, topic check, video time, sweeps). */
export function helplineHost(host, matcher) {
  return !!host && !!matcher && typeof matcher.isHelpline === 'function' && matcher.isHelpline(host);
}

/** This address is a search (7 engines, YouTube too) on the topic and the filter applies: its kind
 *  ('topic' or 'values', P2-175; truthy), else false. */
export function topicSearch(url, cfg, matcher, host) {
  if (!cfg || !matcher) return false;
  if (host && (inDomains(host, cfg.allow || []) || helplineHost(host, matcher))) return false;
  const q = searchQuery(url);
  if (!q) return false;
  const mm = typeof matcher.only === 'function' ? matcher.only(catsOf(cfg)) : matcher;
  const m = mm.matchQuery(q);
  return m.hit ? (m.kind === 'values' ? 'values' : 'topic') : false;
}

let lastKey = null;
/** Write { on, cats, allow, helplines, data } for the content scripts when it changed. The helplines go out
 *  always: the page check never flags a helpline for any reason. P2-294: 'on' is true whenever the data
 *  exists, because the sexual category has no switch; 'cats' says which other categories apply. */
export function topicsValue(cfg, data) {
  const on = !!cfg && !!data;
  return { on, cats: catsOf(cfg), allow: (cfg && cfg.allow) || [], helplines: (data && Array.isArray(data.helplines) ? data.helplines : []), data: on ? data : null };
}
export async function topicsStore(api, cfg, data) {
  const v = topicsValue(cfg, data);
  const key = JSON.stringify([v.on, v.cats, v.allow, v.helplines, data && data.version, data && data.terms && data.terms.length]);
  if (key === lastKey) return false;
  await api.storage.local.set({ [TOPICS_KEY]: v });
  lastKey = key;
  return true;
}
