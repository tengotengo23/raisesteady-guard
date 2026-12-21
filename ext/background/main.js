// Background entry (service worker in Chromium, event page in Firefox).
// Owns: config, time accounting, bedtime, dynamic rules, agent sync, messages kg:core:*.
// The feature modules are started from here with ctx = { getConfig, onConfig(cb), api, ready }.

import '../content/topics.js'; // defines globalThis.KGTopics (topic filter, P2-161)
import { finishAt, withFinish } from './finish.js';
import { initVideos } from './videos.js';
import { observePlayer, playedID } from './playback.js';
import { validVideoID, videoUntil, watchID } from './video-pass.js';
import { initAdblock } from './adblock.js';
import { BUILD } from './build-info.js';
import { APP_NAME } from '../ui/brand.js';
import { loadI18n, uiLang } from '../ui/i18n.js';
import { resolveConfig, publicConfig, readManaged, readLocalSettings, loadJSON, SETTINGS_KEY, bandById, CAT_KEYS } from './config.js';
import { emptyUsage, observe, effectiveUsed, limitStatus, dueNotices, takeReport, settleReport, reconcileDay, addSearch } from './usage.js';
import { LOCAL_CLOCK, fixedClock, parseOffsetMin, isBedtimeAt, minutesUntilBedtimeAt, normBedtime, limitsOn, isBedtimeSched, isHomeworkAt, isPausedAt, bedtimeNow } from './schedule.js';
import { searchQuery } from './searches.js';
import { applyRules, sweepTabs, blockedUrl, contentScope, LIFTING, lifted } from './guard.js';
import { topicSearch, topicsStore, helplineHost, catsOf } from './topics.js';
import { applyRulesets } from './safesearch.js';
import { createAgent } from './agent.js';
import { hashPin, checkPinHash, guardedCheck, PIN_RE } from './pin.js';
import { hostOf, inDomains, cleanDomain, cleanDomains, parseLearning, isLearningUrl, urlKey } from './domains.js';

const api = globalThis.browser ?? globalThis.chrome;
const EXT_ORIGIN = api.runtime.getURL('');
const RULESET_IDS = ((api.runtime.getManifest().declarative_net_request || {}).rule_resources || []).map((r) => r.id);
const TICK = 'kg-tick';
const VIDEO_FRESH_MS = 40000;
const SYNC_MS = 55000;
const AGENT_FRESH_MS = 3 * 60 * 1000; // agent answers older than this are not trusted for bedtime
const K = { usage: 'kg.usage', content: 'kg.contentDay', grants: 'kg.grants', agentState: 'kg.agentState', report: 'kg.report', pinLock: 'kg.pinLock', devManaged: 'kg.devManaged' };

// ---- state ----
let bands = [], learn = { hosts: [], paths: [] }, topicData = null, topics = globalThis.KGTopics.create(null), feedMatcher = topics, cfg = null, agentState = null, usage = null, t = (k) => k;
let contentDay = { day: '', domains: [], urls: [] }, grants = { day: '', extraMin: 0 }, report = { day: '', blocked: 0, byReason: {} };
let focused = true, idleState = 'active', lastSync = 0;
const videoTabs = new Map(); // 'tabId:frameId' -> { playing, at, host }
const attempted = new Map(); // tabId -> last http(s) URL the tab tried to open
const shownRecently = new Map();
const lastSearch = new Map(); // tabId -> the last search counted in that tab
const lastRequest = new Map(); // 'kind|domain' -> ms (a request at most every 10 s)
let devManaged = null; // dev builds only: a managed policy set by the e2e test hook
const dropTabVideos = (tabId) => { for (const k of [...videoTabs.keys()]) if (k.startsWith(`${tabId}:`)) videoTabs.delete(k); };
const cfgListeners = [];

// Managed mode keeps the agent's fixed UTC offset (from its last answer), so a time-zone change on
// Windows neither starts a new day nor moves bedtime. Standalone mode follows the local clock.
function clock() {
  const off = cfg && !cfg.standalone && agentState && Number.isFinite(agentState.offsetMin) ? agentState.offsetMin : null;
  return off == null ? LOCAL_CLOCK : fixedClock(off);
}
const today = () => clock().day(Date.now());
const agentFresh = () => !!(cfg && !cfg.standalone && agentState && Date.now() - (agentState.fetchedAt || 0) < AGENT_FRESH_MS);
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
    const isLearn = isLearningUrl(v.url, learn);
    if (!video || (video.learn && !isLearn)) video = { host: v.host, learn: isLearn };
  }
  return {
    focused, active: idleState === 'active', domain, own, learning: !!tabUrl && isLearningUrl(tabUrl, learn),
    video: !!video, videoDomain: video ? video.host : null, videoLearning: video ? video.learn : false,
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
    // P2-294: YouTube Shorts addresses never play as Shorts; the 3-5 band (curated) gets the block page.
    shorts: cfg.band && cfg.band.youtubeMode === 'curated' ? 'block' : 'watch',
    blockAI: cfg.blockAI,
    allow: cfg.allow, block: cfg.block, learning: learn.hosts, learningPaths: learn.paths,
    content: contentDay.day === day ? contentDay.domains : [],
    helplines: topics.helplines(),
    topicDomains: topics.only(catsOf(cfg)).domains(),
    valuesDomains: topics.only(catsOf(cfg)).valuesDomains(),
    contentUrls: contentDay.day === day ? contentDay.urls || [] : [],
  };
  const c = clock(), weekday = c.weekday(nowMs);
  const local = cfg.standalone;
  const record = local ? (grants.day === day ? grants.finish || {} : {}) : fresh && agentState.finish;
  const finish = cfg.hasPin && finishAt(state,{
    day:local ? day : agentState?.day, record, self:local ? cfg.finishSelf : !!record?.self,
    bed:sched ? bedtimeNow(nowMs,sched,c) : cfg.bedtime, now:nowMs, clock:c,
    homeworkStart:weekday >= 1 && weekday <= 5 ? sched?.homework?.start : null,
  });
  return withFinish(state, finish || null, nowMs);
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

async function applyGuard(s = guardState()) {
  scheduleFinish(s.finish?.until);
  let changed = false;
  try { changed = await applyRules(api, s); } catch (e) { console.warn('[kg] rules', e); }
  if (changed) {
    await sweepTabs(api, s, hostOf, (tabId, url) => rememberAttempt(tabId, url));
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
  const want = sender.tab ? attempted.get(sender.tab.id) : null;
  return { url: want && /^https?:/.test(want) ? want : api.runtime.getURL('pages/newtab.html') };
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

async function syncAgent() {
  if (cfg.standalone) return;
  lastSync = Date.now();
  const day = usage.day;
  const report = takeReport(usage);
  if (agentFresh() && agentState.showPlayback === true && focused && day === agentState.day) {
    for (const v of videoTabs.values()) {
      const id = playedID(v.sample, lastSync);
      if (id) { report.playingVideo = id; break; }
    }
  }
  const st = await agent.usage(report);
  if (!st) return;
  settleReport(usage, day);
  const before = agentState && JSON.stringify({ ...agentState, used: 0, now: 0, fetchedAt: 0, bedtimeActive: 0 });
  await setAgentState(st);
  if (before !== JSON.stringify({ ...agentState, used: 0, now: 0, fetchedAt: 0, bedtimeActive: 0 })) await reloadConfig();
}

/** Store a fresh agent answer: keep its UTC offset, and follow its day (never the local one). */
async function setAgentState(st) {
  // A temporary video permission must never be replayed from disk.
  const { videoPass: _pass, ...cacheable } = st;
  if (st.showPlayback !== true || agentState?.day !== st.day) {
    for (const v of videoTabs.values()) delete v.sample;
  }
  const off = parseOffsetMin(st.now);
  agentState = { ...cacheable, fetchedAt: Date.now(), offsetMin: off != null ? off : (agentState && agentState.offsetMin != null ? agentState.offsetMin : null) };
  usage = reconcileDay(usage, st.day);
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
  if (!cfg.standalone && nowMs - lastSync >= SYNC_MS) await syncAgent();
  if (usage.day !== before) await newDay();
  const s = guardState(Date.now());
  const sched = agentSched();
  const bedNow = !agentFresh() && sched ? bedtimeNow(nowMs, sched, clock()) : cfg.bedtime;
  for (const kind of dueNotices(usage, s, { breakEveryMin: cfg.band.breakEveryMin, minutesToBed: minutesUntilBedtimeAt(nowMs, bedNow, clock()) })) notify(kind);
  await applyGuard(s);
  await api.storage.local.set({ [K.usage]: usage });
  return s;
}

// ---- attempts, page check, block page events ----
let attemptSave = null;
function rememberAttempt(tabId, url) {
  attempted.set(tabId, url);
  clearTimeout(attemptSave);
  attemptSave = setTimeout(() => {
    if (api.storage.session) api.storage.session.set({ 'kg.attempted': Object.fromEntries([...attempted].slice(-200)) }).catch(() => {});
  }, 500);
}

// The page check flagged this page: contentScope() (guard.js) says whether the host or only the page is remembered.
async function flagContent(sender, why) {
  const tab = sender.tab;
  const host = hostOf(tab && tab.url);
  if (!host || sender.frameId !== 0 || inDomains(host, cfg.allow) || helplineHost(host, topics)) return { ok: false };
  if (contentDay.day !== today()) contentDay = { day: today(), domains: [], urls: [] };
  contentDay.urls = contentDay.urls || [];
  if (contentScope(host, why, learn) === 'host') {
    if (!contentDay.domains.includes(host)) contentDay.domains.push(host);
    if (contentDay.domains.length > 500) contentDay.domains.shift();
  } else {
    const k = urlKey(tab.url);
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

/** A search on the topic (any of the 7 engines): the tab goes to the topic page before the results show. */
function checkTopicSearch(tabId, url) {
  if (!cfg || tabId < 0) return;
  const host = hostOf(url);
  const kind = topicSearch(url, cfg, topics, host);
  if (!kind) return;
  rememberAttempt(tabId, url);
  api.tabs.update(tabId, { url: blockedUrl(api, 'topic', host, kind) }).catch(() => {});
}

async function blockedShown(msg, sender) {
  const reason = String(msg.reason || '').slice(0, 20);
  const url = sender.tab ? attempted.get(sender.tab.id) : null;
  const host = (url && hostOf(url)) || cleanDomain(msg.site) || '';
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
  return { until: videoUntil(id, url, st, guardState(), started) };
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
async function childRequest(msg) {
  if (cfg.standalone) return { ok: false, error: 'standalone' };
  const kind = ['site', 'time', 'video'].includes(msg.kind) ? msg.kind : null;
  const domain = kind === 'site' ? cleanDomain(msg.domain) : '';
  if (!kind || (kind === 'site' && !domain)) return { ok: false, error: 'kind' };
  if (kind === 'video' && !validVideoID(msg.videoId)) return { ok: false, error: 'video' };
  const note = [...String(msg.note ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, 140).join('');
  const key = `${kind}|${kind === 'video' ? msg.videoId : domain}`, now = Date.now();
  if (now - (lastRequest.get(key) || 0) < 10000) return { ok: true, dup: true };
  const r = await agent.request(kind === 'site' ? { kind, domain, note } : kind === 'video' ? { kind, videoId: msg.videoId, note } : { kind, note });
  if (r.ok) lastRequest.set(key, now);
  return r;
}

/** Count a search shown in a tab (managed mode, while the parent has searches on). */
function noteSearch(tabId, url) {
  if (!cfg || cfg.standalone || !agentState || agentState.searches !== true) return;
  const q = searchQuery(url);
  if (!q || lastSearch.get(tabId) === q) return;
  lastSearch.set(tabId, q);
  serial(async () => { usage = addSearch(usage, q); await api.storage.local.set({ [K.usage]: usage }); }).catch(() => {});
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
  out.finishSelf = inp.finishSelf === true;
  out.blockAI = inp.blockAI === true;
  out.bibleAllowed = inp.bibleAllowed === true;
  out.screenedOnly = inp.screenedOnly === true;
  out.adblock = inp.adblock !== false;
  out.topics = inp.topics !== false;
  // P2-294: one switch per category; a missing key follows the legacy switch.
  out.cats = {};
  for (const k of CAT_KEYS) out.cats[k] = inp.cats && typeof inp.cats[k] === 'boolean' ? inp.cats[k] : out.topics;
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
    config: publicConfig(cfg),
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
    tutor: agentFresh() && agentState.tutor === true && !s.paused && !s.bedtime,
    showPlayback: !cfg.standalone && agentState?.showPlayback === true,
    searchesOn: !cfg.standalone && !!agentState && agentState.searches === true,
    canRequest: !cfg.standalone,
    canRequestVideo: !cfg.standalone && cfg.band?.youtubeMode === 'curated' && agentState?.videoRequests === true,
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
    if (type === 'video-pass' && sender.frameId === 0) return checkVideoPass(msg.videoId, sender.tab.url);
    if (type === 'video') {
      const tabId = sender.tab.id;
      const host = hostOf(sender.tab.url) || hostOf(sender.url);
      const key = `${tabId}:${sender.frameId || 0}`;
      if (msg.playing) {
        const at = Date.now();
        const enabled = focused && agentFresh() && agentState.showPlayback === true && msg.watchPlaying === true;
        const prev = videoTabs.get(key)?.sample;
        const sample = observePlayer(prev, sender, at, enabled);
        // Send at the first confirmed heartbeat. A short viewing session can
        // finish before the usual minute-long reporting interval.
        if (playedID(sample, at) && !playedID(prev, at)) lastSync = 0;
        videoTabs.set(key, { playing: true, at, host, url: sender.tab.url, sample });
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
    if (type === 'page-flag' && msg.reason === 'content') return serial(() => flagContent(sender, String(msg.why || 'words')));
    if (type === 'page-flag' && msg.reason === 'topic') return serial(() => flagTopic(sender, msg.kind === 'values' ? 'values' : 'topic'));
    return { error: 'unknown' };
  }
  if (!isExtPage(sender)) return { error: 'forbidden' };
  switch (type) {
    case 'status': return statusView();
    case 'tutor':
      if (sender.url !== api.runtime.getURL('pages/newtab.html') || sender.frameId !== 0 ||
          !agentFresh() || agentState.tutor !== true || typeof msg.skill !== 'string' ||
          typeof msg.event !== 'string' || msg.skill.length > 10 || msg.event.length > 12) return null;
      return agent.tutor(msg.skill, msg.event);
    case 'attempted': {
      const url = sender.tab ? attempted.get(sender.tab.id) || null : null;
      return { url, host: url ? hostOf(url) : null };
    }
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
    case 'request': return childRequest(msg);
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
api.alarms.onAlarm.addListener((a) => { if (a.name === TICK) kick(); else if (a.name === FINISH_ALARM) endFinish(); });
api.windows.onFocusChanged.addListener((id) => { focused = id !== api.windows.WINDOW_ID_NONE; kick(); });
api.idle.onStateChanged.addListener((st) => { idleState = st; kick(); });
api.tabs.onActivated.addListener(kick);
api.tabs.onUpdated.addListener((id, info, tab) => {
  if (info.url) {
    ready.then(() => { checkTopicSearch(id, info.url); noteSearch(id, info.url); }).catch(() => {});
    // Pages that change their address without a reload (single-page sites): the page check looks again.
    if (/^https?:/.test(info.url)) api.tabs.sendMessage(id, { type: 'kg:core:recheck' }, { frameId: 0 }).catch(() => {});
  }
  // The agent's panel after a save: read the agent now (P2-271). Every load ends with "complete", also a
  // second save with the same values, which lands on the same address and so brings no url change.
  if (info.status === 'complete' && tab && panelSaved(tab.url)) lastSync = 0; // the tick below reads the agent
  if (info.url || info.status === 'complete') kick();
});
api.tabs.onRemoved.addListener((id) => { dropTabVideos(id); attempted.delete(id); lastSearch.delete(id); kick(); });
api.webNavigation.onBeforeNavigate.addListener((d) => {
  if (d.frameId === 0 && /^https?:/.test(d.url)) { rememberAttempt(d.tabId, d.url); ready.then(() => checkTopicSearch(d.tabId, d.url)).catch(() => {}); }
});
api.storage.onChanged.addListener((changes, area) => {
  if (area === 'managed' || (area === 'local' && changes[SETTINGS_KEY])) ready.then(() => serial(async () => { await reloadConfig(); await tick(); })).catch(() => {});
});
api.runtime.onInstalled.addListener((d) => {
  ready.then(() => { if (d.reason === 'install' && cfg.standalone && !BUILD.dev) api.runtime.openOptionsPage().catch(() => {}); }).catch(() => {});
});

// ---- start ----
const ready = (async () => {
  bands = ((await loadJSON(api, 'data/age-bands.json', { bands: [] })) || {}).bands || [];
  learn = parseLearning(((await loadJSON(api, 'data/learning-domains.json', { domains: [] })) || {}).domains);
  topicData = await loadJSON(api, 'data/topics.json', null);
  topics = globalThis.KGTopics.create(topicData);
  feedMatcher = globalThis.KGTopics.create(topicData, { feed: true }); // P2-175: our picks also leave out the dark themes
  const st = await api.storage.local.get(Object.values(K));
  usage = st[K.usage] && st[K.usage].pending ? st[K.usage] : emptyUsage(today());
  contentDay = st[K.content] || contentDay;
  grants = st[K.grants] || grants;
  report = st[K.report] || report;
  agentState = st[K.agentState] || null;
  if (BUILD.dev) devManaged = st[K.devManaged] || null;
  if (api.storage.session) {
    try { const s = (await api.storage.session.get('kg.attempted'))['kg.attempted'] || {}; for (const [k, v] of Object.entries(s)) attempted.set(Number(k), v); } catch { /* none */ }
  }
  await reloadConfig();
  try { api.idle.setDetectionInterval(60); idleState = await api.idle.queryState(60); } catch { /* keep active */ }
  try { const w = await api.windows.getLastFocused(); focused = !!(w && w.focused); } catch { /* keep */ }
  if (!(await api.alarms.get(TICK))) api.alarms.create(TICK, { periodInMinutes: 0.5 });
  await serial(tick);
})();
ctx.ready = ready;
ready.catch((e) => console.warn('[kg] start failed', e));
