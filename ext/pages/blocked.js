// Block page: calm words for each reason, what to do next, and "Ask a parent" (PIN, then allow or add time).
import { APP_NAME } from '../ui/brand.js';
import { loadI18n, applyI18n } from '../ui/i18n.js';
import { ask, getStatus, bandBookmarks, bookmarkTiles, el, api } from '../ui/page.js';
import { setupEmergency } from '../ui/emergency.js';
import { validVideoID } from '../background/video-pass.js';

// 'help' (P2-418): a helpline that did not load; it names no site and is not counted.
// 'handoff' (P2-416): a page left open from Parent mode; it names no site, offers no request and is not counted.
const REASONS = ['ai', 'adult', 'gambling', 'bypass', 'social', 'content', 'parent', 'time', 'video', 'bedtime', 'shorts', 'curated', 'paused', 'homework', 'topic', 'handoff', 'help'];
const ALLOWABLE = ['adult', 'gambling', 'bypass', 'social', 'content', 'parent', 'homework', 'topic'];
const TIMED = ['time', 'video'];
// Reasons that end by themselves (guard.js LIFTING, P2-271): the page then opens what the child wanted.
const LIFTING = ['time', 'video', 'bedtime', 'paused', 'homework'];
// While a parent's PIN grant runs, and briefly after it, the page waits: the child first reads the answer.
let liftHoldUntil = 0;
let renderFinish = () => {};

const params = new URLSearchParams(location.search);
const reason = REASONS.includes(params.get('reason')) ? params.get('reason') : 'content';
const $ = (id) => document.getElementById(id);

// What this page stands for. After Back or Forward the tab's last address is another one, so the page keeps its own in
// its history entry (P2-418). Every other load asks afresh: two closed pages in a row can share one block address.
const returned = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
const ownAddress = () => (typeof history.state?.kg === 'string' ? history.state.kg : '');
const attempt = (async () => {
  const att = await ask('attempted', returned ? { own: ownAddress() } : {});
  if (att) try { history.replaceState({ kg: att.own || '' }, ''); } catch { /* the page still works */ }
  return att;
})();
addEventListener('pageshow', (e) => { if (e.persisted) ask('attempted', { own: ownAddress() }); });

async function main() {
  const t = await loadI18n('core');
  applyI18n(t);
  $('brand').textContent = APP_NAME;

  const [status, att] = await Promise.all([getStatus(), attempt]);
  const videoId = reason === 'curated' && status?.canRequestVideo && validVideoID(params.get('video')) ? params.get('video') : null;
  // P2-418 (G07): a search for help that a word list closed gets the same calm guidance as a helpline that did not load:
  // no site, no "not for your age", no count. The address of the page does not say so.
  const guide = reason === 'help' || (!!att?.help && reason !== 'handoff');
  const site = reason === 'handoff' || guide ? '' : videoId ? 'youtu.be/' + videoId : (att && att.host) || sanitizeHost(params.get('site'));
  const targetUrl = videoId ? 'https://www.youtube.com/watch?v=' + videoId : att && att.url;
  const end = reason === 'homework' ? (status && status.homeworkEnd) || '' : status && status.bedtime ? status.bedtime.end : '';
  const until = (status && status.pausedUntil) || '';

  // P2-175: the values topics (yoga, the occult, horoscopes, Halloween, horror) have their own words, without helplines.
  const words = guide ? (reason === 'help' ? 'help' : 'urgent') : reason === 'topic' && ['values', 'family'].includes(params.get('kind')) ? params.get('kind') : reason;
  // A saved block page can outlive its schedule. Omit a time we no longer know.
  const heading = words === 'paused' && !until ? 'pauseNoTime'
    : words === 'homework' && !end ? 'homeworkNoTime' : `r_${words}_t`;
  const message = words === 'bedtime' && !end ? 'bedNoTime'
    : words === 'paused' && !until ? 'pauseNoteNoTime' : `r_${words}_b`;
  $('title').textContent = t(heading, { end, until });
  document.title = `${$('title').textContent} · ${APP_NAME}`;
  $('body').textContent = videoId ? t('askVideo15') : t(message, { end, until });
  // P2-251 (the owner, 18 Nov): no helpline or crisis line on any child screen. At night, in a pause and on
  // the topic page: the emergency number for the country, under the words. Helpline sites stay unblocked.
  const direct = words === 'topic' || reason === 'bedtime' || reason === 'paused' || guide;
  $('quietHelp').hidden = guide;
  if (!direct) $('quietHelp').append($('sos'));
  try { await setupEmergency($('sos'), t); } catch { /* keep the local text available */ }
  if (guide) {
    $('title').tabIndex = -1;
    $('title').focus();
  }
  if (site) { $('site').hidden = false; $('site').replaceChildren(el('span', { class: 'bp-site', text: t('triedSite', { site }) })); }

  if (guide) {
    if (reason === 'help' && targetUrl) { $('retry').hidden = false; $('retryBtn').addEventListener('click', () => location.assign(targetUrl)); }
    return;
  }
  if (reason === 'bedtime') {
    $('bedTip').hidden = false;
  } else if (status) {
    // When time is up only learning sites open, so show only those.
    const list = reason === 'paused' ? [] : await bandBookmarks(status.config.ageBand, t.lang, 4, { learningOnly: reason === 'time' || reason === 'homework' });
    if (list.length) { $('tiles').replaceChildren(bookmarkTiles(list, t)); $('next').hidden = false; }
  }

  if (reason !== 'handoff' && !returned) ask('blocked-shown', { reason, site }); // Back to this page is not a new attempt
  // P2-418: one page of a blocked site can be asked for on its own; the background says when, and why not.
  const info = reason === 'parent' && site && !videoId && status && status.canRequest && !status.standalone ? await ask('page-info') : null;
  const page = info && info.page && typeof info.page.path === 'string' ? info.page.path : '';
  if (page) $('site').replaceChildren(el('span', { class: 'bp-site', text: t('triedSite', { site: shortPage(site + page) }) }));
  else if (info && (info.why === 'whole' || info.why === 'moved')) { $('pageWhy').textContent = t(info.why === 'moved' ? 'pageMoved' : 'pageWhole'); $('pageWhy').hidden = false; }
  setupAsk(t, status, site, targetUrl, videoId, !!page);
}

// A page's address for the child to read: one line at most.
const shortPage = (s) => ([...s].length > 60 ? [...s].slice(0, 59).join('') + '…' : s);

function sanitizeHost(h) {
  const v = String(h || '').toLowerCase();
  return /^[a-z0-9.-]{1,253}$/.test(v) && v.includes('.') ? v : '';
}

function setupAsk(t, status, site, targetUrl, videoId, page = false) {
  if (reason === 'bedtime') { $('ask').hidden = false; $('askBtn').hidden = true; $('bedAsk').hidden = false; return; }
  const paused = reason === 'paused' && !!(status && !status.standalone);
  const canAllow = ALLOWABLE.includes(reason) && !!site;
  if (!canAllow && !TIMED.includes(reason) && !paused && !videoId) return;
  $('ask').hidden = false;
  if (videoId) setupRequest(t, { kind: 'video', videoId }, targetUrl);
  else if (!paused && status && status.canRequest) setupRequest(t, canAllow ? { kind: 'site', domain: site, ...(page ? { page: true } : {}) } : { kind: 'time' }, targetUrl);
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
function setupRequest(t, what, targetUrl) {
  const form = $('req'), btn = $('reqBtn');
  form.hidden = false;
  if (what.page) { btn.dataset.i18n = 'askPage'; btn.textContent = t('askPage'); }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (btn.disabled || btn.hidden) return;
    btn.disabled = true;
    const r = await ask('request', { ...what, note: $('reqNote').value.slice(0, 140) });
    if (r && r.ok) {
      showMsg('reqMsg', t('reqAsked'));
      $('reqNote').disabled = true;
      if (what.kind === 'video') watchVideoRequest(what.videoId);
      followRequest(t, what, targetUrl);
      return;
    }
    btn.disabled = false;
    showMsg('reqMsg', t('reqFailed'), true);
  });
  // P2-416: first ask what happened to this exact request today, so a reload or a second visit shows the
  // answer and never sends the same request twice. An older agent answers nothing: the form stays as it was.
  ask('request-state', what).then((st) => {
    if (!st || !ANSWERS.includes(st.state) || $('reqNote').disabled) return;
    showRequestState(t, what, st);
    if (st.state === 'pending') followRequest(t, what, targetUrl);
    if (what.kind === 'video' && (st.state === 'pending' || st.state === 'approved')) watchVideoRequest(what.videoId);
  }, () => {});
}

// 'site' (P2-418): the child asked for one page and the parent opened the whole site instead.
const ANSWERS = ['pending', 'approved', 'expired', 'declined', 'revoked', 'site'];

// What the child reads for each answer. Waiting and "yes" are good news; "no" and an ended permission are
// said plainly, without the stop colour: nothing went wrong, and the PIN box above still works.
function showRequestState(t, what, st) {
  // P2-418: a page the parent allowed opens here at once (or the whole site, when the parent chose that).
  if (what.page && (st.state === 'approved' || st.state === 'site')) return goPage(t, what);
  const open = st.state === 'expired' || st.state === 'none';
  for (const node of [$('reqNote'), $('reqBtn'), $('req').querySelector('label')]) node.hidden = !open;
  if ($('pageWhy').textContent) $('pageWhy').hidden = !open;
  if (open) { $('reqNote').disabled = $('reqBtn').disabled = false; }
  if (st.state === 'none') return hide('reqMsg');
  const minutes = Math.max(1, Math.ceil((Number(st.remainingMs) || 0) / 60000));
  const key = st.state === 'approved' ? 'reqYesVideo'
    : st.state === 'pending' ? (what.kind === 'video' ? 'reqWaitingVideo' : 'reqWaiting')
    : st.state === 'declined' ? 'reqNo' : st.state === 'revoked' ? 'reqRevoked' : what.page ? 'pageEnded' : 'reqEnded';
  const p = $('reqMsg');
  p.textContent = t(key, { n: minutes });
  p.hidden = false;
  p.classList.remove('kg-bad');
  p.classList.toggle('kg-good', st.state === 'pending' || st.state === 'approved');
}

// While the tab is in view, look again every 10 seconds for 15 minutes, and at once when the child comes
// back to the tab. A site the parent allowed opens once; if it is still blocked, the child can ask again.
let following = false;
function followRequest(t, what, targetUrl) {
  if (following) return;
  following = true;
  const deadline = Date.now() + 15 * 60 * 1000;
  let busy = false, timer = 0;
  const stop = () => { following = false; clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  async function check() {
    if (Date.now() > deadline) return stop();
    if (busy || document.visibilityState !== 'visible') return;
    busy = true;
    try {
      const st = await ask('request-state', what);
      if (!st || st.state === 'pending' || (st.state !== 'none' && !ANSWERS.includes(st.state))) return;
      stop();
      if (st.state !== 'none' || what.page) return showRequestState(t, what, st);
      if (what.kind === 'site' && targetUrl && st.siteOpen === true) {
        showMsg('reqMsg', t('granted'));
        setTimeout(() => location.replace(targetUrl), 900);
      } else if (what.kind === 'video') {
        showRequestState(t, what, { state: 'expired' });
        hide('reqMsg');
      } else showRequestState(t, what, st);
    } catch { /* look again on the next round */ } finally { busy = false; }
  }
  timer = setInterval(check, 10000);
  document.addEventListener('visibilitychange', check);
}

// P2-418: open the page the parent allowed once. The background asks the agent again and checks today's rules
// (pause, bedtime, homework and time win), then lets this tab, and only this tab, open that one address.
let goingPage = false;
async function goPage(t, what) {
  if (goingPage) return;
  goingPage = true;
  let r = null;
  try { r = await ask('page-go', { domain: what.domain }); } finally { goingPage = false; }
  if (r && r.ok === true && typeof r.url === 'string' && /^https?:\/\//.test(r.url)) {
    showMsg('reqMsg', t('granted'));
    setTimeout(() => location.replace(r.url), 900);
    return;
  }
  if (r && LIFTING.includes(r.wait)) {
    location.replace('blocked.html?reason=' + encodeURIComponent(r.wait) + '&site=' + encodeURIComponent(what.domain));
    return;
  }
  if (r && r.ok === false) return; // an adult has the browser now
  if (r && r.state === 'cant') {
    for (const node of [$('reqNote'), $('reqBtn'), $('req').querySelector('label'), $('pageWhy')]) node.hidden = true;
    return showMsg('reqMsg', t('pageCant'));
  }
  if (r && typeof r.state === 'string' && r.state !== 'approved' && r.state !== 'site' && (r.state === 'none' || ANSWERS.includes(r.state))) {
    return showRequestState(t, what, r);
  }
  showMsg('reqMsg', t('pinOffline'), true);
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
      await attempt;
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

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const quiet = $('quietHelp'), panel = $('askPanel'), btn = $('askBtn');
  if (quiet?.open && (!panel || panel.hidden || quiet.contains(e.target))) {
    quiet.open = false;
    quiet.querySelector('summary')?.focus();
    return;
  }
  if (panel && !panel.hidden) {
    panel.hidden = true;
    btn?.setAttribute('aria-expanded', 'false');
    btn?.focus();
  }
});

main();
watchLift();
