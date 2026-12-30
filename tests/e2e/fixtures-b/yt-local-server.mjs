// Deterministic local HTTPS fixture server for YouTube desktop and m.youtube.com e2e checks.
// Serves local home, channel (with operable tabs and optional delayed/replaced DOM), search results
// (dynamically aware of ext/data/videos.json & channels.json without pinning removed channels),
// feeds, playlists, and playable watch pages with ad/endscreen/autoplay innertube metadata.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join } from 'node:path';

const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function loadCatalog(extDir) {
  const byVid = new Map();
  const byChan = new Map();
  try {
    const channels = JSON.parse(readFileSync(join(extDir, 'data', 'channels.json'), 'utf8')).channels || [];
    for (const c of channels) byChan.set(c.id, c);
    const vids = JSON.parse(readFileSync(join(extDir, 'data', 'videos.json'), 'utf8')).channels || {};
    for (const [cid, rows] of Object.entries(vids)) {
      if (!Array.isArray(rows)) continue;
      for (const v of rows) if (v?.id) byVid.set(v.id, { ...v, channelId: cid, handle: byChan.get(cid)?.handle || '' });
    }
    const vals = JSON.parse(readFileSync(join(extDir, 'data', 'values-videos.json'), 'utf8')).videos || [];
    for (const v of vals) if (v?.id && !byVid.has(v.id)) byVid.set(v.id, v);
  } catch { /* fallback if ext/data unavailable */ }
  return { byVid, byChan };
}

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

function silentWav() {
  // 25 seconds of 8 kHz mono PCM silence so currentTime advances smoothly past 2s in headless Chrome.
  const n = 8000 * 25;
  const buf = Buffer.alloc(44 + n, 128);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(n + 36, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt32LE(65537, 20);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt32LE(524289, 32);
  buf.write('data', 36);
  buf.writeUInt32LE(n, 40);
  return buf;
}
const WAV_BYTES = silentWav();

export async function startLocalYouTube({ extDir, keyPem, certPem, delayMs = 0 }) {
  const { byVid, byChan } = loadCatalog(extDir);

  const shell = ({ title = 'YouTube', mobile = false, bodyHtml = '', headScript = '', margin = 56 }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { margin: 0; font-family: Roboto, Arial, sans-serif; font-size: 14px; background: #fff; color: #0f0f0f; }
  #masthead-container { position: fixed; top: 0; left: 0; right: 0; height: 56px; z-index: 2000; background: #fff; border-bottom: 1px solid #eee; }
  ytd-masthead { display: flex; align-items: center; height: 56px; padding: 0 16px; gap: 12px; }
  ytd-masthead #start, ytd-masthead #end { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; }
  ytd-masthead #center { flex: 0 1 680px; display: flex; align-items: center; gap: 8px; margin: 0 auto; }
  yt-searchbox { flex: 1; display: flex; }
  yt-searchbox input { flex: 1; height: 40px; padding: 0 14px; font-size: 16px; border: 1px solid #ccc; border-radius: 20px; }
  #voice-search-button { width: 40px; height: 40px; }
  #search-button-narrow { display: none; }
  @media (max-width: 656px) { ytd-masthead #center { display: none; } #search-button-narrow { display: inline-block; } }
  .ytSearchboxComponentSuggestionsContainer { position: fixed; top: 52px; left: 30%; width: 40%; height: 120px; background: #fff; border: 1px solid #ccc; z-index: 2100; }
  #frosted-glass { position: fixed; top: 56px; left: 0; right: 0; height: 48px; z-index: 1900; background: #fafafa; }
  ytd-page-manager { display: block; margin-top: ${margin}px; }
  ytd-browse, ytd-search, ytd-watch-flexy, ytd-rich-grid-renderer, ytd-video-renderer, ytd-grid-video-renderer,
  ytd-two-column-browse-results-renderer, ytd-section-list-renderer, ytd-item-section-renderer,
  ytm-browse, ytm-search, ytm-watch, ytm-rich-grid-renderer, ytm-item-section-renderer { display: block; }
  .feed-item, .video-card { min-height: 120px; margin: 8px 0; padding: 12px; background: #f3f3f3; border-radius: 8px; }
  yt-tab-shape { display: inline-block; padding: 10px 16px; cursor: pointer; font-weight: 600; border-bottom: 2px solid transparent; }
  #movie_player { position: relative; width: 640px; max-width: 100%; height: 360px; background: #000; }
  #movie_player video { width: 100%; height: 100%; display: block; }
  #movie_player:fullscreen { width: 100vw !important; height: 100vh !important; }
  #movie_player:fullscreen video { width: 100% !important; height: 100% !important; }
  .ytp-fullscreen-grid { width: 200px; height: 120px; background: rgba(0,0,0,.6); color: #fff; }
  .ytp-autonav-toggle-button { display: inline-block; width: 32px; height: 20px; }
  ytm-mobile-topbar-renderer { position: fixed; top: 0; left: 0; right: 0; height: 48px; background: #fff; z-index: 2000; display: flex; align-items: center; padding: 0 12px; }
  ytm-pivot-bar-renderer { position: fixed; bottom: 0; left: 0; right: 0; height: 48px; background: #fff; display: flex; justify-content: space-around; align-items: center; }
  ytm-pivot-bar-item-renderer { display: inline-flex; padding: 8px 12px; }
</style>
${headScript}
</head>
<body>
${mobile ? `
<ytm-app>
  <ytm-mobile-topbar-renderer><div class="mobile-topbar-header-content"><a id="m-logo" href="/">YouTube</a><button class="icon-button topbar-button-search-button" aria-label="Search">S</button></div></ytm-mobile-topbar-renderer>
  <div style="padding-top:48px">${bodyHtml}</div>
  <ytm-pivot-bar-renderer>
    <ytm-pivot-bar-item-renderer><div class="pivot-home">Home</div></ytm-pivot-bar-item-renderer>
    <ytm-pivot-bar-item-renderer><div class="pivot-shorts">Shorts</div></ytm-pivot-bar-item-renderer>
    <ytm-pivot-bar-item-renderer><div class="pivot-subs">Subscriptions</div></ytm-pivot-bar-item-renderer>
  </ytm-pivot-bar-renderer>
</ytm-app>` : `
<ytd-app>
  <div id="masthead-container"><ytd-masthead>
    <div id="start"><ytd-topbar-logo-renderer><a id="logo" href="/">YouTube</a></ytd-topbar-logo-renderer></div>
    <div id="center">
      <yt-searchbox role="search" class="ytSearchboxComponentHost"><input id="yt-own-search" name="search_query" placeholder="Search"></yt-searchbox>
      <button id="voice-search-button" aria-label="Search with your voice">mic</button>
    </div>
    <div id="end"><button id="search-button-narrow" aria-label="Search">s</button></div>
  </ytd-masthead></div>
  <div class="ytSearchboxComponentSuggestionsContainer" role="listbox">suggestion</div>
  <div id="frosted-glass"><ytd-feed-filter-chip-bar-renderer>All</ytd-feed-filter-chip-bar-renderer></div>
  <nav id="guide">
    <ytd-guide-entry-renderer><a title="Home" href="/">Home</a></ytd-guide-entry-renderer>
    <ytd-guide-entry-renderer><a title="Shorts" href="/shorts">Shorts</a></ytd-guide-entry-renderer>
    <ytd-guide-entry-renderer><a title="Subscriptions" href="/feed/subscriptions">Subscriptions</a></ytd-guide-entry-renderer>
  </nav>
  <ytd-page-manager>${bodyHtml}</ytd-page-manager>
</ytd-app>`}
<script>
(() => {
  const logo = document.querySelector('#logo, #m-logo');
  if (logo) logo.addEventListener('click', (e) => {
    e.preventDefault();
    history.pushState({}, '', '/');
    const watch = document.querySelector('ytd-watch-flexy');
    if (watch) watch.setAttribute('hidden', '');
    let br = document.querySelector('ytd-page-manager > ytd-browse[page-subtype="home"]');
    if (!br) {
      br = document.createElement('ytd-browse');
      br.setAttribute('page-subtype', 'home');
      br.innerHTML = '<ytd-rich-grid-renderer><ytd-rich-item-renderer class="feed-item">Home feed</ytd-rich-item-renderer></ytd-rich-grid-renderer>';
      document.querySelector('ytd-page-manager')?.appendChild(br);
    }
    br.removeAttribute('hidden');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
})();
</script>
</body>
</html>`;

  const videoCard = (id, title, chHref, chName) =>
    `<ytd-video-renderer class="video-card"><a id="video-title" href="/watch?v=${esc(id)}" title="${esc(title)}">${esc(title)}</a><ytd-channel-name><a href="${esc(chHref)}">${esc(chName)}</a></ytd-channel-name></ytd-video-renderer>`;

  const gridCard = (id, title, chHref, chName) =>
    `<ytd-grid-video-renderer class="video-card"><a id="video-title" href="/watch?v=${esc(id)}" title="${esc(title)}">${esc(title)}</a><ytd-channel-name><a href="${esc(chHref)}">${esc(chName)}</a></ytd-channel-name></ytd-grid-video-renderer>`;

  const homeBody = (mobile) => mobile
    ? `<ytm-browse page-subtype="home"><ytm-rich-grid-renderer><ytm-rich-item-renderer class="feed-item">Mobile home item</ytm-rich-item-renderer></ytm-rich-grid-renderer></ytm-browse>`
    : `<ytd-browse page-subtype="home"><ytd-rich-grid-renderer><ytd-rich-item-renderer class="feed-item">Desktop home item 1</ytd-rich-item-renderer><ytd-rich-item-renderer class="feed-item">Desktop home item 2</ytd-rich-item-renderer></ytd-rich-grid-renderer></ytd-browse>`;

  const subsBody = (mobile) => mobile
    ? `<ytm-browse page-subtype="subscriptions"><ytm-rich-grid-renderer><ytm-rich-item-renderer class="feed-item">Sub item</ytm-rich-item-renderer></ytm-rich-grid-renderer></ytm-browse>`
    : `<ytd-browse page-subtype="subscriptions"><ytd-rich-grid-renderer><ytd-rich-item-renderer class="feed-item">Sub 1</ytd-rich-item-renderer></ytd-rich-grid-renderer></ytd-browse>`;

  const listBody = (subtype, mobile) => mobile
    ? `<ytm-browse page-subtype="${esc(subtype)}"><div class="feed-item">Mobile ${esc(subtype)} item</div></ytm-browse>`
    : `<ytd-browse page-subtype="${esc(subtype)}"><div id="contents"><div class="feed-item">${esc(subtype)} item</div></div></ytd-browse>`;

  function channelBody(pathname, searchParams, mobile) {
    const base = pathname.replace(/\/(featured|videos|shorts|playlists)\/?$/i, '');
    const isVideos = /\/videos\/?$/i.test(pathname);
    const delayHeader = searchParams.get('delayHeader') === '1';
    const replaceDom = searchParams.get('replaceDom') === '1';
    const videosGrid = `<ytd-two-column-browse-results-renderer><div id="primary">${gridCard('C1vids00001', 'Channel Video 1', base, 'Channel')}${gridCard('C1vids00002', 'Channel Video 2', base, 'Channel')}</div></ytd-two-column-browse-results-renderer>`;
    const homeGrid = `<ytd-two-column-browse-results-renderer><div id="primary"><ytd-rich-item-renderer class="feed-item">Featured grid</ytd-rich-item-renderer><a href="/shorts/r65hiAj3k94">Channel Short</a></div></ytd-two-column-browse-results-renderer>`;
    const headerHtml = `<div id="page-header-portal-channels"></div><div id="header"><h1>Channel</h1><div role="tablist"><yt-tab-shape tab-title="Home" data-tab="home">Home</yt-tab-shape><yt-tab-shape tab-title="Videos" data-tab="videos">Videos</yt-tab-shape><yt-tab-shape tab-title="Shorts" data-tab="shorts">Shorts</yt-tab-shape><yt-tab-shape tab-title="Playlists" data-tab="playlists">Playlists</yt-tab-shape></div></div>`;
    if (mobile) {
      return `<ytm-browse page-subtype="channels"><div id="header"><h2>Mobile Channel</h2><div role="tablist"><a href="${esc(base)}">Home</a><a href="${esc(base)}/videos">Videos</a><a href="${esc(base)}/shorts">Shorts</a></div></div><ytm-section-list-renderer><div class="feed-item">${isVideos ? 'Mobile channel videos' : 'Mobile channel home'}</div></ytm-section-list-renderer></ytm-browse>`;
    }
    const tabScript = `<script>
(() => {
  const base = ${JSON.stringify(base)};
  function wireTabs() {
    const browse = document.querySelector('ytd-browse[page-subtype="channels"]');
    if (!browse) return;
    for (const tab of browse.querySelectorAll('yt-tab-shape')) {
      if (tab.dataset.wired) continue;
      tab.dataset.wired = '1';
      tab.addEventListener('click', () => {
        const k = tab.dataset.tab;
        const nextUrl = k === 'home' ? base : base + '/' + k;
        document.dispatchEvent(new Event('yt-navigate-start'));
        history.pushState({}, '', nextUrl);
        let two = browse.querySelector('ytd-two-column-browse-results-renderer');
        if (!two) { two = document.createElement('ytd-two-column-browse-results-renderer'); browse.appendChild(two); }
        two.innerHTML = k === 'videos'
          ? '<div id="primary"><ytd-grid-video-renderer class="video-card"><a id="video-title" href="/watch?v=C1vids00001">Channel Video 1</a></ytd-grid-video-renderer></div>'
          : '<div id="primary"><ytd-rich-item-renderer class="feed-item">Featured grid</ytd-rich-item-renderer></div>';
        document.dispatchEvent(new Event('yt-navigate-finish'));
      });
    }
  }
  const browse = document.querySelector('ytd-browse[page-subtype="channels"]');
  if (${JSON.stringify(delayHeader)}) {
    setTimeout(() => {
      browse.insertAdjacentHTML('afterbegin', ${JSON.stringify(headerHtml)});
      wireTabs();
      document.dispatchEvent(new Event('yt-page-data-updated'));
    }, 350);
  } else {
    wireTabs();
  }
  if (${JSON.stringify(replaceDom)}) {
    setTimeout(() => {
      browse.innerHTML = ${JSON.stringify(headerHtml + homeGrid)};
      wireTabs();
      document.dispatchEvent(new Event('yt-navigate-finish'));
    }, 450);
  }
})();
</script>`;
    return `<ytd-browse page-subtype="channels">${delayHeader ? '' : headerHtml}${isVideos ? videosGrid : homeGrid}</ytd-browse>${tabScript}`;
  }

  function resultsBody(q, mobile) {
    const query = String(q || '').trim();
    const m = /^[\w-]{11}$/.test(query) ? byVid.get(query) : null;
    let cards = '';
    if (m) {
      const chHref = m.handle ? `/${m.handle}` : `/channel/${m.channelId}`;
      cards = videoCard(m.id, m.title || 'Screened upload', chHref, m.channel || 'Approved Channel')
        + videoCard('zzzzzzzzzz9', 'Unscreened result', '/@otherchannel', 'Other');
    } else if (/shaun/i.test(query)) {
      cards = videoCard('zzzzzzzzzz1', 'Sheep clips', '/@farmclips', 'Farm Clips')
        + videoCard('zzzzzzzzzz2', 'Farm song', '/@songsforkids', 'Songs');
    } else {
      cards = videoCard('volc0000001', 'How Volcanoes Form', '/@science', 'Science')
        + videoCard('volc0000002', 'Volcano Science Demo', '/@science', 'Science')
        + videoCard('volc0000003', 'Shield Volcanoes Explained', '/@geology', 'Geology')
        + videoCard('volc0000004', 'Magma and Lava Basics', '/@geology', 'Geology')
        + `<ytd-reel-shelf-renderer><a href="/shorts/r65hiAj3k94">Short volcano</a></ytd-reel-shelf-renderer>`
        + `<ytd-video-renderer class="video-card"><a id="video-title" href="/shorts/r65hiAj3k94">Volcano Short link</a></ytd-video-renderer>`;
    }
    if (mobile) {
      return `<ytm-search><ytm-item-section-renderer><ytm-video-with-context-renderer><a href="/watch?v=volc0000001">Mobile result</a></ytm-video-with-context-renderer></ytm-item-section-renderer></ytm-search>`;
    }
    return `<ytd-search><ytd-section-list-renderer><div id="contents"><ytd-item-section-renderer><div id="contents">${cards}</div></ytd-item-section-renderer></div></ytd-section-list-renderer></ytd-search>`;
  }

  function watchParts(vid, mobile) {
    const known = byVid.get(vid);
    const channelId = known ? known.channelId : 'UCSMOQeBJ2RAnuFungnQOxLg';
    const title = known ? known.title : 'Big Buck Bunny 60fps';
    const pr = {
      responseContext: { serviceTrackingParams: [] },
      playabilityStatus: { status: 'OK' },
      videoDetails: { videoId: vid, title, channelId, author: known?.channel || 'Blender' },
      adPlacements: [{ adPlacementRenderer: {} }],
      playerAds: [{}],
      adSlots: [{}],
      endscreen: { endscreenRenderer: { elements: [] } },
    };
    const initData = {
      responseContext: { serviceTrackingParams: [] },
      contents: { twoColumnWatchNextResults: { autoplay: { autoplay: {} }, secondaryResults: { secondaryResults: { results: [] } } } },
      playerOverlays: { playerOverlayRenderer: { autoplay: {}, endScreen: {} } },
    };
    const headScript = `<script>
window.ytInitialPlayerResponse = ${JSON.stringify(pr)};
window.ytInitialData = ${JSON.stringify(initData)};
</script>`;
    const playerHtml = `<div id="movie_player" class="html5-video-player">
  <video class="html5-main-video" src="/fixture-silent.wav" muted autoplay loop playsinline></video>
  <button class="ytp-fullscreen-button" type="button">FS</button>
  <button class="ytp-autonav-toggle-button" type="button" aria-checked="true">Auto</button>
  <div class="ytp-fullscreen-grid">Fullscreen grid</div>
  <div class="html5-endscreen">Endscreen wall</div>
</div>
<script>
(() => {
  const mp = document.getElementById('movie_player');
  const fsBtn = mp.querySelector('.ytp-fullscreen-button');
  const autoBtn = mp.querySelector('.ytp-autonav-toggle-button');
  autoBtn.addEventListener('click', () => {
    const on = autoBtn.getAttribute('aria-checked') === 'true';
    autoBtn.setAttribute('aria-checked', on ? 'false' : 'true');
  });
  const toggleFs = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else mp.requestFullscreen?.().catch(() => {});
  };
  fsBtn.addEventListener('click', toggleFs);
  document.addEventListener('keydown', (e) => { if (e.key === 'f' || e.key === 'F') toggleFs(); });
})();
</script>`;
    const bodyHtml = mobile
      ? `<ytm-watch>${playerHtml}<ytm-slim-video-metadata-section-renderer><h2>${esc(title)}</h2></ytm-slim-video-metadata-section-renderer><ytm-comments-entry-point-header-renderer>Comments</ytm-comments-entry-point-header-renderer><ytm-item-section-renderer section-identifier="related-items"><div class="feed-item">Related</div></ytm-item-section-renderer></ytm-watch>`
      : `<ytd-watch-flexy video-id="${esc(vid)}"><div id="primary">${playerHtml}<ytd-watch-metadata><h1>${esc(title)}</h1><ytd-video-owner-renderer><a href="/channel/${esc(channelId)}">${esc(known?.channel || 'Blender')}</a></ytd-video-owner-renderer></ytd-watch-metadata><ytd-comments id="comments">Comments block</ytd-comments></div><div id="secondary"><div id="secondary-inner"><div id="related"><div class="feed-item">Related item</div></div></div></div></ytd-watch-flexy>`;
    return { headScript, bodyHtml, title: `${title} - YouTube` };
  }

  const server = createServer((req, res) => {
    const send = () => {
      const host = String(req.headers.host || '').split(':')[0];
      const u = new URL(req.url, `https://${host}`);
      if (host === 'i.ytimg.com') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG_1X1); }
      if (u.pathname === '/fixture-silent.wav') { res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': String(WAV_BYTES.length) }); return res.end(WAV_BYTES); }
      if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
      const mobile = host === 'm.youtube.com';
      const p = u.pathname;
      if (p === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(shell({ title: 'YouTube', mobile, bodyHtml: homeBody(mobile) })); }
      if (p === '/results') {
        const q = u.searchParams.get('search_query') || '';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(shell({ title: `${q} - YouTube`, mobile, bodyHtml: resultsBody(q, mobile) }));
      }
      if (p === '/watch') {
        const vid = u.searchParams.get('v') || 'aqz-KE-bpKQ';
        const wp = watchParts(vid, mobile);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(shell({ title: wp.title, mobile, headScript: wp.headScript, bodyHtml: wp.bodyHtml }));
      }
      if (p === '/feed/subscriptions') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(shell({ title: 'Subscriptions - YouTube', mobile, bodyHtml: subsBody(mobile) })); }
      if (p === '/feed/history') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(shell({ title: 'History - YouTube', mobile, bodyHtml: listBody('history', mobile) })); }
      if (p === '/playlist') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(shell({ title: 'Playlist - YouTube', mobile, bodyHtml: listBody('playlist', mobile) })); }
      if (/^\/(?:@[^/]+|channel\/[\w-]+|c\/[^/]+|user\/[^/]+)/.test(p)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(shell({ title: 'Channel - YouTube', mobile, bodyHtml: channelBody(p, u.searchParams, mobile) }));
      }
      if (p.startsWith('/shorts')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(shell({ title: 'Shorts - YouTube', mobile, bodyHtml: '<div>Shorts fallback</div>' })); }
      res.writeHead(404);
      res.end('not found');
    };
    if (delayMs > 0) setTimeout(send, delayMs);
    else send();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const tls = createHttpsServer({ key: keyPem, cert: certPem }, (req, res) => server.emit('request', req, res));
  await new Promise((r) => tls.listen(0, '127.0.0.1', r));
  return {
    port: tls.address().port,
    close: () => { try { tls.close(); } catch {} try { server.close(); } catch {} },
  };
}
