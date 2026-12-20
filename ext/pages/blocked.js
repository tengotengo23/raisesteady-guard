// Block page: calm words for each reason, what to do next, and "Ask a parent" (PIN, then allow or add time).
import { APP_NAME } from '../ui/brand.js';
import { loadI18n, applyI18n } from '../ui/i18n.js';
import { ask, getStatus, bandBookmarks, bookmarkTiles, el, api } from '../ui/page.js';
import { setupEmergency } from '../ui/emergency.js';
import { validVideoID } from '../background/video-pass.js';

const REASONS = ['ai', 'adult', 'gambling', 'bypass', 'social', 'content', 'parent', 'time', 'video', 'bedtime', 'shorts', 'curated', 'paused', 'homework', 'topic'];
const ALLOWABLE = ['adult', 'gambling', 'bypass', 'social', 'content', 'parent', 'homework', 'topic'];
const TIMED = ['time', 'video'];
// Reasons that end by themselves (guard.js LIFTING, P2-271): the page then opens what the child wanted.
const LIFTING = ['time', 'video', 'bedtime', 'paused', 'homework'];
// While a parent's PIN grant runs, and briefly after it, the page waits: the child first reads the answer.
let liftHoldUntil = 0;
let renderFinish = () => {};

const ART = {
  leaf: '<svg viewBox="0 0 96 96"><circle cx="48" cy="48" r="46" fill="var(--kg-mint-light)"/><path d="M30 64c0-20 14-34 36-36-1 22-15 36-34 36z" fill="var(--kg-mint)"/><path d="M30 66c8-10 16-18 28-26" stroke="var(--kg-navy)" stroke-width="3" stroke-linecap="round" fill="none"/></svg>',
  sun: '<svg viewBox="0 0 96 96"><circle cx="48" cy="48" r="46" fill="var(--kg-soft)"/><circle cx="48" cy="48" r="18" fill="var(--kg-yellow)"/><g stroke="var(--kg-yellow)" stroke-width="5" stroke-linecap="round"><path d="M48 14v8M48 74v8M14 48h8M74 48h8M24 24l6 6M66 66l6 6M24 72l6-6M66 30l6-6"/></g></svg>',
  play: '<svg viewBox="0 0 96 96"><circle cx="48" cy="48" r="46" fill="var(--kg-soft)"/><rect x="22" y="30" width="52" height="36" rx="10" fill="var(--kg-coral)"/><path d="M43 39l14 9-14 9z" fill="#fff"/></svg>',
  moon: '<svg viewBox="0 0 96 96"><circle cx="48" cy="48" r="46" fill="var(--kg-navy)"/><path d="M58 24a26 26 0 1 0 14 40 22 22 0 0 1-14-40z" fill="var(--kg-yellow)"/><circle cx="30" cy="30" r="2" fill="#fff"/><circle cx="70" cy="26" r="1.6" fill="#fff"/></svg>',
};

const params = new URLSearchParams(location.search);
const reason = REASONS.includes(params.get('reason')) ? params.get('reason') : 'content';
const $ = (id) => document.getElementById(id);

async function main() {
  const t = await loadI18n('core');
  applyI18n(t);
  const svg = reason === 'bedtime' ? ART.moon : reason === 'time' || reason === 'paused' ? ART.sun : reason === 'video' || reason === 'shorts' || reason === 'curated' ? ART.play : ART.leaf;
  const doc = new DOMParser().parseFromString(svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '), 'image/svg+xml');
  $('art').replaceChildren(document.importNode(doc.documentElement, true));

  const [status, att] = await Promise.all([getStatus(), ask('attempted')]);
  const videoId = reason === 'curated' && status?.canRequestVideo && validVideoID(params.get('video')) ? params.get('video') : null;
  const site = videoId ? 'youtu.be/' + videoId : (att && att.host) || sanitizeHost(params.get('site'));
  const targetUrl = videoId ? 'https://www.youtube.com/watch?v=' + videoId : att && att.url;
  const end = reason === 'homework' ? (status && status.homeworkEnd) || '' : status && status.bedtime ? status.bedtime.end : '';
  const until = (status && status.pausedUntil) || '';

  // P2-175: the values topics (yoga, the occult, horoscopes, Halloween, horror) have their own words, without helplines.
  const words = reason === 'topic' && params.get('kind') === 'values' ? 'values' : reason;
  $('title').textContent = t(`r_${words}_t`, { end, until });
  document.title = `${$('title').textContent} · ${APP_NAME}`;
  $('body').textContent = videoId ? t('askVideo15') : t(`r_${words}_b`, { end, until });
  // P2-251 (the owner, 18 Nov): no helpline or crisis line on any child screen. At night, in a pause and on
  // the topic page: the emergency number for the country, under the words. Helpline sites stay unblocked.
  if (words === 'topic' || reason === 'bedtime' || reason === 'paused') {
    try { await setupEmergency($('sos'), t); } catch { /* the rest of the page still runs */ }
  }
  if (site) { $('site').hidden = false; $('site').replaceChildren(el('span', { class: 'bp-site', text: t('triedSite', { site }) })); }

  if (reason === 'bedtime') {
    $('bedTip').hidden = false;
  } else if (status) {
    // When time is up only learning sites open, so show only those.
    const list = reason === 'paused' ? [] : await bandBookmarks(status.config.ageBand, t.lang, 4, { learningOnly: reason === 'time' || reason === 'homework' });
    if (list.length) { $('tiles').replaceChildren(bookmarkTiles(list, t)); $('next').hidden = false; }
  }

  ask('blocked-shown', { reason, site });
  setupAsk(t, status, site, targetUrl, videoId);
}

function sanitizeHost(h) {
  const v = String(h || '').toLowerCase();
  return /^[a-z0-9.-]{1,253}$/.test(v) && v.includes('.') ? v : '';
}

function setupAsk(t, status, site, targetUrl, videoId) {
  if (reason === 'bedtime') { $('ask').hidden = false; $('askBtn').hidden = true; $('bedAsk').hidden = false; return; }
  const paused = reason === 'paused' && !!(status && !status.standalone);
  const canAllow = ALLOWABLE.includes(reason) && !!site;
  if (!canAllow && !TIMED.includes(reason) && !paused && !videoId) return;
  $('ask').hidden = false;
  if (videoId) setupRequest(t, { kind: 'video', videoId });
  else if (!paused && status && status.canRequest) setupRequest(t, canAllow ? { kind: 'site', domain: site } : { kind: 'time' });
  const btn = $('askBtn'), panel = $('askPanel');
  if (status && status.standalone && !status.hasPin) {
    btn.addEventListener('click', () => { showMsg('pinMsg', t('noPinYet')); btn.setAttribute('aria-expanded', 'true'); panel.hidden = false; $('pinForm').hidden = true; });
    return;
  }
  btn.addEventListener('click', () => {
    const open = panel.hidden;
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) $('pin').focus();
  });
  let pin = '';
  if (TIMED.includes(reason)) {
    let offer = null;
    const title = $('title').textContent, body = $('body').textContent;
    renderFinish = step => {
      const ready = !!(step?.next && step.self);
      const heading = ready ? t('finishReady') : title;
      if ($('title').textContent !== heading) {
        $('title').textContent = heading;
        document.title = heading + ' · ' + APP_NAME;
        $('body').textContent = ready ? t('finishWork') : body;
      }
      offer = step?.next ? step : null;
      $('finishBox').hidden = !step?.self || (!offer && !step.done);
      $('finishBtn').hidden = !offer;
      $('finishParent').hidden = !offer || !!step?.self;
      if (!step) return;
      const label = t(step.short ? 'finishClipped' : step.next === 1 ? 'finishLast' : 'finishNext', {n:step.next});
      const hint = t(step.done ? 'finishDone' : step.short ? 'finishLeft' : 'finishHint', {time:step.time});
      if ($('finishBtn').textContent !== label) $('finishBtn').textContent = $('finishPin').textContent = label;
      if ($('finishHint').textContent !== hint) $('finishHint').textContent = $('finishParentHint').textContent = hint;
    };
    renderFinish(status?.finish);
    const finish = async byParent => {
      if (!offer || (byParent ? !pin : !offer.self) || Date.now() < liftHoldUntil) return;
      const {next:minutes,day} = offer;
      liftHoldUntil = Infinity;
      $('finishBtn').disabled = $('finishPin').disabled = true;
      const result = await ask('grant',{kind:'finish',minutes,day,pin:byParent ? pin : ''});
      if (!result?.ok) {
        liftHoldUntil = 0;
        $('finishBtn').disabled = $('finishPin').disabled = false;
        renderFinish((await getStatus())?.finish);
        showMsg('finishMsg',t(result?.offline ? 'pinOffline' : result?.locked ? 'pinLocked' : 'finishGone'),true);
        return;
      }
      renderFinish(null);
      showMsg('finishMsg',t('finishOn',{time:result.time}));
      liftHoldUntil = 0;
      const release = await ask('release',{reason});
      if (release?.url) location.replace(release.url);
    };
    $('finishBtn').addEventListener('click',()=>finish(false));
    $('finishPin').addEventListener('click',()=>finish(true));
  }
  $('pinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    hide('pinMsg');
    const v = $('pin').value.trim();
    if (!/^\d{4,8}$/.test(v)) return showMsg('pinMsg', t('pinFormat'));
    const r = await ask('pin', { pin: v });
    if (!r || !r.ok) return showMsg('pinMsg', t(r && r.offline ? 'pinOffline' : r && r.locked ? 'pinLocked' : r && r.noPin ? 'noPinYet' : 'pinWrong'));
    pin = v;
    $('pinForm').hidden = true;
    const box = $('grants');
    box.replaceChildren();
    if (paused) box.append(el('button', { class: 'kg-btn', type: 'button', text: t('endPause'), onclick: () => doGrant({ kind: 'resume' }) }));
    if (canAllow) box.append(el('button', { class: 'kg-btn', type: 'button', text: t('allowSite', { site }), onclick: () => doGrant({ kind: 'allow', domain: site }) }));
    if (videoId) box.append(el('button', { class: 'kg-btn', type: 'button', text: t('allowVideo15'), onclick: () => doGrant({ kind: 'video', videoId }) }));
    if (TIMED.includes(reason)) for (const n of [15, 30, 60]) box.append(el('button', { class: 'kg-btn kg-sun', type: 'button', text: t('addMin', { n }), onclick: () => doGrant({ kind: 'extra', minutes: n }) }));
    $('grantBox').hidden = false;
    const first = box.querySelector('button');
    if (first) first.focus();
  });

  async function doGrant(g) {
    for (const b of $('grants').querySelectorAll('button')) b.disabled = true;
    liftHoldUntil = Infinity;
    const r = await ask('grant', { pin, ...g });
    liftHoldUntil = r && r.ok ? Date.now() + 1500 : 0;
    if (!r || !r.ok) {
      for (const b of $('grants').querySelectorAll('button')) b.disabled = false;
      return showMsg('grantMsg', t(r && r.offline ? 'pinOffline' : r && r.locked ? 'pinLocked' : 'pinWrong'), true);
    }
    showMsg('grantMsg', g.kind === 'extra' ? t('grantedTime', { n: g.minutes }) : g.kind === 'resume' ? t('pauseEnded') : t('granted'));
    if (targetUrl) setTimeout(() => { location.href = targetUrl; }, 900);
  }
}

// "Ask a parent" (P2-160): records a request for the parent page; no PIN. The answer shows under the button.
function setupRequest(t, what) {
  const form = $('req'), btn = $('reqBtn');
  form.hidden = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    const r = await ask('request', { ...what, note: $('reqNote').value.slice(0, 140) });
    if (r && r.ok) {
      showMsg('reqMsg', t('reqAsked'));
      $('reqNote').disabled = true;
      if (what.kind === 'video') watchVideoRequest(what.videoId);
      return;
    }
    btn.disabled = false;
    showMsg('reqMsg', t('reqFailed'), true);
  });
}

// Only the requesting, visible tab reopens. Always strip playlist, tracking
// and search parameters. The watch page checks the pass again on arrival.
function watchVideoRequest(videoId) {
  const deadline = Date.now() + 15 * 60 * 1000;
  async function check() {
    if (Date.now() > deadline) return;
    if (document.visibilityState === 'visible' && Date.now() >= liftHoldUntil) {
      const result = await ask('video-pass', { videoId });
      if (result?.until > Date.now() && document.visibilityState === 'visible' && Date.now() >= liftHoldUntil) {
        location.replace('https://www.youtube.com/watch?v=' + videoId);
        return;
      }
    }
    setTimeout(check, 10000);
  }
  setTimeout(check, 5000);
}

function showMsg(id, text, bad) {
  const p = $(id);
  p.textContent = text;
  p.hidden = false;
  if (id === 'grantMsg' || id === 'reqMsg') { p.classList.toggle('kg-bad', !!bad); p.classList.toggle('kg-good', !bad); }
}
function hide(id) { $(id).hidden = true; }

// The block lifts by itself (P2-271): when the parent changes a setting (here or in the agent's panel)
// or the time comes, the page the child wanted opens. We ask when the rules change and, while the page is
// in view, every 5 seconds for 2 minutes, then every 30 seconds (a bedtime page may stay open all night).
function watchLift() {
  if (!LIFTING.includes(reason)) return;
  let busy = false, gone = false;
  const check = async () => {
    if (busy || gone || Date.now() < liftHoldUntil) return;
    busy = true;
    try {
      const r = await ask('release', { reason });
      if (r && !r.url && 'finish' in r) renderFinish(r.finish);
      if (r && typeof r.url === 'string' && r.url) { gone = true; location.replace(r.url); }
    } catch { /* try again on the next round */ } finally { busy = false; }
  };
  let since = Date.now(), timer = 0;
  const next = () => {
    clearTimeout(timer);
    if (gone || document.visibilityState !== 'visible') return;
    timer = setTimeout(async () => { await check(); next(); }, Date.now() - since < 120000 ? 5000 : 30000);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { since = Date.now(); check(); }
    next();
  });
  next();
  try { api.runtime.onMessage.addListener((m) => { if (m && m.type === 'kg:page:rules') check(); }); } catch { /* the timer still runs */ }
}

main();
watchLift();
