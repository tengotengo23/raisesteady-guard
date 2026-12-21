// New tab: greeting, time left, safe search, age-based activities, bookmarks and curated videos.
import { loadI18n, applyI18n, fmtMinutes } from '../ui/i18n.js';
import { api, getStatus, bandBookmarks, bookmarkTiles, setMeter } from '../ui/page.js';
import { hostOf, inDomains } from '../background/domains.js';
import { setupLearning } from '../ui/learn.js';

const $ = (id) => document.getElementById(id);

function greeting(t) {
  const h = new Date().getHours();
  return t(h < 5 ? 'greetNight' : h < 12 ? 'greetMorning' : h < 18 ? 'greetDay' : h < 23 ? 'greetEvening' : 'greetNight');
}

function showTime(t, s) {
  $('finishTime').hidden = !s.finish?.until;
  if (s.finish?.until) $('finishTime').textContent = t('finishOn', {time:s.finish.time});
  const extra = s.extraMin || 0;
  const rows = [['browse', s.browseLeftSec, s.limits.browseMin], ['video', s.videoLeftSec, s.limits.videoMin]];
  for (const [k, left, min] of rows) {
    $(`${k}Left`).textContent = left == null ? t('noLimit') : left <= 0 ? t('usedUp') : t('leftFmt', { t: fmtMinutes(t, left) });
    setMeter($(`${k}Meter`), left, min == null ? null : min + extra);
  }
}

async function main() {
  const [t, learn] = await Promise.all([loadI18n('core'), loadI18n('learn')]);
  applyI18n(t);
  const updateLearning = setupLearning(learn);
  $('greet').textContent = greeting(t);
  let latest = 0, view;
  async function refresh() {
    const request = ++latest;
    const state = await getStatus();
    if (request !== latest) return;
    if (state) showTime(t, state);
    updateLearning(state);

    const stopped = !state || state.paused || state.bedtimeActive;
    $('hold').hidden = !state || !stopped;
    if (state && stopped) {
      $('hold').textContent = state.bedtimeActive ? t('r_bedtime_t')
        : state.pausedUntil ? t('r_paused_t', { until: state.pausedUntil }) : t('r_paused_b');
    }
    $('honestPlayback').hidden = !state?.showPlayback;
    const learningOnly = !!(state?.homework || state?.timeOver);
    $('search').hidden = stopped || learningOnly;
    const videos = !stopped && !learningOnly && !state.finish?.until && !state.videoOver && !state.youtubeBlocked && state.config.focusMode !== false;
    const ageBand = state?.config.ageBand;
    const key = [ageBand, stopped, learningOnly, videos, state?.libraryBlocked, state?.youtubeBlocked, state?.bibleAllowed].join('/');
    if (key === view?.key) return;
    const current = { key };
    view = current;
    // Remove previous recommendations before any asynchronous reads after a settings change.
    $('marks').hidden = $('vids').hidden = true;
    $('tiles').replaceChildren();
    $('videoGrid').replaceChildren();
    if (stopped) return;
    const blocked = [];
    if (state.libraryBlocked) blocked.push('raisesteady.com');
    if (state.youtubeBlocked) blocked.push('youtube.com', 'youtu.be');
    const marks = await bandBookmarks(ageBand, t.lang, 12, { learningOnly });
    if (current !== view) return;
    const list = marks.filter(b => !inDomains(hostOf(b.url), blocked));
    if (list.length) { $('tiles').replaceChildren(bookmarkTiles(list, t)); $('marks').hidden = false; }

    if (!videos) return;
    try {
      const { renderVideoGrid } = await import('../ui/video-grid.js');
      if (current !== view) return;
      const grid = document.createElement('div');
      await renderVideoGrid(grid, { ageBand, lang: t.lang, limit: 8 });
      if (current !== view || !grid.childElementCount) return;
      $('videoGrid').replaceChildren(...grid.childNodes);
      $('vids').hidden = false;
    } catch { /* Videos are optional. The page works without them. */ }
  }
  api.runtime.onMessage.addListener(msg => {
    if (msg?.type === 'kg:core:config-changed' || msg?.type === 'kg:page:rules') refresh();
  });
  $('rotateVideos').addEventListener('click', async () => {
    $('rotateVideos').disabled = true;
    view = null;
    try { await refresh(); } finally { $('rotateVideos').disabled = false; }
  });
  setInterval(refresh, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  await refresh();
}

main();
