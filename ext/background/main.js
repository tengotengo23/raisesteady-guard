// Background entry (service worker in Chromium, event page in Firefox).
// Owns: config, time accounting, bedtime, dynamic rules, agent sync, messages kg:core:*.
// The feature modules are started from here with ctx = { getConfig, onConfig(cb), api, ready }.

import '../content/topics.js'; // defines globalThis.KGTopics (topic filter, P2-161)
import { temporaryAccess, currentMode, accessRules, adultBadge } from './access.js';
import { finishAt, withFinish } from './finish.js';
import { initVideos } from './videos.js';
import { observePlayer, playedID } from './playback.js';
import { validVideoID, videoUntil, watchID } from './video-pass.js';
import { initAdblock } from './adblock.js';
import { BUILD } from './build-info.js';
import { voiceAllowed, voiceLabels } from './video-voice.js';
import { APP_NAME } from '../ui/brand.js';
import { loadI18n, uiLang } from '../ui/i18n.js';
import { resolveConfig, publicConfig, readManaged, readLocalSettings, loadJSON, SETTINGS_KEY, bandById, topicSwitches } from './config.js';
import { emptyUsage, observe, effectiveUsed, limitStatus, dueNotices, takeReport, settleReport, reconcileDay, searchSummary } from './usage.js';
import { LOCAL_CLOCK, fixedClock, parseOffsetMin, isBedtimeAt, minutesUntilBedtimeAt, normBedtime, limitsOn, isBedtimeSched, isHomeworkAt, isPausedAt, bedtimeNow } from './schedule.js';
import { reportableSearch, searchDecision, sensitiveRoute, privateAttempt, HELP_MARK, brokenLoad } from './searches.js';
import { RULE_ID, applyRules, sweepTabs, blockedUrl, contentScope, reasonFor, LIFTING, lifted } from './guard.js';
import { pageTarget, sameDoc, isRoot, visitRules, freeIds, liveFrom, liveSitesAt, nextExpiry, visitEnd, withoutBlockFor, heldUnder, inCategoryText,
  newKeyHex, importPageKey, pageRef, VISIT_RULE_BASE, LIVE_MAX_MS, MOVED_MS, VISIT_FRESH_MS, VISIT_WATCH_MS } from './page-once.js';
import { topicSearch, topicsStore, helplineHost, catsOf } from './topics.js';
import { applyRulesets } from './safesearch.js';
import { createAgent } from './agent.js';
import { hashPin, checkPinHash, guardedCheck, PIN_RE } from './pin.js';
import { hostOf, inDomains, cleanDomain, cleanDomains, parseLearning, isLearningUrl, contentKey } from './domains.js';

const api = globalThis.browser ?? globalThis.chrome;
const EXT_ORIGIN = api.runtime.getURL('');
const RULESET_IDS = ((api.runtime.getManifest().declarative_net_request || {}).rule_resources || []).map((r) => r.id);
const TICK = 'kg-tick';
const VIDEO_FRESH_MS = 40000;
// A managed browser can receive a change from a different account or
// browser. Recheck on the next half-minute alarm even after a recent
// navigation. Coalesce frequent tab events and keep the offline fallback.
const SYNC_MS = 12000;
const AGENT_FRESH_MS = 3 * 60 * 1000; // agent answers older than this are not trusted for bedtime
const K = { usage: 'kg.usage', content: 'kg.contentDay', grants: 'kg.grants', agentState: 'kg.agentState', report: 'kg.report', pinLock: 'kg.pinLock', devManaged: 'kg.devManaged' };

// ---- state ----
let bands = [], learn = { hosts: [], paths: [] }, topicData = null, topics = globalThis.KGTopics.create(null), feedMatcher = topics, cfg = null, agentState = null, usage = null, t = (k) => k;
let contentDay = { day: '', domains: [], urls: [] }, grants = { day: '', extraMin: 0 }, report = { day: '', blocked: 0, byReason: {} };
let focused = true, idleState = 'active', lastSync = 0;
const videoTabs = new Map(); // 'tabId:frameId' -> { playing, at, host }
const attempted = new Map(); // tabId -> last http(s) URL the tab tried to open (attemptOf: a search for help loses its words)
const shownRecently = new Map();
const summaries = searchSummary();
let summaryScope = null;
function configureSummary(st) {
  const allowed = st && !cfg?.standalone && activeMode() !== 'parent' && st.day === usage.day;
  summaryScope = summaries.configure(allowed ? st : null) ? st.searchSummaryKey : null;
}
const lastRequest = new Map(); // requestKey -> ms: the same request at most every 10 s, until the parent answers it
const requestKey = (kind, id, path) => `${kind}|${id}${path ? '|' + path : ''}`; // id: the video, the site or ''
let devManaged = null; // dev builds only: a managed policy set by the e2e test hook
// P2-418: sites allowed for a while and pages allowed once, from the agent's last answer. They live in memory and
// in session storage (gone when the browser closes), never in storage.local: lost contact or a restart ends them.
let liveGrant = { sites: [], pages: [], at: 0 };
const visits = new Map(); // tabId -> { ref, url, host, until, ids, started, committed, at }: a page open once, in this tab only
const pageRequests = new Map(); // keyed address -> { tabId, ref } for the original asking tab
let visitFlags = { day: '', urls: [] }; // flagged visit paths stay in the browser session
const moved = new Map(); // tabId -> { url, until }: that page sent the tab elsewhere before it opened
const ended = new Set(); // recheck history for the lifetime of a tab that held a visit
const pendingRemoval = new Set();
const dropTabVideos = (tabId) => { for (const k of [...videoTabs.keys()]) if (k.startsWith(`${tabId}:`)) videoTabs.delete(k); };
const cfgListeners = [];

// Managed mode keeps the agent's fixed UTC offset (from its last answer), so a time-zone change on
// Windows neither starts a new day nor moves bedtime. Standalone mode follows the local clock.
function clock() {
  const off = cfg && !cfg.standalone && agentState && Number.isFinite(agentState.offsetMin) ? agentState.offsetMin : null;
  return off == null ? LOCAL_CLOCK : fixedClock(off);
}
const today = () => clock().day(Date.now());
const agentFresh = () => !!(cfg && !cfg.standalone && agentState && Date.now() >= agentState.fetchedAt && Date.now() - agentState.fetchedAt < AGENT_FRESH_MS);
const agent = createAgent({ api, getConfig: () => cfg });

let chain = Promise.resolve();
function serial(fn) {
  const run = chain.catch(() => {}).then(fn);
  chain = run.catch(() => {});
  return run;
}

// ---- feature hooks (registered in the first turn so their listeners can wake the worker) ----
const ctx = {
  api,
  getConfig: () => (cfg ? { ...publicConfig(cfg), bibleAllowed: cfg.bibleAllowed,
    youtubeBlocked: inDomains('youtube.com', cfg.block) } : null),
  // The topic matcher with the parent's category switches (P2-294: sexual always on).
  topics: () => (cfg ? topics.only(catsOf(cfg)) : null),
  // The matcher always (P2-175): what we recommend never carries these titles, whatever the switch says.
  feedTopics: () => feedMatcher,
  canSuggest: () => {
    if (!topicData?.terms?.length || !topicData?.feedTerms?.length) return false;
    const s = guardState();
    return !s.finish?.until && !s.bedtime && !s.paused && !s.homework && !s.videoOver && !s.timeOver;
  },
  onConfig: (cb) => { if (typeof cb === 'function') cfgListeners.push(cb); },
  ready: null,
};
for (const [name, init] of [['videos', initVideos], ['adblock', initAdblock]]) {
  try { if (typeof init === 'function') init(ctx); } catch (e) { console.warn(`[kg] ${name} init failed`, e); }
}

// ---- config ----
async function reloadConfig() {
  const managed = (BUILD.dev && devManaged) || await readManaged(api);
  const local = await readLocalSettings(api);
  const extra = grants.day === today() ? grants.extraMin : 0;
  const next = resolveConfig({ bands, managed, local, agent: agentState, uiLang: uiLang(), localExtraMin: extra });
  const pubChanged = !cfg || JSON.stringify(cfg.block) !== JSON.stringify(next.block) || cfg.bibleAllowed !== next.bibleAllowed || cfg.blockAI !== next.blockAI || JSON.stringify(publicConfig(next)) !== JSON.stringify(publicConfig(cfg));
  const langChanged = !cfg || cfg.lang !== next.lang;
  cfg = next;
  if (langChanged) t = await loadI18n('core', cfg.lang);
  try { await applyRulesets(api, cfg, RULESET_IDS); } catch (e) { console.warn('[kg] rulesets', e); }
  try { await topicsStore(api, cfg, topicData); } catch { /* storage full or gone: page checks keep the last value */ }
  if (pubChanged) broadcast();
}

function broadcast() {
  const msg = { type: 'kg:core:config-changed', config: publicConfig(cfg) };
  for (const cb of cfgListeners) { try { cb(msg.config); } catch { /* one listener failed: keep the others */ } }
  api.tabs.query({}).then((tabs) => {
    for (const tab of tabs) api.tabs.sendMessage(tab.id, msg).catch(() => {});
  }).catch(() => {});
  api.runtime.sendMessage(msg).catch(() => {});
}

// ---- time ----
async function currentObs() {
  if(activeMode()==='parent')return {focused:false,active:false,domain:null,own:true,video:false};
  let domain = null, own = false, tabUrl = null;
  if (focused) {
    try {
      const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab && tab.url) { own = tab.url.startsWith(EXT_ORIGIN); domain = own ? null : hostOf(tab.url); tabUrl = own ? null : tab.url; }
    } catch { /* no window */ }
  }
  const now = Date.now();
  let video = null;
  for (const [id, v] of videoTabs) {
    if (!v.playing || now - v.at > VIDEO_FRESH_MS) { if (now - v.at > VIDEO_FRESH_MS) videoTabs.delete(id); continue; }
    const isLearn = v.learning;
    if (!video || (video.learn && !isLearn)) video = { host: v.host, learn: isLearn };
  }
  // P2-418: the observation is kept on disk, so a helpline is '-' there: its time counts, its name is never written.
  const help = !!domain && helplineHost(domain, topics), videoHelp = !!video && helplineHost(video.host, topics);
  return {
    focused, active: idleState === 'active', domain: help ? '-' : domain, own, learning: !!tabUrl && isLearningUrl(tabUrl, learn),
    video: !!video, videoDomain: videoHelp ? '-' : video ? video.host : null, videoLearning: video ? video.learn : false,
    help, videoHelp,
  };
}

// The agent's schedule (weekend, homework time), used while it has not answered lately (P2-160).
const agentSched = () => (cfg && !cfg.standalone && agentState && agentState.schedule && agentState.schedule.school ? agentState.schedule : null);

function guardState(nowMs = Date.now()) {
  const used = effectiveUsed(usage, agentState);
  const day = today();
  const fresh = agentFresh();
  const sched = agentSched();
  const limits = !fresh && sched ? limitsOn(nowMs, sched, clock()) : cfg.limits;
  const lim = limitStatus(used, { ...limits, extraMin: cfg.extraMin });
  const managed = !cfg.standalone && !!agentState;
  const state = {
    used, ...lim, limits,
    // Do not let a cached "awake" answer delay a scheduled bedtime.
    bedtime: !!(fresh && agentState.bedtimeActive) || (sched ? isBedtimeSched(nowMs, sched, clock()) : isBedtimeAt(nowMs, cfg.bedtime, clock())),
    paused: managed && (fresh && typeof agentState.paused === 'boolean' ? agentState.paused : isPausedAt(nowMs, agentState.pausedUntil)),
    homework: managed && (!!(fresh && agentState.homework) || !!sched && isHomeworkAt(nowMs, sched, clock())),
    // Short-form video is disabled for every age. Only the curated band
    // needs the extra restrictions on embedded players and live routes.
    shorts: 'block',
    curated: cfg.band?.youtubeMode === 'curated',
    blockAI: cfg.blockAI,
    allow: cfg.allow, block: cfg.block, learning: learn.hosts, learningPaths: learn.paths,
    // P2-418: sites the parent opened for a while; they end with their time or with the agent's contact.
    live: managed && fresh ? liveSitesAt(liveGrant, nowMs) : [],
    content: contentDay.day === day ? contentDay.domains : [],
    helplines: topics.helplines(),
    topicDomains: topics.only(catsOf(cfg)).domains(),
    valuesDomains: topics.only(catsOf(cfg)).valuesDomains(),
    contentUrls: contentDay.day === day ? contentDay.urls || [] : [],
    visitFlags: visitFlags.day === day ? visitFlags.urls : [],
  };
  const c = clock(), weekday = c.weekday(nowMs);
  const local = cfg.standalone;
  const record = local ? (grants.day === day ? grants.finish || {} : {}) : fresh && agentState.finish;
  const finish = cfg.hasPin && finishAt(state,{
    day:local ? day : agentState?.day, record, self:local ? cfg.finishSelf : !!record?.self,
    bed:sched ? bedtimeNow(nowMs,sched,c) : cfg.bedtime, now:nowMs, clock:c,
    homeworkStart:weekday >= 1 && weekday <= 5 ? sched?.homework?.start : null,
  });
  return accessRules(withFinish(state, finish || null, nowMs),activeMode(),lease?.supervised);
}

// A worker may sleep between ticks, so back the precise timeout with an alarm.
const FINISH_ALARM = 'kg-finish-end';
let finishTimer, finishDeadline = 0;
function scheduleFinish(until = 0) {
  if (finishDeadline === until) return;
  clearTimeout(finishTimer);
  finishDeadline = until;
  if (until) {
    finishTimer = setTimeout(endFinish,Math.max(0,until-Date.now()));
    api.alarms.create(FINISH_ALARM,{when:until});
  } else api.alarms.clear(FINISH_ALARM).catch(()=>{});
}
function endFinish() {
  finishDeadline = 0;
  ready.then(()=>serial(async()=>{
    await applyGuard(); // Restore time rules before any network wait.
    await tick();
  })).catch(()=>{});
}

let guardMode = null;
async function applyGuard(s = guardState()) {
  scheduleFinish(s.finish?.until);
  const mode = activeMode(), handoff = guardMode === 'parent' && mode !== 'parent';
  if (mode !== guardMode) api.storage.session?.set({ 'kg.mode': mode }).catch(() => {});
  guardMode = mode;
  let changed = false;
  const rev = !cfg.standalone && agentFresh() && agentState.pauseRevision;
  pauseAck = 0;
  try {
    changed = await applyRules(api, s);
    if (rev > 0 && activeMode() !== 'parent') {
      const rules = await api.declarativeNetRequest.getDynamicRules();
      const held = rules.some(rule => rule.id === RULE_ID.paused && rule.action.type === 'redirect');
      pauseAck = held === agentState.paused && !!s.paused === held ? rev : -rev;
    }
  } catch {
    if (rev > 0) pauseAck = -rev;
    console.warn('[kg] browser rules unavailable');
  }
  scheduleLive();
  if (changed) {
    await sweepTabs(api, s, hostOf, (tabId, url) => rememberAttempt(tabId, url), handoff ? 'handoff' : undefined, (tab, why) => keepVisit(tab, why, s));
    // Open block pages look again at once (P2-271): a limit the parent lifted lets the child go on.
    try { api.runtime.sendMessage({ type: 'kg:page:rules' }).catch(() => {}); } catch { /* no page open */ }
  }
  return s;
}

// A block page asks every few seconds and when the rules change (P2-271). We read the agent again
// (at most every 4 s, so the parent's change in the agent's panel applies at once), then say where
// the child may go now: the page they wanted, or the new tab page when we do not know it.
let lastRelease = 0;
async function releaseFor(msg, sender) {
  const reason = String(msg.reason || '');
  if (!LIFTING.includes(reason)) return { url: null };
  if (Date.now() - lastRelease >= 4000) {
    lastRelease = Date.now();
    if (!cfg.standalone) lastSync = 0;
    await serial(tick);
  } else {
    await serial(() => {}); // a sync another block page started: read the state after it, not before
  }
  const state = guardState();
  if (!lifted(reason, state)) return { url: null, finish:state.finish };
  if (sender.tab && forHelp(attempted.get(sender.tab.id))) return { url: null };
  const want = sender.tab ? openable(attempted.get(sender.tab.id)) : '';
  return { url: /^https?:/.test(want) ? want : api.runtime.getURL('pages/newtab.html') };
}

// The agent's parent panel in this browser after a successful save ("?ok=..."): read the agent at once.
function panelSaved(url) {
  if (!cfg || cfg.standalone || !cfg.agentPort) return false;
  const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/parent\?(?:[^#]*&)?ok=/.exec(String(url || ''));
  return !!m && Number(m[1]) === cfg.agentPort;
}

async function newDay() {
  contentDay = { day: today(), domains: [], urls: [] };
  grants = { day: today(), extraMin: 0 };
  await api.storage.local.set({ [K.content]: contentDay, [K.grants]: grants });
  await reloadConfig();
}

// One handle per running profile, kept on the device and cleared on exit.
// A revision is acknowledged only after reading back the dynamic rule.
let profile, pauseAck = 0;
async function profileHandle() {
  if (!profile && api.storage.session) {
    profile = (await api.storage.session.get('kg.profile'))['kg.profile'];
    if (!profile) {
      profile = crypto.randomUUID().replaceAll('-', '');
      await api.storage.session.set({ 'kg.profile': profile });
    }
  }
  return profile;
}
async function syncAgent() {
  if (cfg.standalone) return;
  lastSync = Date.now();
  const day = usage.day;
  // The consent read can itself deliver a new restriction. Compare with
  // the settings from before either request, including if the POST fails.
  const settings = () => agentState && JSON.stringify({ ...agentState, used: 0, now: 0, fetchedAt: 0, bedtimeActive: 0 });
  const before = settings();
  if (!agentFresh() || activeMode() === 'parent' || agentState.day !== day) configureSummary(null);
  const report = takeReport(usage);
  try {
    report.profile = await profileHandle();
    if (agentFresh() && Math.abs(pauseAck) === agentState.pauseRevision) report.pauseAck = pauseAck;
  } catch { /* a profile without session storage stays unconfirmed */ }
  const summary = summaries.report();
  if (summary) {
    // Recheck consent and subject before a batch leaves. The receiver must
    // also compare scope at commit time to cover a concurrent revocation.
    const consent = await agent.state();
    if (consent) await setAgentState(consent);
    else configureSummary(null);
    if (summary.scope === summaryScope && summaries.report() === summary) report.searchSummary = summary;
  }
  if (activeMode()!=='parent' && agentFresh() && agentState.showPlayback === true && focused && day === agentState.day) {
    for (const v of videoTabs.values()) {
      const id = playedID(v.sample, lastSync);
      if (id) { report.playingVideo = id; break; }
    }
  }
  const st = await agent.usage(report);
  if (!st) {
    configureSummary(null);
    updateLease(null);
    if (before !== settings()) await reloadConfig();
    return;
  }
  if (report.searchSummary) summaries.ack(st.searchSummaryAck);
  settleReport(usage, day);
  await setAgentState(st);
  if (before !== settings()) await reloadConfig();
}

/** Store a fresh agent answer: keep its UTC offset, and follow its day (never the local one). */
async function setAgentState(st) {
  // A temporary video permission must never be replayed from disk, nor a site or page allowed for a while (P2-418).
  const { videoPass: _pass, access, sites: _sites, pages: _pages, searchSummaryKey, searchSummaryAck, ...cacheable } = st;
  liveGrant = liveFrom(st, Date.now());
  api.storage.session?.set({ 'kg.live': liveGrant }).catch(() => {});
  updateLease(access);
  if (st.showPlayback !== true || agentState?.day !== st.day) {
    for (const v of videoTabs.values()) delete v.sample;
  }
  const off = parseOffsetMin(st.now);
  agentState = { ...cacheable, fetchedAt: Date.now(), offsetMin: off != null ? off : (agentState && agentState.offsetMin != null ? agentState.offsetMin : null) };
  usage = reconcileDay(usage, st.day);
  configureSummary(st);
  await api.storage.local.set({ [K.agentState]: agentState, [K.usage]: usage });
}

const NOTE_KEYS = { browse5: 'noteBrowse5', video5: 'noteVideo5', bed5: 'noteBed5', break: 'noteBreak' };
function notify(kind) {
  try {
    api.notifications.create(`kg-${kind}-${Date.now()}`, {
      type: 'basic', iconUrl: api.runtime.getURL('icons/icon-128.png'), title: APP_NAME, message: t(NOTE_KEYS[kind]),
    }).catch(() => {});
  } catch { /* notifications off by policy */ }
}

async function tick() {
  const nowMs = Date.now();
  const before = usage.day;
  usage = observe(usage, nowMs, await currentObs(), clock());
  if (!cfg.standalone && (nowMs < lastSync || nowMs - lastSync >= SYNC_MS)) await syncAgent();
  if (usage.day !== before) await newDay();
  const s = guardState(Date.now());
  const sched = agentSched();
  const bedNow = !agentFresh() && sched ? bedtimeNow(nowMs, sched, clock()) : cfg.bedtime;
  for (const kind of dueNotices(usage, s, { breakEveryMin: cfg.band.breakEveryMin, minutesToBed: minutesUntilBedtimeAt(nowMs, bedNow, clock()) })) notify(kind);
  await applyGuard(s);
  await checkVisits(s);
  await api.storage.local.set({ [K.usage]: usage });
  return s;
}

// ---- attempts, page check, block page events ----
// P2-418 (G07): of a search that asks for help only the search engine's start page is kept, with this mark. The block
// page then shows the emergency guidance, and the words are stored nowhere.
const attemptOf = (url) => {
  if (url === HELP_MARK) return HELP_MARK;
  if (helplineHost(hostOf(url), topics)) return new URL(url).origin + '/';
  return privateAttempt(url, topics.helplines());
};
const openable = (url) => String(url || '').split(HELP_MARK)[0];
const forHelp = (url) => String(url || '').endsWith(HELP_MARK);
let attemptSave = null;
function rememberAttempt(tabId, url) {
  if (activeMode() === 'parent') return;
  attempted.set(tabId, attemptOf(url));
  clearTimeout(attemptSave);
  attemptSave = setTimeout(() => {
    if (api.storage.session) api.storage.session.set({ 'kg.attempted': Object.fromEntries([...attempted].slice(-200)) }).catch(() => {});
  }, 500);
}

/**
 * What a block page stands for: { url, host, help, own }. The page keeps `own` in its history entry and brings it back
 * after Back or Forward, when the tab's last address is another one (P2-418). A helpline is named only to the page for
 * a helpline that did not load, whose "Try again" needs it.
 */
function attemptedBy(msg, sender) {
  const id = blockTab(sender), none = { url: null, host: null, help: false, own: '' };
  if (id == null) return none;
  if (typeof msg.own === 'string') {
    if (msg.own === HELP_MARK || /^https?:/.test(msg.own)) rememberAttempt(id, msg.own); else attempted.delete(id);
  }
  const own = attempted.get(id) || '', host = own ? hostOf(own) : null;
  if (!own || (helplineHost(host, topics) && new URL(sender.url).searchParams.get('reason') !== 'help')) return none;
  return { url: openable(own), host, help: forHelp(own), own };
}

// ---- pages allowed once, sites allowed for a while (P2-418) ----
// A page allowed once opens only in the tab of its block page, through session rules for its exact address
// (page-once.js). It closes when the tab leaves it, its time ends, the parent takes it back, the agent stops
// answering, an adult takes the browser or a stricter rule starts; Back and Forward do not bring it back.
const LIVE_ALARM = 'kg-live-end';
const PAGE_WAIT = { pause: 'paused', bed: 'bedtime', hw: 'homework', time: 'time' };
const blockedPage = () => api.runtime.getURL('pages/blocked.html');
let liveTimer, liveDeadline = 0, visitWatch = null, pageKey = null, lastLiveSync = 0;
const visitFresh = () => agentFresh() && Date.now() - (agentState.fetchedAt || 0) < VISIT_FRESH_MS;
const saveVisits = () => api.storage.session?.set({ 'kg.visits': { visits: [...visits], moved: [...moved], ended: [...ended],
  requests: [...pageRequests], visitFlags } }).catch(() => {});

// Wake when a site's time or a page's time ends (a worker may sleep, so an alarm backs the timeout).
function scheduleLive() {
  const next = nextExpiry(liveGrant, [...visits.values()], Date.now());
  if (next === liveDeadline) return;
  clearTimeout(liveTimer);
  liveDeadline = next;
  if (next) {
    liveTimer = setTimeout(endLive, Math.max(0, next - Date.now()) + 50);
    api.alarms.create(LIVE_ALARM, { when: next + 50 });
  } else api.alarms.clear(LIVE_ALARM).catch(() => {});
}
function endLive() {
  liveDeadline = 0;
  ready.then(() => serial(async () => { await applyGuard(); await checkVisits(); })).catch(() => {});
}

/** A tab showing its own page allowed once keeps it while only the parent's block stands against it. */
function keepVisit(tab, why, s) {
  const v = why === 'parent' ? visits.get(tab.id) : null;
  return !!v && sameDoc(tab.url, v.url) && v.until > Date.now() && !reasonFor(v.host, withoutBlockFor(s, v.host), tab.url);
}

/** Read the agent now (inside serial): its grants, settings and rules apply before the answer. */
async function syncLive() {
  const st = await agent.state();
  if (!st) return false;
  const changed = st.settingsVersion !== agentState?.settingsVersion;
  await setAgentState(st);
  if (changed) await reloadConfig();
  await applyGuard();
  return true;
}

async function checkVisits(s = guardState()) {
  if (pendingRemoval.size) await removeVisitRules([...pendingRemoval]);
  if (!visits.size) return;
  const now = Date.now(), parentMode = activeMode() === 'parent', fresh = visitFresh();
  for (const [tabId, v] of [...visits]) {
    let tab = null;
    try { tab = await api.tabs.get(tabId); } catch { /* closed */ }
    if (!tab) { await endVisit(tabId); continue; }
    if (v.committed && !sameDoc(tab.url, v.url)) { await leaveVisit(tabId); continue; }
    const why = visitEnd(v, { now, fresh, parentMode, live: liveGrant }) || (reasonFor(v.host, withoutBlockFor(s, v.host), v.url) ? 'rule' : null);
    if (why) await endVisit(tabId, { redirect: why !== 'parent-mode' });
  }
}

// While a page is open, ask the agent every few seconds, so the parent's "End now" closes it quickly.
function watchVisits() {
  if (visitWatch || !visits.size) return;
  visitWatch = setTimeout(() => {
    ready.then(() => serial(async () => {
      if (!visits.size) return;
      if (!(await syncLive())) {
        for (const id of [...visits.keys()]) await endVisit(id, { redirect: true });
        return;
      }
      await checkVisits();
    })).catch(() => {}).finally(() => { visitWatch = null; watchVisits(); });
  }, VISIT_WATCH_MS);
}

// Keep failed removals for the next tick. A later visit must never reuse those rule IDs.
async function removeVisitRules(ids) {
  for (const id of ids) pendingRemoval.add(id);
  try {
    await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
    for (const id of ids) pendingRemoval.delete(id);
  } catch { /* retry on the next check, without logging private rule data */ }
}

async function endVisit(tabId, { redirect = false } = {}) {
  const v = visits.get(tabId);
  if (!v) return;
  visits.delete(tabId);
  ended.add(tabId);
  saveVisits();
  await removeVisitRules(v.ids);
  if (pendingRemoval.size) await removeVisitRules([...pendingRemoval]);
  agent.pageEnd(v.ref).catch(() => {});
  if (!redirect) return;
  let tab = null;
  try { tab = await api.tabs.get(tabId); } catch { return; }
  if (!tab || !sameDoc(tab.url, v.url)) return;
  const why = reasonFor(v.host, guardState(), tab.url);
  if (!why) return;
  rememberAttempt(tabId, tab.url);
  api.tabs.update(tabId, { url: blockedUrl(api, why, v.host) }).catch(() => {});
}
/** The tab left its page. `caught`: the parent's block stopped the visit before the page opened (a redirect). */
function leaveVisit(tabId, caught = false) {
  const v = visits.get(tabId);
  if (!v) return Promise.resolve();
  if (caught && v.started && !v.committed) moved.set(tabId, { url: v.url, until: Date.now() + MOVED_MS });
  return endVisit(tabId);
}
const parentBlock = (url) => {
  if (!String(url || '').startsWith(blockedPage())) return false;
  try { return new URL(url).searchParams.get('reason') === 'parent'; } catch { return false; }
};
// Navigation events in a tab (top frame, never a prerender).
function visitStarts(tabId, url) {
  const v = visits.get(tabId);
  if (!v) return;
  if (sameDoc(url, v.url)) { v.started = true; v.committed = false; } else leaveVisit(tabId);
}
function visitCommits(tabId, url) {
  const v = visits.get(tabId);
  if (v && sameDoc(url, v.url)) { v.committed = true; saveVisits(); return; }
  if (v) leaveVisit(tabId, parentBlock(url));
  guardOpen(tabId, url);
}
function visitMoves(tabId, url) {
  const v = visits.get(tabId);
  if (v && v.committed && !sameDoc(url, v.url)) leaveVisit(tabId); // also a single-page site changing its address
  guardOpen(tabId, url);
}
// A page whose time ended may come back without a request (Back, Forward, a page changing its own address):
// check it again and show the block page.
function guardOpen(tabId, url) {
  if (!ended.has(tabId) || visits.has(tabId) || !/^https?:/.test(url || '') || !cfg) return;
  const host = hostOf(url);
  if (!host) return;
  const why = reasonFor(host, guardState(), url);
  if (!why) return;
  rememberAttempt(tabId, url);
  api.tabs.update(tabId, { url: blockedUrl(api, why, host) }).catch(() => {});
}

/** After a worker restart: keep visits whose tab and rules are still there; remove the rest. */
async function reconcileVisits() {
  let ids = [];
  try { ids = (await api.declarativeNetRequest.getSessionRules()).map((r) => r.id).filter((id) => id >= VISIT_RULE_BASE); } catch { /* none */ }
  const have = new Set(ids), keep = new Set();
  for (const [tabId, v] of [...visits]) {
    let tab = null;
    if (!cfg.standalone) try { tab = await api.tabs.get(tabId); } catch { /* closed */ }
    if (tab && Array.isArray(v.ids) && v.ids.every((id) => have.has(id))) { v.ids.forEach((id) => keep.add(id)); continue; }
    visits.delete(tabId);
    if (!cfg.standalone) agent.pageEnd(v.ref).catch(() => {});
  }
  const stray = ids.filter((id) => !keep.has(id));
  if (stray.length) await removeVisitRules(stray);
  saveVisits();
}

// The reference the agent sees: a keyed hash of the address, with a key for this browser session only.
function refOf(url) {
  if (!pageKey) {
    pageKey = (async () => {
      let raw = null;
      try { raw = (await api.storage.session.get('kg.pageKey'))['kg.pageKey']; } catch { /* none */ }
      if (!/^[0-9a-f]{64}$/.test(raw || '')) { raw = newKeyHex(); await api.storage.session?.set({ 'kg.pageKey': raw }).catch(() => {}); }
      return importPageKey(raw);
    })();
    pageKey.catch(() => { pageKey = null; });
  }
  return pageKey.then((key) => pageRef(key, url));
}

/** The block page's own tab (top frame of pages/blocked.html), or null. */
const blockTab = (sender) => (sender.tab && sender.frameId === 0 && String(sender.url || '').split('?')[0] === blockedPage() ? sender.tab.id : null);
/** The page this block page stands for, when the child may ask for it alone: { tabId, target, ref } or null. */
async function pageFor(sender, domain) {
  const tabId = blockTab(sender);
  const target = tabId == null || agentState?.pageOnce !== true ? null : pageTarget(attempted.get(tabId));
  if (!target || target.host !== domain) return null;
  const key = await refOf(target.url);
  const request = pageRequests.get(key);
  return { tabId, target, key, ref: request?.ref || key, owner: request?.tabId === tabId };
}

async function stillWaiting(p, sender) {
  const owner = pageRequests.get(p.key);
  if (owner?.tabId !== p.tabId || owner.ref !== p.ref || pageTarget(attempted.get(p.tabId))?.url !== p.target.url) return false;
  try {
    const tab = await api.tabs.get(p.tabId);
    return tab.url === sender.url && (!tab.pendingUrl || tab.pendingUrl === sender.url);
  } catch { return false; }
}

// A host in an adult, gambling, bypass or social list never opens through a page rule, which would lift that list too.
const categoryHits = new Map();
async function inCategory(host) {
  if (categoryHits.has(host)) return categoryHits.get(host);
  let on;
  try { on = await api.declarativeNetRequest.getEnabledRulesets(); } catch { return true; }
  const files = (api.runtime.getManifest().declarative_net_request || {}).rule_resources || [];
  let hit = false;
  for (const r of files) {
    if (hit || !['adult', 'gambling', 'bypass', 'social'].includes(r.id) || !on.includes(r.id)) continue;
    try { hit = inCategoryText(await (await fetch(api.runtime.getURL(r.path))).text(), host); } catch { return true; }
  }
  if (categoryHits.size > 50) categoryHits.clear();
  categoryHits.set(host, hit);
  return hit;
}

/** What the block page may offer: { page: { path } } for one page, or { page: null, why: 'whole' | 'moved' }. */
async function pageInfo(sender) {
  const tabId = blockTab(sender);
  if (tabId == null || cfg.standalone || agentState?.pageOnce !== true) return { page: null };
  if (visits.has(tabId)) await leaveVisit(tabId, true); // this block page stands where the allowed page should be
  const url = attempted.get(tabId);
  const host = url ? hostOf(url) : null;
  const s = guardState();
  if (!host || reasonFor(host, s, url) !== 'parent') return { page: null };
  const mv = moved.get(tabId);
  if (mv && mv.until > Date.now() && sameDoc(mv.url, url)) return { page: null, why: 'moved' };
  const target = pageTarget(url);
  if (!target && isRoot(url)) return { page: null }; // a home page: the request is for the whole site, nothing to explain
  if (!target || reasonFor(target.host, withoutBlockFor(s, target.host), target.url) || await inCategory(target.host)) return { page: null, why: 'whole' };
  return { page: { path: target.path } };
}

/**
 * The child opens the page the parent allowed once. The agent's current answer decides (never a saved one), the
 * current rules win, and the permission is used here: { ok, url } | { wait: reason } | { state } | { offline }.
 */
async function pageGo(msg, sender) {
  const p = await pageFor(sender, cleanDomain(msg.domain));
  if (!p || cfg.standalone) return { state: 'cant' };
  const { tabId, target, ref } = p;
  return serial(async () => {
    if (!(await syncLive())) return { offline: true };
    if (activeMode() === 'parent') return { ok: false };
    const r = await agent.requestState({ kind: 'site', domain: target.host, page: { ref, path: target.path } });
    if (!r || typeof r.state !== 'string') return { offline: true };
    const s = guardState();
    if (r.state === 'site') {
      const why = reasonFor(target.host, s, target.url);
      if (!why) return { ok: true, url: target.url };
      return LIFTING.includes(why) ? { wait: why } : { state: 'none' };
    }
    if (r.state !== 'approved') return { state: r.state };
    if (!p.owner || !(await stillWaiting(p, sender))) return { state: 'none' };
    const other = reasonFor(target.host, withoutBlockFor(s, target.host), target.url);
    if (other) return LIFTING.includes(other) ? { wait: other } : { state: 'cant' };
    if (!reasonFor(target.host, s, target.url)) return { ok: true, url: target.url }; // the site is open anyway
    if (await inCategory(target.host)) return { state: 'cant' };
    const have = visits.get(tabId);
    if (have && have.ref === ref && have.until > Date.now()) return { ok: true, url: target.url };
    if (have) await endVisit(tabId);
    const startedAt = Date.now();
    const o = await agent.pageOpen(ref);
    if (!o) return { offline: true };
    if (!o.ok) return PAGE_WAIT[o.reason] ? { wait: PAGE_WAIT[o.reason] } : { state: 'expired' };
    const ms = Math.min(Number.isSafeInteger(o.remainingMs) ? o.remainingMs : 0, LIVE_MAX_MS);
    const until = startedAt + ms;
    if (until <= Date.now() || o.domain !== target.host || !(await stillWaiting(p, sender))) {
      agent.pageEnd(ref).catch(() => {});
      return { state: 'expired' };
    }
    let used = [];
    try { used = (await api.declarativeNetRequest.getSessionRules()).map((x) => x.id); } catch { /* none yet */ }
    const ids = freeIds([...used, ...pendingRemoval]);
    try {
      const rules = visitRules(ids, tabId, target.url, target.host, heldUnder(s.block, target.host));
      // An HTTP request may upgrade to HTTPS. A visit that started secure must stay secure.
      const addRules = target.url.startsWith('https:') ? [rules[0], rules[2]] : rules;
      await api.declarativeNetRequest.updateSessionRules({ addRules });
      visits.set(tabId, { ref, url: target.url, host: target.host, until, ids: addRules.map(x => x.id), started: false, committed: false, at: Date.now() });
    } catch {
      console.warn('[kg] could not install page rules');
      agent.pageEnd(ref).catch(() => {});
      return { state: 'cant' };
    }
    if (until <= Date.now() || !(await stillWaiting(p, sender))) {
      await endVisit(tabId);
      return { state: 'expired' };
    }
    moved.delete(tabId);
    saveVisits();
    scheduleLive();
    watchVisits();
    return { ok: true, url: target.url };
  });
}

// The page check flagged this page: contentScope() (guard.js) says whether the host or only the page is remembered.
async function flagContent(sender, why) {
  const tab = sender.tab;
  const host = hostOf(tab && tab.url);
  if (!host || sender.frameId !== 0 || inDomains(host, cfg.allow) || helplineHost(host, topics)) return { ok: false };
  if (activeMode() === 'parent') {
    // Redirect without writing an adult URL into the child's daily cache.
    try { await api.tabs.update(tab.id, { url: blockedUrl(api, 'content', '') }); } catch { /* closed */ }
    return { ok: true };
  }
  if (contentDay.day !== today()) contentDay = { day: today(), domains: [], urls: [] };
  contentDay.urls = contentDay.urls || [];
  if (contentScope(host, why, learn) === 'host') {
    if (!contentDay.domains.includes(host)) contentDay.domains.push(host);
    if (contentDay.domains.length > 500) contentDay.domains.shift();
  } else if (visits.has(tab.id)) {
    // The saved parent block already covers this host. Keep the extra content check
    // out of storage.local and persistent URL filters.
    if (visitFlags.day !== today()) visitFlags = { day: today(), urls: [] };
    const key = contentKey(tab.url);
    if (key && !visitFlags.urls.includes(key)) visitFlags.urls.push(key);
    if (visitFlags.urls.length > 500) visitFlags.urls.shift();
    await endVisit(tab.id);
  } else {
    const k = contentKey(tab.url);
    if (k && !contentDay.urls.includes(k)) contentDay.urls.push(k);
    if (contentDay.urls.length > 500) contentDay.urls.shift();
  }
  await api.storage.local.set({ [K.content]: contentDay });
  rememberAttempt(tab.id, tab.url);
  await applyGuard();
  try { await api.tabs.update(tab.id, { url: blockedUrl(api, 'content', host) }); } catch { /* closed */ }
  return { ok: true };
}

// The page check found the topic (P2-161): nothing is remembered (the check runs again on every load);
// the tab goes to the topic page. Helplines and the parent's allowed sites never get here.
async function flagTopic(sender, kind) {
  const tab = sender.tab;
  const host = hostOf(tab && tab.url);
  if (!host || sender.frameId !== 0 || inDomains(host, cfg.allow) || helplineHost(host, topics)) return { ok: false };
  rememberAttempt(tab.id, tab.url);
  try { await api.tabs.update(tab.id, { url: blockedUrl(api, 'topic', host, kind) }); } catch { /* closed */ }
  return { ok: true };
}

// A betting promotion on an ordinary site (P2-418, G08). Like a topic, nothing is remembered: the check runs again
// on every load and the rest of the site stays open. Extra time never opens it.
async function flagGambling(sender) {
  const tab = sender.tab;
  const host = hostOf(tab && tab.url);
  if (!host || sender.frameId !== 0 || activeMode() === 'parent' || inDomains(host, cfg.allow) || helplineHost(host, topics) || isLearningUrl(tab.url, learn)) return { ok: false };
  rememberAttempt(tab.id, tab.url);
  await endVisit(tab.id);
  try { await api.tabs.update(tab.id, { url: blockedUrl(api, 'gambling', host) }); } catch { /* closed */ }
  return { ok: true };
}

/** A search on the topic (any of the 7 engines): the tab goes to the topic page before the results show. */
function checkTopicSearch(tabId, url) {
  if (!cfg || tabId < 0) return;
  const host = hostOf(url);
  if (activeMode() !== 'parent' && sensitiveRoute(url) && searchDecision(url, topics.helplines()).urgent) {
    rememberAttempt(tabId, url);
    api.tabs.update(tabId, { url: blockedUrl(api, 'topic', '') }).catch(() => {});
    return;
  }
  const kind = topicSearch(url, cfg, topics, host);
  if (!kind) return;
  rememberAttempt(tabId, url);
  api.tabs.update(tabId, { url: blockedUrl(api, 'topic', host, kind) }).catch(() => {});
}

async function blockedShown(msg, sender) {
  if (activeMode() === 'parent' || msg.reason === 'handoff' || msg.reason === 'help') return { ok: true };
  const reason = String(msg.reason || '').slice(0, 20);
  const url = sender.tab ? attempted.get(sender.tab.id) : null;
  const host = (url && hostOf(url)) || cleanDomain(msg.site) || '';
  // P2-418: a helpline is never counted or named, nor a search for help that a word list closed.
  if (helplineHost(host, topics) || forHelp(url)) return { ok: true };
  const key = `${sender.tab && sender.tab.id}|${reason}|${host}`;
  const now = Date.now();
  for (const [k, at] of shownRecently) if (now - at > 10000) shownRecently.delete(k);
  if (shownRecently.has(key)) return { ok: true };
  shownRecently.set(key, now);
  if (report.day !== today()) report = { day: today(), blocked: 0, byReason: {} };
  report.blocked++;
  report.byReason[reason] = (report.byReason[reason] || 0) + 1;
  await api.storage.local.set({ [K.report]: report });
  agent.event({ type: 'blocked', reason, domain: host }).catch(() => {});
  return { ok: true };
}

// ---- PIN, grants, settings ----
const lockStore = {
  get: async () => (await api.storage.local.get(K.pinLock))[K.pinLock],
  set: (v) => api.storage.local.set({ [K.pinLock]: v }),
};

async function verifyPin(pin) {
  pin = String(pin ?? '');
  if (!cfg.standalone) return agent.pin(pin);
  const local = await readLocalSettings(api);
  if (!local.pin) return { ok: false, noPin: true };
  return guardedCheck(lockStore, Date.now(), () => checkPinHash(pin, local.pin));
}

async function checkVideoPass(id, url) {
  if (cfg.standalone || cfg.band?.youtubeMode !== 'curated' || !validVideoID(id) || watchID(url) !== id) return { until: 0 };
  const token = cfg.agentToken;
  const started = Date.now();
  const st = await agent.state();
  if (token !== cfg.agentToken || cfg.standalone) return { until: 0 };
  return { until: videoUntil(id, url, st, guardState(), started), supervised: st?.access?.supervised === true };
}

// The displayed step and day are an optimistic check, never the authority.
// Run the whole transition in the worker queue, including the storage write.
async function takeFinish(msg) {
  if (!cfg.standalone) await syncAgent();
  const step = guardState().finish;
  if (!step?.next || step.next !== msg.minutes || step.day !== msg.day) return {ok:false};
  const pin = String(msg.pin || '');
  if (!pin && !step.self) return {ok:false};
  if (cfg.standalone) {
    if (pin) {
      const checked = await verifyPin(pin);
      if (!checked.ok) return checked;
    }
    const active = guardState().finish;
    if (!active?.next || active.next !== step.next || active.day !== step.day || (!pin && !active.self)) return {ok:false};
    const next = { ...(grants.day === step.day ? grants : {day:step.day,extraMin:0}),
      finish:{used:step.used+1,until:active.proposed,byChild:!pin} };
    await api.storage.local.set({[K.grants]:next});
    grants=next;
  } else {
    const token=cfg.agentToken;
    const r=await agent.grant({kind:'finish',pin,day:step.day,minutes:step.next});
    if (!r.ok || !r.state?.finish?.until || token!==cfg.agentToken || cfg.standalone) return {ok:false, offline:r.offline, locked:r.locked};
    await setAgentState(r.state);
    await reloadConfig();
  }
  const result=await tick();
  return {ok:!!result.finish?.until,time:result.finish?.time};
}

async function grant(msg) {
  const kind = msg.kind;
  const minutes = Number(msg.minutes);
  const domain = cleanDomain(msg.domain);
  if (kind === 'extra' && ![15, 30, 60].includes(minutes)) return { ok: false, error: 'minutes' };
  if (kind === 'allow' && !domain) return { ok: false, error: 'domain' };
  if (kind === 'resume' && cfg.standalone) return { ok: false, error: 'kind' };
  if (kind === 'video' && (cfg.standalone || !validVideoID(msg.videoId))) return { ok: false, error: 'video' };
  if (!['extra', 'allow', 'resume', 'video'].includes(kind)) return { ok: false, error: 'kind' };
  if (!cfg.standalone) {
    const body = { pin: String(msg.pin), kind };
    if (kind === 'extra') body.minutes = minutes;
    if (kind === 'allow') body.domain = domain;
    if (kind === 'video') body.videoId = msg.videoId;
    const r = await agent.grant(body);
    if (r.ok && r.state) await setAgentState(r.state);
    if (r.ok) { await reloadConfig(); await serial(tick); }
    return { ok: r.ok, offline: r.offline, locked: r.locked };
  }
  const v = await verifyPin(msg.pin);
  if (!v.ok) return v;
  if (kind === 'extra') {
    await serial(async () => {
      const base = grants.day === today() ? grants : {day:today(),extraMin:0};
      grants = { ...base, extraMin: Math.min(base.extraMin + minutes, 600) };
      await api.storage.local.set({ [K.grants]: grants });
    });
  } else {
    const local = await readLocalSettings(api);
    local.allow = cleanDomains([...(local.allow || []), domain]);
    local.block = cleanDomains(local.block).filter((d) => d !== domain);
    await api.storage.local.set({ [SETTINGS_KEY]: local });
  }
  await reloadConfig();
  await serial(tick);
  return { ok: true };
}

// A request from the child at the block page (P2-160): sent like usage, with the account token; no PIN.
async function childRequest(msg, sender) {
  if (cfg.standalone) return { ok: false, error: 'standalone' };
  const kind = ['site', 'time', 'video'].includes(msg.kind) ? msg.kind : null;
  const domain = kind === 'site' ? cleanDomain(msg.domain) : '';
  if (!kind || (kind === 'site' && (!domain || helplineHost(domain, topics)))) return { ok: false, error: 'kind' };
  if (kind === 'video' && !validVideoID(msg.videoId)) return { ok: false, error: 'video' };
  // P2-418: one page of the site. The agent gets an opaque reference and the path, never the address.
  const p = kind === 'site' && msg.page === true ? await pageFor(sender, domain) : null;
  if (kind === 'site' && msg.page === true && !p) return { ok: false, error: 'page' };
  const page = p ? { ref: p.ref, path: p.target.path } : null;
  const note = [...String(msg.note ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, 140).join('');
  const key = requestKey(kind, kind === 'video' ? msg.videoId : domain, page?.path), now = Date.now();
  const request = kind === 'site' ? { kind, domain, ...(page ? { page } : {}) } : kind === 'video' ? { kind, videoId: msg.videoId } : { kind };
  const recent = now - (lastRequest.get(key) || 0) < 10000;
  const current = recent || (p && pageRequests.has(p.key)) ? await agent.requestState(request) : null;
  if (recent && current?.state === 'pending') return { ok: true, dup: true };
  if (page && current?.state !== 'pending') page.ref = newKeyHex().slice(0, 32);
  const r = await agent.request({ ...request, kind: page ? 'page' : kind, note });
  if (r.ok) {
    lastRequest.set(key, now);
    if (p && pageRequests.get(p.key)?.ref !== page.ref) {
      pageRequests.set(p.key, { tabId: p.tabId, ref: page.ref });
      saveVisits();
    }
  }
  return r;
}

// P2-416: the block page asks what happened to its own request, so a reload shows the answer instead of a
// second request. Only the state and, for an approved video, the minutes left come back; never a note.
const REQUEST_STATES = ['none', 'pending', 'approved', 'expired', 'declined', 'revoked'];
async function childRequestState(msg, sender) {
  if (cfg.standalone) return null;
  const kind = ['site', 'time', 'video'].includes(msg.kind) ? msg.kind : null;
  const domain = kind === 'site' ? cleanDomain(msg.domain) : '';
  if (!kind || (kind === 'site' && (!domain || helplineHost(domain, topics))) || (kind === 'video' && !validVideoID(msg.videoId))) return null;
  if (kind === 'site' && msg.page === true) {
    // P2-418: one page. "approved" stays approved (the block page opens it through page-go); "site" means the
    // parent opened the whole site instead.
    const p = await pageFor(sender, domain);
    if (!p) return null;
    const r = await agent.requestState({ kind, domain, page: { ref: p.ref, path: p.target.path } });
    if (!r || ![...REQUEST_STATES, 'site'].includes(r.state)) return null;
    // An answered request no longer holds back a new one (P2-418): asking again right after a visit reaches the parent.
    if (r.state !== 'pending') lastRequest.delete(requestKey(kind, domain, p.target.path));
    if (r.state !== 'approved') return { state: r.state };
    if (!p.owner) return { state: 'none' };
    return { state: 'approved', remainingMs: Number.isSafeInteger(r.remainingMs) ? Math.min(Math.max(r.remainingMs, 0), LIVE_MAX_MS) : 0 };
  }
  const r = await agent.requestState(kind === 'site' ? { kind, domain } : kind === 'video' ? { kind, videoId: msg.videoId } : { kind });
  if (!r || !REQUEST_STATES.includes(r.state)) return null;
  if (r.state !== 'pending') lastRequest.delete(requestKey(kind, kind === 'video' ? msg.videoId : domain));
  // A site opened for a while comes with the agent's next answer: read it now, so the page opens at once.
  if (kind === 'site' && r.siteOpen === true && Date.now() - lastLiveSync >= 4000 && reasonFor(domain, guardState())) {
    lastLiveSync = Date.now();
    await serial(syncLive);
  }
  if (kind === 'site' && r.state === 'none') return { state: 'none', siteOpen: r.siteOpen === true && !reasonFor(domain, guardState()) };
  if (r.state !== 'approved' || kind !== 'video') return { state: r.state === 'approved' ? 'none' : r.state };
  return { state: 'approved', remainingMs: Number.isSafeInteger(r.remainingMs) ? Math.min(Math.max(r.remainingMs, 0), 900000) : 0 };
}

// Only the bucket survives this synchronous observation. Count a navigation
// once per URL change without keeping a query, a digest or an event history.
function noteSearch(tabId, url) {
  if (!summaryScope || !agentFresh() || activeMode() === 'parent' || agentState.day !== usage.day) return;
  summaries.add(reportableSearch(url, topics.helplines()));
}

function settingsView(local) {
  const { pin, ...rest } = local || {};
  return { ...rest, hasPin: !!pin };
}

function validSettings(inp) {
  const out = {};
  if (!bands.some((b) => b.id === inp.ageBand)) throw new Error('ageBand');
  out.ageBand = inp.ageBand;
  const lim = (v) => (v === null ? null : Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1440 ? Math.round(Number(v)) : undefined);
  out.limits = {};
  for (const k of ['browseMin', 'videoMin']) { const v = lim(inp.limits && inp.limits[k]); if (v !== undefined) out.limits[k] = v; }
  if (inp.bedtime === null || inp.bedtime === false) out.bedtime = null;
  else if (inp.bedtime) { const b = normBedtime(inp.bedtime); if (!b) throw new Error('bedtime'); out.bedtime = b; }
  out.focusMode = inp.focusMode !== false;
  out.videoVoiceOff = inp.videoVoiceOff === true;
  out.finishSelf = inp.finishSelf === true;
  out.blockAI = inp.blockAI === true;
  out.bibleAllowed = inp.bibleAllowed === true;
  out.screenedOnly = inp.screenedOnly === true;
  out.adblock = inp.adblock !== false;
  out.topics = inp.topics !== false;
  // Preserve the legacy defaults without opting the family into new topics.
  out.cats = topicSwitches(inp.cats, out.topics);
  out.topics = Object.values(out.cats).some(Boolean);
  out.allow = cleanDomains(inp.allow).slice(0, 500);
  out.block = cleanDomains(inp.block).slice(0, 500);
  return out;
}

async function saveSettings(msg) {
  if (!cfg.standalone) return { ok: false, error: 'managed' };
  const local = await readLocalSettings(api);
  if (local.pin) {
    const v = await verifyPin(msg.pin);
    if (!v.ok) return v;
  } else if (!PIN_RE.test(String(msg.newPin ?? ''))) {
    return { ok: false, error: 'newPin' };
  }
  let next;
  try { next = validSettings(msg.settings || {}); } catch (e) { return { ok: false, error: e.message }; }
  next.pin = local.pin;
  if (typeof msg.settings?.videoVoiceOff !== 'boolean') next.videoVoiceOff = local.videoVoiceOff === true;
  if (msg.newPin != null && msg.newPin !== '') {
    if (!PIN_RE.test(String(msg.newPin))) return { ok: false, error: 'newPin' };
    next.pin = await hashPin(String(msg.newPin));
  }
  await api.storage.local.set({ [SETTINGS_KEY]: next });
  await reloadConfig();
  await serial(tick);
  return { ok: true, settings: settingsView(next) };
}

function finite(n) { return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null; }
/** "HH:MM" of an RFC 3339 time on our clock. */
function hm(iso) {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return null;
  const m = Math.floor(clock().minuteOfDay(ms));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

async function statusView() {
  const s = guardState();
  return {
    config: publicConfig(cfg), access:activeMode(),
    accessLeftSec: lease&&activeMode()!=='child'?Math.max(0,Math.round((lease.ends-Date.now())/1000)):null,
    libraryBlocked: inDomains('raisesteady.com', cfg.block),
    youtubeBlocked: inDomains('youtube.com', cfg.block),
    bibleAllowed: cfg.bibleAllowed === true,
    used: s.used,
    browseLeftSec: finite(s.browseLeftSec), videoLeftSec: finite(s.videoLeftSec),
    timeOver: s.timeOver, videoOver: s.videoOver, bedtimeActive: s.bedtime,
    finish: s.finish,
    bedtime: cfg.bedtime, limits: s.limits, extraMin: cfg.extraMin,
    paused: s.paused, pausedUntil: s.paused && agentState ? agentState.pausedUntilHM || hm(agentState.pausedUntil) : null,
    homework: s.homework, homeworkEnd: s.homework ? (agentState && (agentState.homeworkEnd || (agentState.schedule && agentState.schedule.homework && agentState.schedule.homework.end))) || null : null,
    study: activeMode()!=='parent' && agentFresh() && !s.paused && !s.bedtime && !s.timeOver ? agentState.study : null,
    tutor: activeMode()!=='parent' && agentFresh() && agentState.tutor === true && !s.paused && !s.bedtime,
    lessonsErased: agentState?.lessonsErased || 0, // when a parent last erased the learning record (P2-418)
    showPlayback: activeMode()!=='parent' && !cfg.standalone && agentState?.showPlayback === true,
    videoVoiceOff: cfg.videoVoiceOff,
    searchesOn: activeMode()!=='parent' && agentFresh() && !!summaryScope,
    canRequest: activeMode()!=='parent' && !cfg.standalone,
    canRequestVideo: activeMode()!=='parent' && !cfg.standalone && cfg.band?.youtubeMode === 'curated' && agentState?.videoRequests === true,
    standalone: cfg.standalone, setupDone: cfg.setupDone, hasPin: cfg.hasPin,
    parentUrl: cfg.standalone ? api.runtime.getURL('pages/options.html') : `http://127.0.0.1:${cfg.agentPort}/parent`,
    agentOnline: agent.isOnline(),
    report: report.day === today() ? report : { day: today(), blocked: 0, byReason: {} },
    bands: bands.map((b) => ({ id: b.id, browseMin: b.browseMin, videoMin: b.videoMin, bedtime: b.bedtime })),
  };
}

// ---- messages ----
const isExtPage = (sender) => sender.id === api.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(EXT_ORIGIN);
const isWebFrame = (sender) => sender.id === api.runtime.id && !!sender.tab && /^https?:/.test(sender.url || '');

async function handle(msg, sender) {
  await ready;
  const type = msg.type.slice('kg:core:'.length);
  if (type === 'config') return publicConfig(cfg);
  if (isWebFrame(sender)) {
    if (type === 'voice-access') {
      const state = guardState();
      if (cfg.videoVoiceOff || !voiceAllowed(sender, state, topics.helplines(), cfg.standalone || agentFresh())) return { ok: false };
      return { ok: true, lang: cfg.lang, ...(msg.open === true ? { labels: voiceLabels(t) } : {}) };
    }
    if (type==='image-mode')return imageConfig();
    if (type==='hide-image'&&activeMode()==='together'){
      const host=hostOf(sender.tab.url);
      if(!host)return {ok:false};
      return {ok:await agent.event({type:'blocked',reason:'image',domain:helplineHost(host,topics)?'':host})}; // P2-418: no helpline is named
    }
    if (type === 'video-pass' && sender.frameId === 0) return checkVideoPass(msg.videoId, sender.tab.url);
    if (type === 'video') {
      if (activeMode() === 'parent') return { videoOver: false };
      const tabId = sender.tab.id;
      const host = hostOf(sender.tab.url) || hostOf(sender.url);
      const key = `${tabId}:${sender.frameId || 0}`;
      if (msg.playing) {
        const at = Date.now();
        const enabled = activeMode()!=='parent' && focused && agentFresh() && agentState.showPlayback === true && msg.watchPlaying === true;
        const prev = videoTabs.get(key)?.sample;
        const sample = observePlayer(prev, sender, at, enabled);
        // Send at the first confirmed heartbeat. A short viewing session can
        // finish before the usual minute-long reporting interval.
        if (playedID(sample, at) && !playedID(prev, at)) lastSync = 0;
        videoTabs.set(key, { playing: true, at, host, learning: isLearningUrl(sender.tab.url, learn), sample });
      } else videoTabs.delete(key);
      const s = await serial(tick);
      const over = s.videoOver && !isLearningUrl(sender.tab.url, learn) && !helplineHost(host, topics);
      if (over && msg.playing) {
        dropTabVideos(tabId);
        rememberAttempt(tabId, sender.tab.url);
        api.tabs.update(tabId, { url: blockedUrl(api, 'video', host) }).catch(() => {});
      }
      return { videoOver: over };
    }
    // Guard closed a search itself on YouTube (its own box, or a results page that changed without a load): the block page
    // stands for that search, like for a typed one (P2-418).
    if (type === 'topic-search' && sender.frameId === 0 && inDomains(hostOf(sender.tab.url), ['youtube.com'])) {
      rememberAttempt(sender.tab.id, 'https://www.youtube.com/results?' + new URLSearchParams({ search_query: String(msg.q || '') }));
      return { ok: true };
    }
    if (type === 'page-flag' && msg.reason === 'content') return serial(() => flagContent(sender, String(msg.why || 'words')));
    if (type === 'page-flag' && msg.reason === 'gambling') return serial(() => flagGambling(sender));
    if (type === 'page-flag' && msg.reason === 'topic') return serial(() => flagTopic(sender, msg.kind === 'values' || msg.kind === 'family' ? msg.kind : 'topic'));
    return { error: 'unknown' };
  }
  if (!isExtPage(sender)) return { error: 'forbidden' };
  if (activeMode() === 'parent' && ['request','request-state','study','tutor','page-info','page-go'].includes(type)) return { ok: false };
  switch (type) {
    case 'status': return statusView();
    case 'return-child':
      if(sender.url!==api.runtime.getURL('pages/popup.html')||cfg.standalone)return null;
      return serial(restoreChild);
    case 'study': {
      if (sender.frameId !== 0 || sender.url !== api.runtime.getURL('pages/newtab.html') ||
          !agentFresh() || !agentState.study || msg.turn?.version !== agentState.study.version ||
          JSON.stringify(msg.turn).length > 1500) return null;
      const state = guardState();
      if (state.paused || state.bedtime || state.timeOver) return null;
      const result = await agent.study(msg.turn);
      if (result && agentState?.study?.version === msg.turn.version) agentState.study.left = result.left;
      return result;
    }
    case 'tutor':
      if (sender.url !== api.runtime.getURL('pages/newtab.html') || sender.frameId !== 0 ||
          !agentFresh() || agentState.tutor !== true || typeof msg.skill !== 'string' ||
          typeof msg.event !== 'string' || msg.skill.length > 10 || msg.event.length > 12) return null;
      return agent.tutor(msg.skill, msg.event);
    case 'attempted': return attemptedBy(msg, sender);
    case 'blocked-shown': return blockedShown(msg, sender);
    case 'release': return releaseFor(msg, sender);
    case 'video-pass': return checkVideoPass(msg.videoId, 'https://www.youtube.com/watch?v=' + msg.videoId);
    case 'pin': return verifyPin(msg.pin);
    case 'grant':
      if (msg.kind === 'finish') {
        if (sender.url.split('?')[0] !== api.runtime.getURL('pages/blocked.html') || sender.frameId !== 0) return {ok:false};
        return serial(()=>takeFinish(msg));
      }
      return grant(msg);
    case 'request': return serial(() => childRequest(msg, sender));
    case 'request-state': return childRequestState(msg, sender);
    case 'page-info': return pageInfo(sender);
    case 'page-go': return pageGo(msg, sender);
    case 'settings-get': {
      if (!cfg.standalone) return { ok: true, managed: true };
      const local = await readLocalSettings(api);
      if (local.pin) { const v = await verifyPin(msg.pin); if (!v.ok) return v; }
      return { ok: true, settings: settingsView(local), defaults: bandById(bands, local.ageBand || cfg.ageBand) };
    }
    case 'settings-save': return saveSettings(msg);
    case 'test': return BUILD.dev ? testHook(msg) : { error: 'forbidden' };
    default: return { error: 'unknown' };
  }
}

// Dev builds only (tools/build-ext.mjs --dev writes BUILD.dev = true): lets e2e tests set usage.
async function testHook(msg) {
  if (msg.op === 'set-usage') {
    await serial(async () => {
      usage = observe(usage, Date.now(), undefined, clock());
      for (const k of ['browseSec', 'videoSec', 'learningSec']) if (Number.isFinite(msg[k])) usage[k] = msg[k];
      await api.storage.local.set({ [K.usage]: usage });
    });
  }
  if (msg.op === 'set-settings') { await api.storage.local.set({ [SETTINGS_KEY]: msg.settings || {} }); await reloadConfig(); }
  if (msg.op === 'set-managed') {
    devManaged = msg.managed || null;
    await api.storage.local.set({ [K.devManaged]: devManaged });
    if (!devManaged) { agentState = null; await api.storage.local.remove(K.agentState); }
    await reloadConfig();
  }
  if (msg.op === 'sync') { lastSync = 0; }
  const s = await serial(tick);
  return { ok: true, usage, timeOver: s.timeOver, videoOver: s.videoOver, bedtime: s.bedtime, paused: s.paused, homework: s.homework, agentOnline: agent.isOnline(), cfg: publicConfig(cfg) };
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('kg:core:') || msg.type === 'kg:core:config-changed') return false;
  handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
  return true;
});

// ---- events ----
const kick = () => { ready.then(() => serial(tick)).catch(() => {}); };
// The alarm is a fallback for a sleeping worker. During a short navigation
// burst, honour the existing sync interval even between browser events.
let activeUntil = 0, syncTimer;
function watchNavigation() {
  if (!cfg || cfg.standalone || idleState !== 'active' || !agentFresh()) return;
  activeUntil = Date.now() + 60000;
  if (syncTimer) return;
  const next = () => {
    const now = Date.now();
    syncTimer = null;
    if (now >= activeUntil || now < activeUntil - 60000 || cfg.standalone ||
        idleState !== 'active' || !agentFresh() || !agent.isOnline()) return;
    if (now - lastSync >= SYNC_MS) {
      syncTimer = -1;
      serial(tick).then(next, () => { syncTimer = null; });
    } else syncTimer = setTimeout(next, Math.max(250, SYNC_MS - (now - lastSync)));
  };
  syncTimer = setTimeout(next, SYNC_MS);
}
api.alarms.onAlarm.addListener((a) => { if (a.name === TICK) kick(); else if (a.name === FINISH_ALARM) endFinish(); else if (a.name === LIVE_ALARM) endLive(); });
api.windows.onFocusChanged.addListener((id) => { focused = id !== api.windows.WINDOW_ID_NONE; kick(); });
api.idle.onStateChanged.addListener((st) => {
 idleState=st;
 if(st==='locked' && lease){ready.then(()=>serial(restoreChild)).catch(()=>{});return}
 kick();
});
api.tabs.onActivated.addListener(kick);
api.tabs.onUpdated.addListener((id, info, tab) => {
  if (info.url) {
    ready.then(() => {
      checkTopicSearch(id, info.url);
      noteSearch(id, info.url);
      visitMoves(id, info.url);
      if (/^https?:/.test(info.url)) watchNavigation();
    }).catch(() => {});
    // Pages that change their address without a reload (single-page sites): the page check looks again.
    if (/^https?:/.test(info.url)) api.tabs.sendMessage(id, { type: 'kg:core:recheck' }, { frameId: 0 }).catch(() => {});
  }
  // The agent's panel after a save: read the agent now (P2-271). Every load ends with "complete", also a
  // second save with the same values, which lands on the same address and so brings no url change.
  if (info.status === 'complete' && tab && panelSaved(tab.url)) lastSync = 0; // the tick below reads the agent
  if (info.url || info.status === 'complete') kick();
});
api.tabs.onRemoved.addListener((id) => {
  dropTabVideos(id); attempted.delete(id);
  ready.then(() => {
    let had = visits.has(id) || moved.has(id) || ended.has(id);
    for (const [key, request] of pageRequests) {
      if (request.tabId === id) { pageRequests.delete(key); had = true; }
    }
    endVisit(id).catch(() => {});
    moved.delete(id); ended.delete(id);
    if (had) saveVisits();
  }).catch(() => {});
  kick();
});
// A tab swapped for another (P2-418): the page rules belong to the old tab, so its page closes.
api.tabs.onReplaced?.addListener((added, removed) => { ready.then(() => endVisit(removed)).catch(() => {}); });
// The tab's own document, never a page the browser loads ahead in the background (prerender).
const outerFrame = (d) => d.frameId === 0 && d.documentLifecycle !== 'prerender' && (!d.frameType || d.frameType === 'outermost_frame');
api.webNavigation.onBeforeNavigate.addListener((d) => {
  if (!outerFrame(d)) return;
  ready.then(() => {
    visitStarts(d.tabId, d.url);
    if (!/^https?:/.test(d.url)) return;
    rememberAttempt(d.tabId, d.url);
    checkTopicSearch(d.tabId, d.url);
  }).catch(() => {});
});
api.webNavigation.onCommitted.addListener((d) => {
  if (outerFrame(d)) ready.then(() => visitCommits(d.tabId, d.url)).catch(() => {});
});
// P2-418 (G07): a helpline that cannot load (no connection, DNS) would leave the browser's bare error page.
// Open the emergency guidance instead: it is bundled, so it works offline. Nothing is counted or reported.
api.webNavigation.onErrorOccurred?.addListener((d) => {
  if (!outerFrame(d) || !brokenLoad(d.error)) return;
  ready.then(() => {
    if (activeMode() === 'parent' || !helplineHost(hostOf(d.url), topics)) return;
    rememberAttempt(d.tabId, d.url);
    return api.tabs.update(d.tabId, { url: blockedUrl(api, 'help', '') });
  }).catch(() => {});
});
api.storage.onChanged.addListener((changes, area) => {
  if (area === 'managed' || (area === 'local' && changes[SETTINGS_KEY])) ready.then(() => serial(async () => { await reloadConfig(); await tick(); })).catch(() => {});
});
api.runtime.onInstalled.addListener((d) => {
  ready.then(() => { if (d.reason === 'install' && cfg.standalone && !BUILD.dev) api.runtime.openOptionsPage().catch(() => {}); }).catch(() => {});
});
// Session rules disappear on browser restart. The saved blocks protect restored tabs even before this runs.
api.runtime.onStartup?.addListener(() => { ready.catch(() => {}); });

// ---- start ----
const ready = (async () => {
  bands = ((await loadJSON(api, 'data/age-bands.json', { bands: [] })) || {}).bands || [];
  learn = parseLearning(((await loadJSON(api, 'data/learning-domains.json', { domains: [] })) || {}).domains);
  topicData = await loadJSON(api, 'data/topics.json', null);
  topics = globalThis.KGTopics.create(topicData);
  feedMatcher = globalThis.KGTopics.create(topicData, { feed: true }); // P2-175: our picks also leave out the dark themes
  const st = await api.storage.local.get(Object.values(K));
  usage = st[K.usage] && st[K.usage].pending ? st[K.usage] : emptyUsage(today());
  // Discard unsent legacy payloads. Do not touch saved family history.
  if (Object.hasOwn(usage.pending, 'searches')) {
    delete usage.pending.searches;
    await api.storage.local.set({ [K.usage]: usage });
  }
  contentDay = st[K.content] || contentDay;
  grants = st[K.grants] || grants;
  report = st[K.report] || report;
  agentState = st[K.agentState] || null;
  if (BUILD.dev) devManaged = st[K.devManaged] || null;
  if (api.storage.session) {
    try {
      const s = (await api.storage.session.get('kg.attempted'))['kg.attempted'] || {};
      for (const [k, v] of Object.entries(s)) attempted.set(Number(k), attemptOf(v));
      if (attempted.size) await api.storage.session.set({ 'kg.attempted': Object.fromEntries(attempted) });
    } catch { /* none */ }
    // The browser may stop this worker at any time (P2-416). The last mode is kept for the browser
    // session, so pages an adult left open in Parent mode stay the adult's after a restart.
    try { guardMode = (await api.storage.session.get('kg.mode'))['kg.mode'] || null; } catch { /* memory only */ }
    // P2-418: grants for a while and pages open once live for this browser session only, never on disk.
    try {
      const l = (await api.storage.session.get('kg.live'))['kg.live'];
      if (l && Array.isArray(l.sites) && Array.isArray(l.pages) && Number.isFinite(l.at)) liveGrant = l;
    } catch { /* none */ }
    try {
      const v = (await api.storage.session.get('kg.visits'))['kg.visits'] || {};
      const load = (map, rows) => { for (const [k, x] of Array.isArray(rows) ? rows : []) if (Number.isInteger(k) && x && typeof x === 'object') map.set(k, x); };
      load(visits, v.visits); load(moved, v.moved);
      for (const entry of v.ended || []) ended.add(Array.isArray(entry) ? entry[0] : entry);
      for (const [key, request] of v.requests || []) pageRequests.set(key, request);
      if (Array.isArray(v.visitFlags?.urls)) visitFlags = v.visitFlags;
    } catch { /* none */ }
  }
  await reloadConfig();
  await reconcileVisits();
  if(!cfg.standalone) {
    await applyGuard();
    // Never resume a saved observation before checking the console mode.
    const live = await agent.state();
    if (live) { await setAgentState(live); await reloadConfig(); }
  }
  try { api.idle.setDetectionInterval(60); idleState = await api.idle.queryState(60); } catch { /* keep active */ }
  try { const w = await api.windows.getLastFocused(); focused = !!(w && w.focused); } catch { /* keep */ }
  if (!(await api.alarms.get(TICK))) api.alarms.create(TICK, { periodInMinutes: 0.5 });
  await serial(tick);
  watchVisits();
})();
ctx.ready = ready;
ready.catch((e) => console.warn('[kg] start failed', e));
let lease=null, renewTimer, hadMode=null, shownBadge='';
// Adult access on the toolbar of every window (P2-416): letter and minutes, own colour, title with the way back.
function showBadge(){
  const b=adultBadge(lease,Date.now(),t);
  const key=b.text+'|'+b.title;
  if(key===shownBadge)return;
  shownBadge=key;
  try{
    api.action.setBadgeText({text:b.text}).catch(()=>{});
    if(b.color)api.action.setBadgeBackgroundColor({color:b.color}).catch(()=>{});
    api.action.setTitle({title:b.title||APP_NAME}).catch(()=>{});
  }catch{ /* no toolbar button */ }
}
const activeMode=()=>cfg?.standalone?'child':currentMode(lease,Date.now());
const imageConfig=()=>({mode:activeMode(),report:t('pcImage'),hidden:t('pcHidden'),unreadable:t('pcUnreadable')});
function updateLease(view) {
  clearTimeout(renewTimer);
  lease=temporaryAccess(view,Date.now());
  const mode=activeMode();
  if(lease){
    const delay=Math.max(250,Math.min(4000,lease.until-Date.now()));
    renewTimer=setTimeout(()=>ready.then(()=>serial(async()=>{
      const st=await agent.state();
      if(st){
        const changed=st.settingsVersion!==agentState?.settingsVersion;
        await setAgentState(st);
        if(changed)await reloadConfig();
      }
      else updateLease(null);
      await applyGuard();
    })).catch(()=>{updateLease(null);kick()}),delay);
  }
  if(mode!==hadMode || hadMode===null){
    if (mode === 'parent' || hadMode === 'parent') {
      clearTimeout(attemptSave);
      attempted.clear();
      api.storage.session?.remove('kg.attempted').catch(()=>{});
      videoTabs.clear();
      configureSummary(null);
      shownRecently.clear();
      // P2-418: a page the child had open once closes when an adult takes the browser, and comes back to nobody.
      for (const id of [...visits.keys()]) endVisit(id).catch(() => {});
      moved.clear(); ended.clear(); pageRequests.clear();
      saveVisits();
      usage.obs = null;
      usage.lastMs = null;
    }
    hadMode=mode;
    api.tabs.query({}).then(tabs=>{for(const tab of tabs)api.tabs.sendMessage(tab.id,{type:'kg:images:mode',...imageConfig()}).catch(()=>{})}).catch(()=>{});
  }
  showBadge();
}
async function restoreChild(){
  updateLease(null);
  await applyGuard();
  const st=await agent.child();
  if(st){await setAgentState(st);await reloadConfig();await applyGuard()}
  return {ok:!!st};
}
