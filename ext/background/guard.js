// Dynamic network rules: bedtime, time over, video over, parent allow and block lists, and pages
// the page check flagged today. buildRules() and reasonFor() are pure (unit-tested); applyRules()
// and sweepTabs() talk to the browser.
//
// Priorities (static rulesets use priority 1):
//   helplines 450 (allow: never blocked, P2-161) > paused 400 > bedtime 300 > homework 250 > time 200 > parent block 160 > video 150 > yt header 120 >
//   safe search and search suggestions (rules/suggest.json) 110 > parent allow 100 > page check (today: pages, labelled hosts) and topic sites 90 > category lists 1
//   Learning pages under a path (bbc.co.uk/bitesize) get an allow rule at 260 while time is up or in homework time.
//   Paused: every site (P2-160). Homework time: only learning sites and the parent's allowed sites.
//   Sites the parent opened for a while (P2-418, s.live from the agent, never cached) join the allow rule and leave the
//   parent's block rule; homework time and the daily limit still look at the saved lists only. A page allowed once is
//   a session rule for one tab (page-once.js, priority 165).

import { inDomains, isLocalHost, isLearningUrl, isMixedHost, urlKey } from './domains.js';

export const VIDEO_DOMAINS = [
  'youtube.com', 'youtu.be', 'youtube-nocookie.com', 'vimeo.com', 'dailymotion.com', 'twitch.tv',
  'tiktok.com', 'rumble.com', 'bilibili.com', 'kick.com', 'rutube.ru', 'vkvideo.ru', 'myvideo.ge',
];
// Dedicated assistant domains only. Ordinary web search and unrelated services stay available.
export const AI_DOMAINS = [
  'chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'aistudio.google.com',
  'copilot.microsoft.com', 'grok.com', 'perplexity.ai', 'poe.com', 'chat.deepseek.com',
  'character.ai', 'replika.com', 'meta.ai', 'chat.mistral.ai', 'chat.qwen.ai', 'you.com',
  'chat.z.ai', 'kimi.com', 'cici.com', 'brainly.com', 'photomath.com', 'mathway.com',
];
const LOCAL = ['127.0.0.1', 'localhost'];
const ALL_TYPES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];
const NOT_MAIN = ALL_TYPES.filter((t) => t !== 'main_frame');
const SHORTS = /^https?:\/\/(?:[a-z0-9-]+\.)*youtube(?:-nocookie)?\.com\.?(?::[0-9]+)?\/+(?:s|%73)(?:h|%68)(?:o|%6f)(?:r|%72)(?:t|%74)(?:s|%73)(?:[/?#]|%2f|$)/i;
export const RULE_ID = { bedtime: 1, time: 2, videoMain: 3, videoFrame: 4, paused: 5, homework: 6, helpline: 7, shorts: 8, shortsFrame: 9, aiMain: 13, aiFrame: 14, ytDirect: 15, ytFrame: 16, allow: 10, blockMain: 11, blockSub: 12, heldMain: 17, heldSub: 18, content: 20, topic: 21, values: 22, learnPath: 30, contentUrl: 1000 };
const MAX_URL_RULES = 500;
// urlFilter treats * ^ | as special; such rare URLs are left to the page check, which runs again on load.
const plainUrl = (k) => !!k && !/[*^|]/.test(k);

const page = (reason, kind) => ({ type: 'redirect', redirect: { extensionPath: `/pages/blocked.html?reason=${reason}${kind ? `&kind=${kind}` : ''}` } });

/**
 * @param s { paused, bedtime, homework, timeOver, videoOver, allow[], block[], content[] (hosts), contentUrls[] (urlKey), learning[] (hosts), learningPaths[] ({host, path}),
 *            helplines[] (always open), topicDomains[] (topic filter on: sites mainly about the topic),
 *            valuesDomains[] (those of topicDomains for the values terms, P2-175: the block page says "not for your age"),
 *            shorts ('block' for all child age bands), curated (restrict other player routes for the youngest band) }
 */
export function buildRules(s, persistent = false) {
  const rules = [];
  const learning = s.learning || [];
  const block = (s.block || []).filter((d) => !LOCAL.includes(d));
  const lists = effectiveLists(s);
  const helplines = (s.helplines || []).filter((d) => !LOCAL.includes(d));
  if (helplines.length) {
    rules.push({ id: RULE_ID.helpline, priority: 450, action: { type: 'allow' }, condition: { resourceTypes: ALL_TYPES, requestDomains: helplines } });
  }
  if (s.paused) {
    rules.push({ id: RULE_ID.paused, priority: 400, action: page('paused'), condition: { resourceTypes: ['main_frame'], excludedRequestDomains: LOCAL } });
  }
  if (s.bedtime) {
    rules.push({ id: RULE_ID.bedtime, priority: 300, action: page('bedtime'), condition: { resourceTypes: ['main_frame'], excludedRequestDomains: LOCAL } });
  }
  if (s.blockAI) {
    rules.push({ id: RULE_ID.aiMain, priority: 280, action: page('ai'),
      condition: { resourceTypes: ['main_frame'], requestDomains: AI_DOMAINS } });
    rules.push({ id: RULE_ID.aiFrame, priority: 280, action: { type: 'block' },
      condition: { resourceTypes: NOT_MAIN, requestDomains: AI_DOMAINS } });
  }
  if (s.homework) {
    const open = [...learning, ...(s.allow || []).filter((d) => !block.includes(d))];
    rules.push({ id: RULE_ID.homework, priority: 250, action: page('homework'), condition: { resourceTypes: ['main_frame'], excludedRequestDomains: [...LOCAL, ...open] } });
  }
  if (s.curated) {
    // Embedded players and alternative live/clip endpoints lack the watch-page check.
    rules.push({ id: RULE_ID.ytFrame, priority: 275, action: { type: 'block' },
      condition: { resourceTypes: ['sub_frame'], requestDomains: ['youtube.com', 'youtube-nocookie.com', 'youtu.be'] } });
    rules.push({ id: RULE_ID.ytDirect, priority: 275, action: page('curated'),
      condition: { resourceTypes: ['main_frame'], regexFilter: '^https?://([a-z0-9-]+\\.)?youtube(-nocookie)?\\.com/(embed|live|clip|v)/' } });
  }
  if (s.shorts === 'block') {
    rules.push({ id: RULE_ID.shorts, priority: 270, action: page('shorts'), condition: { regexFilter: SHORTS.source, resourceTypes: ['main_frame'] } });
    rules.push({ id: RULE_ID.shortsFrame, priority: 270, action: { type: 'block' }, condition: { regexFilter: SHORTS.source, resourceTypes: ['sub_frame'] } });
  }
  if (s.timeOver) {
    rules.push({ id: RULE_ID.time, priority: 200, action: page('time'), condition: { resourceTypes: ['main_frame'], excludedRequestDomains: [...LOCAL, ...learning] } });
  }
  if (s.timeOver || s.homework) {
    (s.learningPaths || []).slice(0, 50).forEach((p, i) => {
      const excluded = block.length ? { excludedRequestDomains: block } : {};
      rules.push({ id: RULE_ID.learnPath + i, priority: 260, action: { type: 'allow' }, condition: { urlFilter: `||${p.host}${p.path}`, resourceTypes: ['main_frame'], ...excluded } });
    });
  }
  if (lists.rest.length) {
    const lifted = lists.lifted.length ? { excludedRequestDomains: lists.lifted } : {};
    rules.push({ id: RULE_ID.blockMain, priority: 160, action: page('parent'), condition: { resourceTypes: ['main_frame'], requestDomains: lists.rest, ...lifted } });
    rules.push({ id: RULE_ID.blockSub, priority: 160, action: { type: 'block' }, condition: { resourceTypes: NOT_MAIN, requestDomains: lists.rest, ...lifted } });
  }
  if (lists.held.length) {
    rules.push({ id: RULE_ID.heldMain, priority: 160, action: page('parent'), condition: { resourceTypes: ['main_frame'], requestDomains: lists.held } });
    rules.push({ id: RULE_ID.heldSub, priority: 160, action: { type: 'block' }, condition: { resourceTypes: NOT_MAIN, requestDomains: lists.held } });
  }
  if (s.videoOver) {
    const vids = VIDEO_DOMAINS.filter((d) => !inDomains(d, learning));
    rules.push({ id: RULE_ID.videoMain, priority: 150, action: page('video'), condition: { resourceTypes: ['main_frame'], requestDomains: vids } });
    rules.push({ id: RULE_ID.videoFrame, priority: 150, action: { type: 'block' }, condition: { resourceTypes: ['sub_frame', 'media'], requestDomains: vids } });
  }
  // Dynamic rules survive a full browser restart, before the worker can contact the agent.
  // Keep the saved filters underneath the session-only allow at 100. Only a lifted parent
  // block needs a lower priority, so search, video and stricter rules retain precedence.
  const live = persistent ? (s.live || []) : [];
  const fallback = live.filter((d) => inDomains(d, block));
  if (fallback.length) {
    rules.push({ id: 19, priority: 99, action: page('parent'), condition: { resourceTypes: ['main_frame'], requestDomains: fallback } });
    rules.push({ id: 23, priority: 99, action: { type: 'block' }, condition: { resourceTypes: NOT_MAIN, requestDomains: fallback } });
  }
  const allow = live.length ? effectiveLists({ ...s, live: [] }).allow : lists.allow;
  if (allow.length) {
    const held = fallback.length ? { excludedRequestDomains: fallback } : {};
    rules.push({ id: RULE_ID.allow, priority: 100, action: { type: 'allow' }, condition: { resourceTypes: ALL_TYPES, requestDomains: allow, ...held } });
  }
  const content = (s.content || []).filter((d) => !inDomains(d, allow));
  if (content.length) {
    rules.push({ id: RULE_ID.content, priority: 90, action: page('content'), condition: { resourceTypes: ['main_frame'], requestDomains: content } });
  }
  const vals = s.valuesDomains || [];
  const topicAll = (s.topicDomains || []).filter((d) => !inDomains(d, allow) && !inDomains(d, helplines));
  const topic = topicAll.filter((d) => !vals.includes(d));
  const values = topicAll.filter((d) => vals.includes(d));
  if (topic.length) {
    rules.push({ id: RULE_ID.topic, priority: 90, action: page('topic'), condition: { resourceTypes: ['main_frame'], requestDomains: topic } });
  }
  if (values.length) {
    rules.push({ id: RULE_ID.values, priority: 90, action: page('topic', 'values'), condition: { resourceTypes: ['main_frame'], requestDomains: values } });
  }
  const urls = (s.contentUrls || []).filter((k) => plainUrl(k) && !inDomains(hostOfKey(k), allow)).slice(-MAX_URL_RULES);
  urls.forEach((k, i) => {
    rules.push({ id: RULE_ID.contentUrl + i, priority: 90, action: page('content'), condition: { urlFilter: `|${k}^`, resourceTypes: ['main_frame'] } });
  });
  return rules;
}

const hostOfKey = (k) => { try { return new URL(k).hostname.replace(/^www\./, ''); } catch { return null; } };

/**
 * The parent's lists with the sites opened for a while (P2-418, s.live). A live site lifts the parent's own block
 * entry for it, and a broader entry for that site only; an entry strictly inside a live site still holds. Without
 * live sites the result is the saved lists, so the rules stay exactly as before.
 * @returns { rest: block entries for the main block rule, lifted: live sites excluded from it,
 *            held: block entries inside a live site (their own rule), allow: saved allow list plus live sites }
 */
export function effectiveLists(s) {
  const block = (s.block || []).filter((d) => !LOCAL.includes(d));
  const live = [...new Set((s.live || []).filter((d) => typeof d === 'string' && d.includes('.') && !LOCAL.includes(d)))];
  const held = block.filter((b) => !live.includes(b) && live.some((l) => b.endsWith('.' + l)));
  const rest = block.filter((b) => !live.includes(b) && !held.includes(b));
  const lifted = live.filter((l) => rest.some((b) => l.endsWith('.' + b)));
  const allow = [...new Set([...(s.allow || []).filter((d) => !block.includes(d)), ...live])];
  return { rest, lifted, held, allow };
}

/** The block reason for an open tab under state s, or null (mirrors buildRules for main frames). */
export function reasonFor(host, s, url) {
  if (!host || isLocalHost(host)) return null;
  if (inDomains(host, s.helplines || [])) return null;
  if (s.paused) return 'paused';
  if (s.bedtime) return 'bedtime';
  if (s.blockAI && inDomains(host, AI_DOMAINS)) return 'ai';
  if (s.shorts === 'block' && url && SHORTS.test(url)) return 'shorts';
  if (s.curated && url && /^https?:\/\/([a-z0-9-]+\.)?youtube(-nocookie)?\.com\/(embed|live|clip|v)\//i.test(url)) return 'curated';
  const learn = { hosts: s.learning || [], paths: s.learningPaths || [] };
  const learningPage = inDomains(host, learn.hosts) || !!(url && isLearningUrl(url, learn));
  if (s.homework && !learningPage && !(inDomains(host, s.allow) && !inDomains(host, s.block))) return 'homework';
  if (s.timeOver && !learningPage) return 'time';
  const lists = effectiveLists(s);
  if (inDomains(host, lists.held) || (inDomains(host, lists.rest) && !inDomains(host, lists.lifted))) return 'parent';
  if (s.videoOver && inDomains(host, VIDEO_DOMAINS) && !inDomains(host, s.learning)) return 'video';
  if (inDomains(host, lists.allow)) return null;
  if (inDomains(host, s.content)) return 'content';
  if (url && ((s.contentUrls || []).includes(urlKey(url)) || s.visitFlags?.includes(urlKey(url)))) return 'content';
  if (inDomains(host, s.topicDomains || [])) return 'topic';
  return null;
}

/**
 * What the page check remembers for the day. A label (RTA, adult rating meta) blocks the whole host,
 * except learning hosts and big mixed hosts (wikipedia, google, youtube...); word evidence alone blocks
 * only that page (origin + path).
 */
export function contentScope(host, why, learning) {
  const L = learning || { hosts: [], paths: [] };
  const learnHost = inDomains(host, L.hosts || []) || (L.paths || []).some((p) => host === p.host || host.endsWith('.' + p.host));
  return (why === 'label' || why === 'rating') && !learnHost && !isMixedHost(host) ? 'host' : 'url';
}

export function blockedUrl(api, reason, host, kind) {
  const q = new URLSearchParams({ reason });
  if (kind === 'values' || kind === 'family') q.set('kind', kind);
  if (host) q.set('site', host);
  return api.runtime.getURL(`pages/blocked.html?${q}`);
}

let lastKey = null;
const LIVE_SITE_RULE = 4000;

/** Replace our dynamic rules when they changed. Returns true when updated. */
export async function applyRules(api, s) {
  const rules = buildRules(s, true);
  const live = s.live || [];
  const key = JSON.stringify([rules, live]);
  if (key === lastKey) return false;
  const dnr = api.declarativeNetRequest;
  lastKey = null;
  if (dnr.updateSessionRules) await dnr.updateSessionRules({ removeRuleIds: [LIVE_SITE_RULE] });
  const old = await dnr.getDynamicRules();
  await dnr.updateDynamicRules({ removeRuleIds: old.map((r) => r.id), addRules: rules });
  if (live.length) {
    await dnr.updateSessionRules({ addRules: [{ id: LIVE_SITE_RULE, priority: 100, action: { type: 'allow' },
      condition: { resourceTypes: ALL_TYPES, requestDomains: live } }] });
  }
  lastKey = key;
  return true;
}

/** Send open tabs that are now blocked to the block page. */
// Block reasons that end by themselves when the parent changes a setting or the time comes (P2-271).
export const LIFTING = ['time', 'video', 'bedtime', 'paused', 'homework'];
const HOLDS = { time: 'timeOver', video: 'videoOver', bedtime: 'bedtime', paused: 'paused', homework: 'homework' };
/** True when a block page shown for `reason` may let the child go on: that reason no longer holds. */
export function lifted(reason, s) {
  return LIFTING.includes(reason) && !!s && !s[HOLDS[reason]];
}

// `as` (P2-416): after Parent mode, a page the child may not see becomes a neutral page that names no site
// and counts as nobody's attempt: it was the adult's. `keep(tab, reason)` (P2-418): true for the one tab
// showing a page its parent allowed once.
export async function sweepTabs(api, s, hostOf, onRedirect, as, keep) {
  let tabs = [];
  try { tabs = await api.tabs.query({}); } catch { return; }
  for (const t of tabs) {
    const host = t.url ? hostOf(t.url) : null;
    const reason = reasonFor(host, s, t.url);
    if (!reason || (!as && keep && keep(t, reason))) continue;
    try {
      await api.tabs.update(t.id, { url: as ? blockedUrl(api, as) : blockedUrl(api, reason, host) });
      if (onRedirect && !as) onRedirect(t.id, t.url, reason);
    } catch { /* tab closed */ }
  }
}
