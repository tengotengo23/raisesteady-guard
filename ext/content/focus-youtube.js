// Focus mode on YouTube. Runs at document_start on youtube.com and m.youtube.com and follows
// YouTube's single-page navigation. With focus mode on:
//  - the home page (and trending/explore/gaming) shows only a large search box and the curated videos;
//  - Shorts are hidden and direct Shorts addresses blocked even with focus mode off (class kg-ns).
//  - the watch page shows a finite, rotating side column in place of the related videos, no end-screen suggestions, autoplay off, and under 13 no comments;
//  - band youtubeMode "curated" (3-5): search results show only the curated channels, with one plain line saying so.
// Hiding is CSS first (injected now, before YouTube paints), then our panel. Our notes sit in the page flow,
// under the thing they belong to; nothing is drawn on top of YouTube's text.
// P2-161: where our search box shows, YouTube's own search (masthead box, voice button, suggestions, the
// narrow-window search button) is hidden and "/" focuses ours; our panel never sits under the fixed masthead.
// The topic filter (content/topics.js, switch in kg.topics) checks our searches, result titles and watch titles.
// Settings come from storage.local kg.b.focus (written by background/videos.js); strings and videos by message.
(() => {
  'use strict';
  // ---- pure part (unit-tested in node through globalThis.__kgFocusYt when there is no document) ----
  // Page kinds: 'feed' = endless grid replaced by our panel (search box + curated videos);
  // 'chome' = channel home: header and tabs stay, the home sections are hidden, our search box sits under the tabs;
  // 'above' = lists the child chose (history, library, playlists): kept, with our search box above them.
  const FEED_PATHS = [/^\/$/, /^\/feed\/(trending|explore|subscriptions)\/?$/, /^\/gaming\/?$/];
  const CHANNEL_HOME = /^\/(?:@[^/]+|channel\/[\w-]+|c\/[^/]+|user\/[^/]+)(?:\/featured)?\/?$/;
  const ABOVE_PATHS = [/^\/feed\/(history|library|you|playlists)\/?$/, /^\/playlist\/?$/];
  function pageKind(path) {
    const p = String(path || '/');
    if (FEED_PATHS.some((r) => r.test(p))) return 'feed';
    if (CHANNEL_HOME.test(p)) return 'chome';
    if (ABOVE_PATHS.some((r) => r.test(p))) return 'above';
    return null;
  }
  const channelKey = (href) => {
    const m = /^(?:https?:\/\/[^/]+)?\/(?:@([^/?#]+)|channel\/([\w-]+))/.exec(href || '');
    if (!m) return null;
    try { return decodeURIComponent(m[1] || m[2]).toLowerCase(); } catch { return null; }
  };
  /**
   * 3-5 watch page: is this video's channel curated? 'ok', 'block' or 'wait'.
   * dataCh = channel id from YouTube's player data for this video id (MAIN world, data-kg-vc), or null;
   * domKeys = channel handles/ids from the owner link, only when the page shows this video id.
   * Unknown after waitMs: 'block' (fail closed for the youngest).
   */
  function curatedVerdict({ curated, dataCh, domKeys = [], elapsedMs = 0, waitMs = 10000 }) {
    const keys = [dataCh, ...domKeys].filter(Boolean).map((k) => String(k).toLowerCase());
    if (keys.some((k) => curated.has(k))) return 'ok';
    if (dataCh) return 'block';
    if (domKeys.length && elapsedMs > 1500) return 'block';
    return elapsedMs > waitMs ? 'block' : 'wait';
  }
  /**
   * P2-367 (review M2): the 3-5 pages with the background's screened list (screenedOnly). A search result shows only
   * when its channel is picked and the video passed the screen; a watch page plays only a video that passed.
   * allowed, blocked: Sets of video ids. byChannel(): the channel verdict, used only without a screened list.
   */
  function curatedItemOk({ channelOk, shorts = false, vid = '', allowed, blocked, screenedOnly = false }) {
    if (!channelOk || shorts || (vid && blocked && blocked.has(vid))) return false;
    return screenedOnly ? !!(vid && allowed && allowed.has(vid)) : true;
  }
  function curatedWatchVerdict({ vid, allowed, blocked, screenedOnly = false, byChannel }) {
    if (blocked && blocked.has(vid)) return 'block';
    if (allowed && allowed.has(vid)) return 'ok';
    return screenedOnly ? 'block' : byChannel();
  }
  function relatedIds(links, current) {
    const ids = new Set();
    for (const link of links) {
      try {
        const u = new URL(link.getAttribute('href'), 'https://www.youtube.com');
        if (!['https://www.youtube.com','https://m.youtube.com','https://youtube.com'].includes(u.origin) ||
            u.pathname !== '/watch' || u.searchParams.has('list') || u.searchParams.getAll('v').length !== 1) continue;
        const id = u.searchParams.get('v');
        if (id !== current && /^[\w-]{11}$/.test(id || '')) ids.add(id);
        if (ids.size >= 36) break;
      } catch { /* malformed card */ }
    }
    return [...ids];
  }
  // Some watch pages defer rendering hidden recommendations. Read only the matching
  // watch page's related shelf. Channel hints affect request order, never eligibility.
  function relatedCards(links, scripts, current) {
    const ids = new Set(relatedIds(links,current)), hints = {};
    const add = (id, hint) => {
      if (!/^[\w-]{11}$/.test(id || '') || id === current || (!ids.has(id) && ids.size >= 36)) return;
      ids.add(id);
      if (/^(?:UC[\w-]{22}|@[\w.-]{1,80})$/.test(hint || '')) hints[id] = hint;
    };
    for (const link of links) {
      const card = link.closest?.('yt-lockup-view-model, ytd-compact-video-renderer, ytm-compact-video-renderer, ytm-video-with-context-renderer');
      const href = card?.querySelector('a[href^="/@"], a[href^="/channel/"]')?.getAttribute('href');
      if (href) add(relatedIds([link],current)[0],href.replace(/^\/(?:channel\/)?/,'').split('/')[0]);
    }
    for (const script of scripts) {
      const text = script.textContent || '';
      if (text.length > 5000000 || !/^\s*(?:var\s+)?ytInitialData\s*=/.test(text)) continue;
      try {
        const page = JSON.parse(text.slice(text.indexOf('=')+1).trim().replace(/;$/,''));
        if (page.currentVideoEndpoint?.watchEndpoint?.videoId !== current) continue;
        const shelf = page.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results;
        const walk = row => {
          if (!row || typeof row !== 'object') return;
          const item = row.lockupViewModel || row.compactVideoRenderer;
          if (item) {
            if (item.contentType && item.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return;
            const data = JSON.stringify(item);
            if (!data.includes('"/shorts/')) add(item.contentId || item.videoId,
              /"(?:browseId|videoOwnerChannelId)":"(UC[\w-]{22})"/.exec(data)?.[1] ||
              /"\/(@[\w.-]+)"/.exec(data)?.[1]);
          } else if (!row.adSlotRenderer && !row.reelShelfRenderer) Object.values(row).forEach(walk);
        };
        walk(shelf);
        break;
      } catch { /* stale or unsupported page data: keep ordinary watch links only */ }
    }
    return { candidates:[...ids], hints };
  }
  function singleWatchVid(search = '') {
    try {
      const q = String(search || '').replace(/^\?/, '');
      if (!q) return '';
      const ids = [];
      for (const part of q.split('&')) {
        if (!part) continue;
        const eq = part.indexOf('=');
        const k = decodeURIComponent((eq >= 0 ? part.slice(0, eq) : part).replace(/\+/g, ' '));
        if (k === 'v') ids.push(decodeURIComponent((eq >= 0 ? part.slice(eq + 1) : '').replace(/\+/g, ' ')));
      }
      return ids.length === 1 && /^[\w-]{11}$/.test(ids[0]) ? ids[0] : '';
    } catch { return ''; }
  }
  function shortsTarget(u) {
    let path = u.pathname;
    try { path = decodeURIComponent(path); } catch { /* use the browser path */ }
    if (/^\/+shorts(?:\/|$)/i.test(path)) return { kind: 'video' };
    const c = /^(\/(?:@[^/]+|channel\/[\w-]+|c\/[^/]+|user\/[^/]+))\/shorts(?:\/|$)/i.exec(u.pathname);
    if (c) return { kind: 'tab', url: `${c[1]}/videos` };
    return null;
  }
  const FEED_CHILD = /^(?:YTD-SECTION-LIST-RENDERER|YTD-RICH-GRID-RENDERER|YTD-TWO-COLUMN-BROWSE-RESULTS-RENDERER|YTM-SECTION-LIST-RENDERER|YTM-RICH-GRID-RENDERER|YTD-CONTINUATION-ITEM-RENDERER|YTD-SPINNER)$/i;
  const HEADER_TAG = /^(?:YT-PAGE-HEADER-RENDERER|YTD-C4-TABBED-HEADER-RENDERER|YTD-CAROUSEL-HEADER-RENDERER|YTD-TOPIC-CHANNEL-DETAILS-RENDERER|YTD-INTERACTIVE-TABBED-HEADER-RENDERER|YTD-TABBED-PAGE-HEADER-RENDERER)$/i;
  function isHiddenEl(c) {
    if (!c) return true;
    if (c.hidden) return true;
    if (typeof c.hasAttribute === 'function' && c.hasAttribute('hidden')) return true;
    if (typeof c.getAttribute === 'function' && c.getAttribute('aria-hidden') === 'true') return true;
    return false;
  }
  function pickChannelHeader(children, { elapsedMs = 0, waitMs = 1200 } = {}) {
    const list = [];
    for (const c of children || []) {
      if (!c) continue;
      const id = String(c.id || '');
      const tag = String(c.tagName || '').toUpperCase();
      if (id === 'kg-yt-home' || id === 'page-header-portal-channels' || FEED_CHILD.test(tag)) continue;
      if (id === 'header' || /^(?:channel-header|page-header|header-container)$/i.test(id) || HEADER_TAG.test(tag) || /(?:^|-)header(?:-|$)/i.test(tag)) {
        list.push(c);
      }
    }
    const header = list.find((c) => !isHiddenEl(c)) || null;
    if (header) return { status: 'found', header, duplicates: list.filter((c) => c !== header) };
    return { status: elapsedMs >= waitMs ? 'fallback' : 'wait', header: null, duplicates: list };
  }
  if (typeof document === 'undefined') { globalThis.__kgFocusYt = { relatedCards, relatedIds, pageKind, channelKey, curatedVerdict, curatedItemOk, curatedWatchVerdict, shortsTarget, singleWatchVid, pickChannelHeader }; return; }

  const de = document.documentElement;
  if (!de || de.hasAttribute('data-kg-yt')) return;
  de.setAttribute('data-kg-yt', '');
  const api = globalThis.browser ?? globalThis.chrome;
  const MOBILE = /^m\./.test(location.hostname);
  const HOST_ID = 'kg-yt-home', NOTE_ID = 'kg-yt-note', COM_ID = 'kg-yt-com', SIDE_ID = 'kg-yt-side';
  const ID_RE = /^[\w-]{11}$/;
  const EN = {
    ytSearchLabel: 'Search YouTube', ytSearchPlaceholder: 'Search for a video', ytSearchBtn: 'Search',
    ytCuratedNote: 'Search shows videos only from the channels picked for your age.', ytCuratedNone: 'No videos from the picked channels match this search. Try another word.',
    ytVideosTitle: 'Videos for you', ytVideosFrom: 'Explore how things work, make something or try a new idea.', ytCommentsOff: 'Comments are switched off.', ytSideTitle: 'More videos for you', ytAfter: 'What could you explore next?', ytRefresh: 'Show different videos',
    gridLabel: 'Videos picked for you', cardLabel: '{title}, from {channel}', gridEmpty: 'There are no videos to show right now.', gridLesson: 'Try a lesson',
    gridOffline: "The videos need the internet. They'll come back when you're online.", gridSaved: 'Showing saved videos.',
    ytChannelFallback: 'Search or pick a place to continue:', ytChannelVideos: 'Videos on this channel', ytHome: 'YouTube home',
  };

  // Optimistic until storage answers: focus on, so the feed never flashes.
  let st = { focusMode: true, ageBand: null, youtubeMode: 'focus', kids: true, lang: 'en' };
  let known = false, strings = null, curated = null, curatedVids = new Set(), curatedBlocked = new Set(), curatedOnly = false, lastUrl = '', vidsFor = '';
  let curatedEpoch = 0, curatedLoading = null, videoReq = 0, stringsReq = 0;
  const t = (k, vars = {}) => String((strings && strings[k]) || EN[k] || k).replace(/\{(\w+)\}/g, (m, x) => (vars[x] != null ? String(vars[x]) : m));
  const ask = (msg) => api.runtime.sendMessage(msg).catch(() => null);

  // ---- topic filter (P2-161): switch and words from storage.local kg.topics (written by the background) ----
  let topics = null, topicsAllowYt = false;
  const loadTopics = (v) => {
    try {
      topics = v && v.on && v.data && globalThis.KGTopics ? globalThis.KGTopics.create(v.data, { cats: v.cats }) : null;
      topicsAllowYt = !!(v && Array.isArray(v.allow) && v.allow.some((d) => d === 'youtube.com' || /\.youtube\.com$/.test(String(d))));
    } catch { topics = null; }
  };
  // The kind of the last hit ('topic' or 'values', P2-175) picks the block page's wording.
  let topicKind = 'topic';
  const topicHit = (text) => {
    if (!topics || topicsAllowYt || !text) return false;
    const m = topics.matchTitle(text);
    if (m.hit) topicKind = m.kind === 'values' || m.kind === 'family' ? m.kind : 'topic';
    return m.hit;
  };
  /** Guard closes a search itself: the background first hears which one, so that a search for help gets the emergency
   *  guidance instead of "not for your age" (P2-418). It never waits longer than a second. */
  const closeSearch = async (q) => { await Promise.race([ask({ type: 'kg:core:topic-search', q }), new Promise((r) => setTimeout(r, 1000))]); toTopicPage(); };
  const toTopicPage = () => location.replace(api.runtime.getURL(`pages/blocked.html?reason=topic${topicKind === 'topic' ? '' : '&kind=' + topicKind}&site=youtube.com`));
  const TOPIC_ITEMS = 'ytd-video-renderer, yt-lockup-view-model, ytd-rich-item-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-playlist-renderer, ytd-radio-renderer, ytd-channel-renderer, ytd-reel-item-renderer, ytm-video-with-context-renderer, ytm-compact-video-renderer, ytm-rich-item-renderer';
  const TITLE_SEL = '#video-title, a#video-title-link, h3, #channel-title, .yt-lockup-metadata-view-model__title, .yt-lockup-metadata-view-model-wiz__title, .media-item-headline, .compact-media-item-headline';
  // The description line YouTube shows under a result (P2-201): the block page reads the description too.
  const DESC_SEL = '#description-text, .metadata-snippet-text, .metadata-snippet-container, .yt-lockup-metadata-view-model__description';
  const META_SEL = 'yt-content-metadata-view-model';
  /** Hide videos, playlists and channels whose title, channel name or description line is on the topic list. */
  function sweepTopics() {
    if (!topics || topicsAllowYt) { for (const e of document.querySelectorAll('[data-kg-topic]')) e.removeAttribute('data-kg-topic'); return; }
    for (const item of document.querySelectorAll(TOPIC_ITEMS)) {
      const ti = item.querySelector(TITLE_SEL);
      const text = [ti && (ti.getAttribute('title') || ti.textContent), ...[...item.querySelectorAll('ytd-channel-name a, .ytd-channel-name a, a[href^="/@"]')].slice(0, 2).map((a) => a.textContent)].filter(Boolean).join(' ');
      // The description line, and a new-style card's metadata row, which can show the channel name as plain text.
      const desc = [item.querySelector(DESC_SEL), item.querySelector(META_SEL)].map((e) => (e ? String(e.textContent || '') : '')).join(' ').trim().slice(0, 600);
      const key = `${text.slice(0, 300)}|${desc}`;
      if (item.__kgTopicKey === key) continue;
      item.__kgTopicKey = key;
      if (topicHit(text) || (desc && topicHit(desc))) item.setAttribute('data-kg-topic', ''); else item.removeAttribute('data-kg-topic');
    }
  }
  /** Watch and results pages: the video's title, or the search words, on the topic list: the topic page. */
  function topicPage() {
    if (!topics || topicsAllowYt) return;
    const p = location.pathname;
    if (/^\/results/.test(p)) {
      const q = new URLSearchParams(location.search).get('search_query') || '';
      if (topicHit(q)) closeSearch(q);
      return;
    }
    // Hashtag, channel and playlist pages: the page's own title and header (in-page navigation never reloads).
    if (/^\/(?:hashtag\/|@|channel\/|c\/|user\/|playlist)/.test(p)) {
      let tag = '';
      try { tag = /^\/hashtag\/([^/?#]+)/.test(p) ? decodeURIComponent(p.split('/')[2]) : ''; } catch { /* keep '' */ }
      const head = [...document.querySelectorAll('ytd-hashtag-header-renderer h1, yt-page-header-renderer h1, ytd-c4-tabbed-header-renderer #channel-name, ytd-playlist-header-renderer h1, .page-header-view-model-wiz__page-header-title, ytm-playlist-header-renderer h1')].map((e) => e.textContent).join(' · ');
      if (topicHit(tag) || topicHit(head) || topicHit(document.title.replace(/ - YouTube$/, ''))) toTopicPage();
      return;
    }
    if (!/^\/(watch|shorts\/|live\/)/.test(p)) return;
    const vid = new URLSearchParams(location.search).get('v');
    const flexy = document.querySelector('ytd-watch-flexy');
    const h1 = flexy && (!vid || flexy.getAttribute('video-id') === vid) ? document.querySelector('ytd-watch-metadata h1, ytd-watch-flexy #title h1') : null;
    const title = (h1 && h1.textContent.trim()) || (document.querySelector('ytm-slim-video-metadata-section-renderer h2, .slim-video-information-title') || {}).textContent || '';
    if (topicHit(title) || topicHit(document.title.replace(/ - YouTube$/, ''))) toTopicPage();
  }

  // ---- 1. CSS, now ----
  const SHORTS_LINK = ':is(a[href^="/shorts/" i],a[href="/shorts" i],a[href*=".youtube.com/shorts/" i],a[href*="//youtube.com/shorts/" i],a[href*=".youtube-nocookie.com/shorts/" i])';
  const CSS = `
html.kg-hold body { visibility: hidden !important; }
html:not(.kg-feed):not(.kg-chome):not(.kg-above) #${HOST_ID} { display: none !important; }
html.kg-f.kg-ours ytd-masthead #center, html.kg-f.kg-ours ytd-masthead yt-searchbox, html.kg-f.kg-ours ytd-masthead ytd-searchbox,
html.kg-f.kg-ours ytd-masthead #voice-search-button { visibility: hidden !important; pointer-events: none !important; }
html.kg-f.kg-ours ytd-masthead #search-button-narrow, html.kg-f.kg-ours ytd-masthead #voice-search-button,
html.kg-f.kg-ours .ytSearchboxComponentSuggestionsContainer, html.kg-f.kg-ours .sbdd_a, html.kg-f.kg-ours .gstl_50,
html.kg-f.kg-ours ytm-mobile-topbar-renderer ytm-searchbox, html.kg-f.kg-ours ytm-mobile-topbar-renderer yt-searchbox,
html.kg-f.kg-ours ytm-mobile-topbar-renderer .topbar-button-search-button, html.kg-f.kg-ours ytm-mobile-topbar-renderer button.topbar-menu-button-search,
html.kg-f.kg-feed #frosted-glass { display: none !important; }
[data-kg-topic] { display: none !important; }
html.kg-f.kg-chome ytd-page-manager > ytd-browse:not([hidden]) > :not([data-kg-ch-header]):not(#page-header-portal-channels):not(#${HOST_ID}),
html.kg-f.kg-chome ytm-browse > :not([data-kg-ch-header]):not(#${HOST_ID}),
html.kg-f.kg-chome ytm-browse ytm-section-list-renderer,
html.kg-f.kg-chome ytm-browse ytm-rich-grid-renderer { display: none !important; }
#${HOST_ID} { display: block; width: 100%; }
html.kg-f.kg-feed ytd-page-manager > ytd-browse:not([hidden]) > :not(#${HOST_ID}),
html.kg-f.kg-feed ytm-browse > :not(#${HOST_ID}),
html.kg-f.kg-feed ytm-rich-grid-renderer,
html.kg-f.kg-feed ytm-feed-filter-chip-bar-renderer,
html.kg-f.kg-feed ytd-feed-filter-chip-bar-renderer { display: none !important; }
html.kg-ns ytd-reel-shelf-renderer, html.kg-ns ytm-reel-shelf-renderer,
html.kg-ns ytd-rich-shelf-renderer[is-shorts], html.kg-ns ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]),
html.kg-ns ytd-rich-section-renderer:has(ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2),
html.kg-ns ytm-shorts-lockup-view-model, html.kg-ns ytm-shorts-lockup-view-model-v2,
html.kg-ns grid-shelf-view-model:has(ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ${SHORTS_LINK}),
html.kg-ns ytd-guide-entry-renderer:has(a[title="Shorts"], a[href^="/shorts"]),
html.kg-ns ytd-mini-guide-entry-renderer:has(a[title="Shorts"], a[href^="/shorts"]), html.kg-ns ytd-mini-guide-entry-renderer[aria-label="Shorts"],
html.kg-ns ytm-pivot-bar-item-renderer:has(.pivot-shorts, [class*="pivot-shorts"]),
html.kg-ns ytd-video-renderer:has(${SHORTS_LINK}), html.kg-ns ytd-rich-item-renderer:has(${SHORTS_LINK}),
html.kg-ns ytd-grid-video-renderer:has(${SHORTS_LINK}), html.kg-ns ytd-compact-video-renderer:has(${SHORTS_LINK}),
html.kg-ns yt-lockup-view-model:has(${SHORTS_LINK}), html.kg-ns ytm-video-with-context-renderer:has(${SHORTS_LINK}),
html.kg-ns yt-tab-shape[tab-title="Shorts"], html.kg-ns [data-kg-shorts] { display: none !important; }
html.kg-f.kg-watch #related, html.kg-f.kg-watch ytd-watch-next-secondary-results-renderer,
html.kg-f.kg-watch ytm-item-section-renderer[section-identifier="related-items"] { display: none !important; }
#kg-yt-side { display: none !important; }
html.kg-f.kg-watch #kg-yt-side { display: block !important; }
/* P2-175: never the player itself. In full screen YouTube puts state classes such as ytp-fullscreen-grid-peeking
   and ytp-fullscreen-grid-active on #movie_player; hiding by those classes hid the whole player (black screen). */
html.kg-f :is(.html5-endscreen, .ytp-endscreen-content, .ytp-ce-element, .ytp-endscreen-previous, .ytp-endscreen-next,
  .ytp-autonav-endscreen, .ytp-autonav-endscreen-countdown-overlay, .ytp-autonav-endscreen-upnext-container,
  .ytp-videowall-still, .ytp-pause-overlay, .ytp-suggestion-set, .ytp-fullscreen-grid, .ytp-fullscreen-grid-stills-container,
  .ytp-next-button, .ytp-autonav-toggle-button-container, .ytp-button[data-tooltip-target-id="ytp-autonav-toggle-button"],
  .ytm-autonav-toggle-button-container):not(.html5-video-player):not(#movie_player):not(:has(video)) { display: none !important; }
html.kg-f.kg-nocom ytd-comments#comments, html.kg-f.kg-nocom #comment-teaser, html.kg-f.kg-nocom ytd-comments-entry-point-header-renderer,
html.kg-f.kg-nocom ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"],
html.kg-f.kg-nocom ytd-item-section-renderer[section-identifier="comment-item-section"],
html.kg-f.kg-nocom ytm-comments-entry-point-header-renderer, html.kg-f.kg-nocom ytm-comment-section-renderer,
html.kg-f.kg-nocom #chat-container, html.kg-f.kg-nocom ytd-live-chat-frame { display: none !important; }
html.kg-f.kg-cur ytd-search ytd-item-section-renderer #contents > :not(ytd-video-renderer[data-kg-ok]):not(yt-lockup-view-model[data-kg-ok]),
html.kg-f.kg-cur ytd-search ytd-section-list-renderer > #contents > :not(ytd-item-section-renderer):not(#${NOTE_ID}),
html.kg-f.kg-cur ytd-search ytd-item-section-renderer:not(:has(ytd-video-renderer[data-kg-ok], yt-lockup-view-model[data-kg-ok])) ytd-continuation-item-renderer,
html.kg-f.kg-cur ytm-search ytm-item-section-renderer > :not([data-kg-ok]) { display: none !important; }
html:not(.kg-f) #${NOTE_ID}, html:not(.kg-cur) #${NOTE_ID}, html:not(.kg-nocom) #${COM_ID}, html:not(.kg-f) #${COM_ID} { display: none !important; }
#${NOTE_ID}, #${COM_ID} { display: block; margin: 12px 0 16px; padding: 10px 14px; border-radius: 12px; font: 500 medium/1.5 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Georgian", sans-serif;
  background: #e9d9ff; color: #1d1d2c; max-width: 52rem; }
html[dark] #${NOTE_ID}, html[dark] #${COM_ID} { background: #2e2a4f; color: #f2f1fa; }
`;
  const style = document.createElement('style');
  style.id = 'kg-yt-css';
  style.textContent = CSS;
  (document.head || de).appendChild(style);
  de.classList.add('kg-ns'); // Shorts hidden at every setting (P2-294)

    const setClass = (c, on) => de.classList.toggle(c, !!on);

  // ---- 2. Shorts addresses ----
  function leaveShorts(target) {
    if (target.kind === 'video') {
      location.replace(api.runtime.getURL('pages/blocked.html?reason=shorts'));
    } else location.replace(target.url);
  }

  // ---- 3. the home panel (shadow DOM, so YouTube's styles do not touch it and ours do not leak) ----
  const PANEL_CSS = `
:host { all: initial; display: block; font-size: medium; }
.p { --navy: #282858; --surface: #ffffff; --text: #1d1d2c; --text2: #4a4a68; --line: #d9d8e6; --soft: #e9d9ff; --focus: #3b3bb3; --accent: #282858; --accent-text: #ffffff; --bg: transparent;
  box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Georgian", "BPG Arial", sans-serif;
  font-size: max(1em, 16px); line-height: 1.5; color: var(--text); max-width: 76em; margin: 0 auto; padding: 32px 16px 48px; animation: kg-rise 220ms cubic-bezier(.2,.7,.2,1) both; }
:host(.dark) .p { --surface: #212142; --text: #f2f1fa; --text2: #c3c2dc; --line: #3a3a63; --soft: #2e2a4f; --focus: #9fa0ff; --accent: #fedb71; --accent-text: #15152b; }
*, *::before, *::after { box-sizing: border-box; }
h1 { font-size: clamp(1.5em, 1.2em + 1.4vw, 2.25em); line-height: 1.25; margin: 0 0 .6em; font-weight: 750; text-align: center; text-wrap: balance; }
h2 { font-size: 1.25em; line-height: 1.25; margin: 1.6em 0 .25em; font-weight: 700; }
p { margin: 0 0 .75em; }
form { display: flex; flex-wrap: wrap; gap: 10px; max-width: 46em; margin: 0 auto; }
label.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
input { flex: 1 1 12em; min-width: 0; min-height: 3.25em; padding: .5em 1.1em; font: inherit; font-size: 1.125em; color: var(--text); background: var(--surface);
  border: 2px solid var(--line); border-radius: 999px; }
input:focus { border-color: var(--focus); outline: none; }
input:focus-visible, button:focus-visible, a:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
button { min-height: 3.25em; min-width: 44px; padding: .55em 1.4em; font: inherit; font-weight: 650; border: 2px solid transparent; border-radius: 999px;
  background: var(--accent); color: var(--accent-text); cursor: pointer; max-width: 100%; white-space: normal; }
.saved { margin: 12px 0 0; color: var(--text2); font-size: .9375em; }
.note { max-width: 46em; margin: 12px auto 0; padding: 10px 14px; border-radius: 12px; background: var(--soft); text-align: center; }
.from { color: var(--text2); font-size: .9375em; }
ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 13.5em), 1fr)); gap: 16px; list-style: none; margin: 16px 0 0; padding: 0; }
li { min-width: 0; }
a.card { display: flex; flex-direction: column; gap: 6px; height: 100%; min-height: 44px; padding: 0 0 10px; border-radius: 12px; overflow: hidden;
  color: var(--text); text-decoration: none; background: var(--surface); border: 1px solid var(--line); transition: transform 220ms cubic-bezier(.2,.7,.2,1), border-color 220ms; }
a.card:hover { transform: translateY(-2px); border-color: var(--accent); }
img { display: block; width: 100%; height: auto; aspect-ratio: 16 / 9; object-fit: cover; background: var(--soft); }
.ti { padding: 0 12px; font-weight: 650; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.ch { padding: 0 12px; font-size: .9375em; color: var(--text2); overflow-wrap: anywhere; }
.p.compact { padding: 16px 16px 8px; animation: none; }
.p.compact form { margin: 0 auto; }
.ch-fallback { max-width: 46em; margin: 16px auto 0; }
.ch-nav { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
a.nav-btn { display: inline-flex; align-items: center; min-height: 44px; padding: .55em 1.25em; border-radius: 999px;
  background: var(--surface); color: var(--text); border: 2px solid var(--line); text-decoration: none; font-weight: 650; }
a.nav-btn:hover { border-color: var(--accent); }
.state { margin: 16px 0 0; padding: 14px 16px; border-radius: 12px; background: var(--soft); }
@keyframes kg-rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes kg-fade { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .p { animation-name: kg-fade; }
  a.card { transition: opacity 220ms cubic-bezier(.2,.7,.2,1), border-color 220ms; }
  a.card:hover { transform: none; opacity: .92; }
}`;

  let host = null, shadow = null, panelMode = 'feed';
  const h = (tag, attrs = {}, text) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    return e;
  };

  function buildPanel() {
    host = document.createElement('div');
    host.id = HOST_ID;
    shadow = host.attachShadow({ mode: 'open' });
    // Keys typed in our box must not reach YouTube's keyboard shortcuts.
    for (const ev of ['keydown', 'keypress', 'keyup']) shadow.addEventListener(ev, (e) => e.stopPropagation());
    fillPanel();
  }

  function fillPanel() {
    if (!shadow) return;
    const full = panelMode === 'feed';
    host.dataset.mode = panelMode;
    const css = h('style'); css.textContent = PANEL_CSS;
    // No heading above the search box (the owner, 4 Nov, P2-161 follow-up): just the box.
    const wrap = h('section', { class: full ? 'p' : 'p compact', 'aria-label': t('ytSearchLabel') });
    const form = h('form', { role: 'search', action: '/results', method: 'get' });
    const input = h('input', { id: 'kgq', name: 'search_query', type: 'search', autocomplete: 'off', placeholder: t('ytSearchPlaceholder'), 'aria-label': t('ytSearchLabel') });
    form.append(h('label', { class: 'sr', for: 'kgq' }, t('ytSearchLabel')), input, h('button', { type: 'submit' }, t('ytSearchBtn')));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) { input.focus(); return; }
      if (topicHit(q)) { closeSearch(q); return; }
      location.assign(`/results?search_query=${encodeURIComponent(q)}`);
    });
    wrap.append(form);
    if (st.youtubeMode === 'curated') wrap.append(h('p', { class: 'note' }, t('ytCuratedNote')));
    if (!full) {
      if (panelMode === 'chome-fallback') {
        const fb = h('div', { class: 'ch-fallback' });
        fb.append(h('p', { class: 'state' }, t('ytChannelFallback')));
        const nav = h('nav', { class: 'ch-nav', 'aria-label': t('ytChannelFallback') });
        const cm = /^(\/(?:@[^/]+|channel\/[\w-]+|c\/[^/]+|user\/[^/]+))/.exec(location.pathname);
        if (cm) nav.append(h('a', { class: 'nav-btn', href: `${cm[1]}/videos` }, t('ytChannelVideos')));
        nav.append(h('a', { class: 'nav-btn', href: '/' }, t('ytHome')));
        fb.append(nav);
        wrap.append(fb);
      }
      shadow.replaceChildren(css, wrap); vidsFor = ''; return;
    }
    wrap.append(h('h2', { id: 'kgv' }, t('ytVideosTitle')), h('p', { class: 'from' }, t('ytVideosFrom')));
    const grid = h('div', { id: 'kggrid', 'aria-busy': 'true' });
    const refresh = h('button', { type: 'button' }, t('ytRefresh'));
    refresh.addEventListener('click', async () => {
      refresh.disabled = true;
      vidsFor = '';
      try { await loadVideos(); } finally { refresh.disabled = false; }
    });
    wrap.append(grid, refresh);
    shadow.replaceChildren(css, wrap);
    vidsFor = '';
    loadVideos();
  }

  async function loadVideos() {
    const key = `${st.ageBand}|${st.lang}|${st.bibleAllowed}|${st.youtubeMode}`;
    if (!known || !strings || !shadow || panelMode !== 'feed' || pageKind(location.pathname) !== 'feed' || vidsFor === key) return;
    vidsFor = key;
    const reqId = ++videoReq;
    const grid = shadow.getElementById('kggrid');
    if (!grid) { vidsFor = ''; return; }
    const res = await ask({ type: 'kg:focus:videos', ageBand: st.ageBand || undefined, lang: st.lang, limit: 24 });
    if (reqId !== videoReq || !grid.isConnected || vidsFor !== key || panelMode !== 'feed' || pageKind(location.pathname) !== 'feed') return;
    grid.removeAttribute('aria-busy');
    const vids = (res && Array.isArray(res.videos) ? res.videos : []).filter((v) => v && ID_RE.test(v.id) && !topicHit(`${v.title} ${v.channel || ''}`));
    if (!vids.length) {
      // The offline line only when the browser says it is offline (P2-161); feeds that do not answer are not "offline".
      const lesson = h('button', { type: 'button', id: 'kglesson' }, t('gridLesson'));
      lesson.addEventListener('click', () => ask({ type: 'kg:focus:lesson' }));
      grid.replaceChildren(h('p', { class: 'state' }, t(navigator.onLine === false ? 'gridOffline' : 'gridEmpty')), lesson);
      if (!res) vidsFor = ''; // background not ready: try again on the next pass
      return;
    }
    const ul = h('ul', { 'aria-labelledby': 'kgv' });
    for (const v of vids) {
      const a = h('a', { class: 'card', href: `/watch?v=${v.id}`, 'aria-label': t('cardLabel', { title: v.title, channel: v.channel }) });
      const img = h('img', { src: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, alt: '', loading: 'lazy', decoding: 'async', width: '320', height: '180' });
      img.addEventListener('error', () => img.removeAttribute('src'), { once: true });
      a.append(img, h('span', { class: 'ti' }, v.title), h('span', { class: 'ch' }, v.channel));
      const li = h('li'); li.append(a); ul.append(li);
    }
    if (res && res.saved) grid.replaceChildren(ul, h('p', { class: 'saved' }, t('gridSaved')));
    else grid.replaceChildren(ul);
  }

  // Nothing of ours under YouTube's fixed bars (masthead, chip bar): if they reach lower than the top of our
  // panel (at scroll 0), the panel gets that much room on top.
  let barsRO = null;
  const barsObserved = typeof WeakSet === 'function' ? new WeakSet() : null;
  function clearBars() {
    if (!host || !host.isConnected) return;
    // YouTube sizes its masthead after our panel may be placed: measure again when it changes size.
    const barNodes = document.querySelectorAll('#masthead-container, ytd-app > #frosted-glass, #frosted-glass, ytm-mobile-topbar-renderer, header.mobile-topbar-header');
    if (typeof ResizeObserver === 'function') {
      barsRO ||= new ResizeObserver(() => clearBars());
      for (const b of barNodes) {
        if (!barsObserved || !barsObserved.has(b)) { barsObserved?.add(b); barsRO.observe(b); }
      }
      if (!barsObserved || !barsObserved.has(host)) { barsObserved?.add(host); barsRO.observe(host); }
    }
    let bottom = 0;
    for (const b of barNodes) {
      const cs = getComputedStyle(b);
      if (cs.display === 'none' || cs.visibility === 'hidden' || (cs.position !== 'fixed' && cs.position !== 'sticky')) continue;
      const r = b.getBoundingClientRect();
      if (r.height > 0 && r.top <= 1) bottom = Math.max(bottom, r.bottom);
    }
    const cur = parseFloat(host.dataset.kgShift || '0') || 0;
    const naturalTop = (host.getBoundingClientRect().top + window.scrollY) - cur;
    const want = Math.max(0, Math.ceil(bottom - naturalTop));
    if (want !== cur) {
      host.dataset.kgShift = String(want);
      host.style.setProperty('position', want ? 'relative' : '', 'important');
      host.style.setProperty('top', want ? `${want}px` : '', 'important');
      host.style.setProperty('margin-bottom', want ? `${want}px` : '', 'important');
      host.style.removeProperty('padding-top');
    }
  }

  let chomeStart = 0, chomeFallbackTimer = null;
  function clearChomeTimer() {
    if (chomeFallbackTimer) { clearTimeout(chomeFallbackTimer); chomeFallbackTimer = null; }
  }
  function placePanel(kind) {
    for (const dup of document.querySelectorAll('#' + HOST_ID)) if (dup !== host) dup.remove();
    const target = MOBILE
      ? document.querySelector('ytm-browse') || document.querySelector('#app ytm-rich-grid-renderer')?.parentElement
      : kind === 'chome'
        ? (document.querySelector('ytd-page-manager > ytd-browse[page-subtype="channels"]:not([hidden])') || document.querySelector('ytd-page-manager > ytd-browse:not([hidden])'))
        : document.querySelector('ytd-page-manager > ytd-browse:not([hidden])');
    if (!target) return;
    let mode = kind === 'feed' ? 'feed' : 'compact';
    let chHeader = null;
    if (kind === 'chome') {
      if (!chomeStart) chomeStart = Date.now();
      const elapsedMs = Date.now() - chomeStart;
      const res = pickChannelHeader([...target.children], { elapsedMs, waitMs: 1200 });
      for (const child of target.children) {
        if (child !== res.header) child.removeAttribute('data-kg-ch-header');
      }
      if (res.status === 'found' && res.header) {
        clearChomeTimer();
        res.header.setAttribute('data-kg-ch-header', '');
        chHeader = res.header;
      } else if (res.status === 'wait') {
        if (!chomeFallbackTimer) {
          chomeFallbackTimer = setTimeout(() => {
            chomeFallbackTimer = null;
            if (pageKind(location.pathname) === 'chome') placePanel('chome');
          }, Math.max(20, 1250 - elapsedMs));
        }
        if (host && host.isConnected) host.remove();
        return;
      } else {
        clearChomeTimer();
        mode = 'chome-fallback';
      }
    }
    if (!host) { panelMode = mode; buildPanel(); } else if (panelMode !== mode) { panelMode = mode; fillPanel(); }
    if (chHeader) {
      if (chHeader.nextElementSibling !== host) chHeader.after(host);
    } else if (host.parentElement !== target || target.firstElementChild !== host) {
      target.prepend(host);
    }
    host.classList.toggle('dark', de.hasAttribute('dark') || (MOBILE && matchMedia('(prefers-color-scheme: dark)').matches));
    if (mode === 'feed') loadVideos();
    clearBars();
  }

  // ---- 4. curated search (3-5) ----
  async function loadCurated() {
    if (curated && checksReady) return curated;
    if (curatedLoading && curatedLoading.epoch === curatedEpoch) return curatedLoading.promise;
    const epoch = curatedEpoch;
    const promise = (async () => {
      const r = await ask({ type: 'kg:focus:channels', ageBand: st.ageBand || undefined });
      if (epoch !== curatedEpoch) return null;
      if (!r || !Array.isArray(r.channels)) return null;
      const next = new Set();
      for (const c of r.channels) { next.add(c.id.toLowerCase()); if (c.handle) next.add(c.handle.replace(/^@/, '').toLowerCase()); }
      curatedVids = new Set(Array.isArray(r.videos) ? r.videos.filter((v) => ID_RE.test(v)) : []); // passed the screen (P2-367)
      curatedBlocked = new Set(Array.isArray(r.blocked) ? r.blocked.filter((v) => ID_RE.test(v)) : []); // failed the screen (P2-367)
      curatedOnly = r.screenedOnly === true; // only those videos show and play (review M2)
      checksReady = r.checksReady === true;
      curated = next;
      return curated;
    })();
    const entry = { epoch, promise };
    curatedLoading = entry;
    try { return await promise; } finally { if (curatedLoading === entry) curatedLoading = null; }
  }
  let noneTimer = null, emptySearch = '';
  function markResults() {
    const list = document.querySelector('ytd-search ytd-section-list-renderer > #contents') || document.querySelector('ytm-search');
    if (!list) return;
    let note = document.getElementById(NOTE_ID);
    if (!note) { note = h('p', { id: NOTE_ID, role: 'note' }); }
    if (list.firstElementChild !== note) list.prepend(note);
    if (!curated) {
      loadCurated().then(set => { if (set && de.classList.contains('kg-cur')) markResults(); });
      return;
    }
    const marked = [];
    for (const item of document.querySelectorAll('ytd-search ytd-video-renderer, ytd-search yt-lockup-view-model, ytm-search ytm-video-with-context-renderer, ytm-search ytm-compact-video-renderer')) {
      const links = item.querySelectorAll('a[href^="/@"], a[href^="/channel/"]');
      let good = false;
      for (const a of links) { const k = channelKey(a.getAttribute('href')); if (k && curated.has(k)) { good = true; break; } }
      const wl = item.querySelector('a[href*="watch?v="]'), wv = wl && /[?&]v=([\w-]{11})/.exec(wl.getAttribute('href') || '');
      if (item.hasAttribute('data-kg-topic')) { item.removeAttribute('data-kg-ok'); continue; }
      if (curatedItemOk({ channelOk: good, shorts: !!item.querySelector(SHORTS_LINK), vid: wv ? wv[1] : '', allowed: curatedVids, blocked: curatedBlocked, screenedOnly: curatedOnly })) { item.setAttribute('data-kg-ok', ''); marked.push(item); } else item.removeAttribute('data-kg-ok');
    }
    // Only a video the child can see counts (P2-416): a screened video inside a shelf our rules hide ("Latest
    // from ...") is marked but not shown, so it must not take away the way back. One style pass, after marking.
    const ok = marked.some((e) => (typeof e.checkVisibility === 'function' ? e.checkVisibility() : e.getClientRects().length > 0));
    // Writing the note on every observed mutation used to restart its own timer.
    const key = st.lang + ' ' + location.href;
    const intro = t('ytCuratedNote');
    if (ok || emptySearch !== key) {
      clearTimeout(noneTimer);
      emptySearch = ok ? '' : key;
      if (note.textContent !== intro) note.textContent = intro;
      if (!ok) noneTimer = setTimeout(() => {
        if (emptySearch !== key || key !== st.lang + ' ' + location.href || !de.classList.contains('kg-cur')) return;
        noneTimer = null;
        markResults();
      }, 2500);
    } else if (!noneTimer) {
      const message = intro + ' ' + t('ytCuratedNone') + ' ';
      if (note.textContent !== message + t('gridLabel') || !note.querySelector('a')) {
        note.replaceChildren(message, h('a', {href:'/', style:'color:inherit;text-decoration:underline'}, t('gridLabel')));
      }
    }
  }

  // ---- 4b. A finite list. A genuine end event can refresh it with filtered follow-ups.
  // Only IDs enter the background check. Never copy YouTube markup, titles, click tracking or autoplay.
  const SIDE_CSS = `
.p.side { max-width: none; margin: 0 0 16px; padding: 0; animation: kg-fade 220ms cubic-bezier(.2,.7,.2,1) both; }
.side h2 { margin: 0 0 10px; font-size: 1.125em; }
.side ul { grid-template-columns: 1fr; gap: 10px; margin: 0; }
.side a.card { flex-direction: row; align-items: flex-start; gap: 10px; padding: 0; }
.side img { flex: 0 0 42%; width: 42%; max-width: 168px; border-radius: 12px 0 0 12px; }
.side .tx { display: flex; flex-direction: column; gap: 4px; min-width: 0; padding: 6px 8px 6px 0; }
.side .ti, .side .ch { padding: 0; }
.side .ti { -webkit-line-clamp: 3; font-size: .9375em; }
.side .ch { font-size: .875em; }
@media (prefers-reduced-motion: reduce) { .p.side { animation-name: kg-fade; } }`;
  let sideHost = null, sideShadow = null, sideFor = '';
  let endedFor = '', sideRequest = 0;
  function dropSide() {
    if (sideHost) sideHost.remove();
    sideShadow?.replaceChildren();
    sideFor = endedFor = '';
    sideRequest++;
  }
  function currentVideo() { return singleWatchVid(location.search); }
  function placeSide() {
    const rel = MOBILE
      ? document.querySelector('ytm-item-section-renderer[section-identifier="related-items"]')
      : document.querySelector('ytd-watch-flexy #related');
    const parent = rel ? rel.parentElement : MOBILE ? document.querySelector('ytm-watch, ytm-watch-page') :
      document.querySelector('ytd-watch-flexy #secondary-inner, ytd-watch-flexy #secondary');
    if (!parent) return;
    if (!sideHost) {
      sideHost = document.createElement('div');
      sideHost.id = SIDE_ID;
      sideShadow = sideHost.attachShadow({ mode: 'open' });
      for (const ev of ['keydown', 'keypress', 'keyup']) sideShadow.addEventListener(ev, (e) => e.stopPropagation());
    }
    if (rel) { if (rel.previousElementSibling !== sideHost) rel.before(sideHost); }
    else if (sideHost.parentElement !== parent || parent.firstElementChild !== sideHost) parent.prepend(sideHost);
    sideHost.classList.toggle('dark', de.hasAttribute('dark') || (MOBILE && matchMedia('(prefers-color-scheme: dark)').matches));
    if (endedFor && endedFor !== currentVideo()) endedFor = '';
    if (known && strings) loadSide();
  }
  document.addEventListener('ended', (ev) => {
    const video = ev.target, id = currentVideo();
    if (!ev.isTrusted || !known || !id || !st.focusMode || location.pathname !== '/watch' ||
        !video?.matches?.('video') || !video.ended || video.closest('.ad-showing, .ad-interrupting') ||
        video !== document.querySelector('#movie_player video.html5-main-video, #movie_player video, ytm-watch video') ||
        !Number.isFinite(video.duration) || video.duration < 60 || video.currentTime < video.duration - 2 ||
        endedFor === id) return;
    endedFor = id;
    sideFor = '';
    placeSide();
  }, true);

  async function loadSide() {
    const v = currentVideo();
    const after = !!v && endedFor === v;
    const key = [v, st.ageBand, st.lang, st.youtubeMode, st.bibleAllowed, after].join('|');
    if (!v || !sideShadow || sideFor === key) return;
    const request = ++sideRequest;
    sideFor = key;
    if (!after) sideShadow.replaceChildren();
    const links = after && document.querySelectorAll('ytd-watch-flexy #related a[href], ytd-watch-next-secondary-results-renderer a[href], ytm-item-section-renderer[section-identifier="related-items"] a[href], .ytp-videowall-still[href]');
    const res = await ask(after ? { type:'kg:focus:after', current:v, ...relatedCards(links,document.scripts,v) }
      : { type:'kg:focus:side', lang:st.lang, exclude:[v] });
    if (sideFor !== key || currentVideo() !== v || request !== sideRequest || !sideHost?.isConnected) return;
    const vids = (res && Array.isArray(res.videos) ? res.videos : [])
      .filter((x) => x && ID_RE.test(x.id) && x.id !== v && typeof x.title === 'string' && !topicHit(`${x.title} ${x.channel || ''}`)).slice(0, 12);
    if (!res && !after) sideFor = ''; // never repeat a network check on a DOM mutation
    const css = h('style'); css.textContent = PANEL_CSS + SIDE_CSS;
    if (!vids.length) { sideShadow.replaceChildren(css); return; }
    const wrap = h('section', { class: 'p side', 'aria-labelledby': 'kgs' });
    const ul = h('ul', { 'aria-labelledby': 'kgs' });
    for (const x of vids) {
      const a = h('a', { class: 'card', href: `/watch?v=${x.id}`, 'aria-label': t('cardLabel', { title: x.title, channel: x.channel || '' }) });
      const img = h('img', { src: `https://i.ytimg.com/vi/${x.id}/mqdefault.jpg`, alt: '', loading: 'lazy', decoding: 'async', width: '168', height: '94' });
      img.addEventListener('error', () => img.removeAttribute('src'), { once: true });
      const tx = h('span', { class: 'tx' }); tx.append(h('span', { class: 'ti' }, x.title), h('span', { class: 'ch' }, x.channel || ''));
      a.append(img, tx);
      const li = h('li'); li.append(a); ul.append(li);
    }
    wrap.append(h('h2', { id: 'kgs', 'aria-live': 'polite' }, t(after ? 'ytAfter' : 'ytSideTitle')), ul);
    sideShadow.replaceChildren(css, wrap);
  }

  // ---- 5. watch page ----
  function watchPage() {
    const b = document.querySelector('.ytp-autonav-toggle-button[aria-checked="true"]');
    if (b) b.click();
    const mb = document.querySelector('.ytm-autonav-toggle-button-container [aria-pressed="true"]');
    if (mb) mb.click();
    placeSide();
    if (st.kids) {
      const com = document.querySelector('ytd-watch-flexy ytd-comments#comments') || document.querySelector('ytm-comments-entry-point-header-renderer');
      if (com && com.parentElement) {
        let n = document.getElementById(COM_ID);
        if (!n) n = h('p', { id: COM_ID }, t('ytCommentsOff'));
        if (com.previousElementSibling !== n) com.before(n);
      }
    }
  }

  // 3-5: a watch page of a channel that is not curated goes to the block page. The player is hidden and
  // paused while we check (YouTube's data for this video, or the owner link once the page shows this video).
  let watchCheck = null, checksReady = false;
  // Isolated extension world only. A pending screen or an expired parent pass
  // must not keep producing audio after the player has been covered.
  globalThis.kgVoicePermitted = () => {
    if (!known || de.classList.contains('kg-hold') || !/^\/(?:watch|live)(?:\/|$)/.test(location.pathname)) return false;
    if (st.youtubeMode !== 'curated') return true;
    return !!(watchCheck?.done && !watchCheck.closed && watchCheck.url === location.href &&
      (!watchCheck.until || watchCheck.until > Date.now()));
  };
  function pauseAllVideos(recordSet = null) {
    for (const v of document.querySelectorAll('video')) {
      try { if (!v.paused) { v.pause(); recordSet?.add(v); } } catch { /* closed */ }
    }
  }
  function videoBlock(check, canAsk) {
    if (check.closed) return;
    check.closed = true;
    check.done = true;
    setClass('kg-hold', true);
    pauseAllVideos();
    const suffix = canAsk && ID_RE.test(check.vid) ? '&video=' + check.vid : '';
    location.replace(api.runtime.getURL('pages/blocked.html?reason=curated' + suffix));
  }
  // A parent may approve one unscreened watch ID. Never add it to suggestions,
  // search, the channel list or the set of videos which passed screening.
  function monitorPass(check, until, supervised) {
    const interval = supervised ? 3000 : 20000;
    check.until = until;
    const active = () => !check.closed && watchCheck === check && st.youtubeMode === 'curated'
      && st.focusMode !== false && location.href === check.url;
    const canAskNow = () => Boolean(curatedOnly && checksReady && ID_RE.test(check.vid) && !curatedBlocked.has(check.vid));
    let timer, expiry, busy = false;
    const refresh = async () => {
      if (!active() || busy) return;
      clearTimeout(timer); // the expiry timer keeps running: the permission ends on time even if no answer comes
      if (until <= Date.now()) return videoBlock(check, canAskNow());
      busy = true;
      let r = await ask({ type: 'kg:core:video-pass', videoId: check.vid });
      if (r === null && active() && until > Date.now()) {
        await new Promise((res) => setTimeout(res, 350));
        if (!active()) { busy = false; return; }
        r = await ask({ type: 'kg:core:video-pass', videoId: check.vid });
      }
      busy = false;
      if (!active()) return;
      if (!r || !Number.isSafeInteger(r.until) || r.until <= Date.now() || until <= Date.now()) return videoBlock(check, canAskNow());
      if (supervised && !r.supervised) return videoBlock(check, canAskNow());
      until = check.until = Math.min(until, r.until);
      scheduleCheck();
    };
    check.refresh = refresh;
    function scheduleCheck() {
      clearTimeout(expiry);
      if (until - Date.now() > interval) timer = setTimeout(refresh, interval);
      expiry = setTimeout(() => { if (active()) videoBlock(check, canAskNow()); }, Math.max(0, until - Date.now()));
    }
    scheduleCheck();
  }
  // Timers can be throttled in a hidden tab and frozen in the back/forward cache.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) watchCheck?.refresh?.(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) watchCheck?.refresh?.(); });
  window.addEventListener('focus', () => { watchCheck?.refresh?.(); });
  window.addEventListener('online', () => { watchCheck?.refresh?.(); });
  function dataChannel(vid) {
    try { const m = JSON.parse(de.getAttribute('data-kg-vc') || '{}'); return typeof m[vid] === 'string' ? m[vid] : null; } catch { return null; }
  }
  function domChannelKeys(vid) {
    const flexy = document.querySelector('ytd-watch-flexy');
    if (!flexy || flexy.getAttribute('video-id') !== vid) return [];
    return [...document.querySelectorAll('ytd-watch-metadata ytd-video-owner-renderer a[href], ytd-watch-flexy #owner a[href]')]
      .map((a) => channelKey(a.getAttribute('href'))).filter(Boolean);
  }
  async function curatedWatch() {
    const vid = singleWatchVid(location.search);
    if (!vid) {
      videoBlock({ vid: '', url: location.href, start: Date.now(), done: false, paused: new Set() }, false);
      return;
    }
    if (!watchCheck || watchCheck.vid !== vid || watchCheck.url !== location.href) {
      watchCheck = { vid, url: location.href, start: Date.now(), done: false, paused: new Set() };
    }
    if (watchCheck.done) {
      if (watchCheck.until && watchCheck.until <= Date.now()) videoBlock(watchCheck, curatedOnly && checksReady && !curatedBlocked.has(vid));
      return;
    }
    const check = watchCheck;
    setClass('kg-hold', true);
    pauseAllVideos(watchCheck.paused);
    const set = await loadCurated();
    if (watchCheck !== check || check.url !== location.href) return;
    if (!set) {
      if (Date.now() - check.start > 10000) return videoBlock(check, false);
      clearTimeout(check.retryTimer);
      check.retryTimer = setTimeout(schedule, 300);
      return;
    }
    if (check.pending || check.done) return;
    const verdict = curatedWatchVerdict({ vid, allowed: curatedVids, blocked: curatedBlocked, screenedOnly: curatedOnly,
      byChannel: () => curatedVerdict({ curated: set, dataCh: dataChannel(vid), domKeys: MOBILE ? [] : domChannelKeys(vid), elapsedMs: Date.now() - watchCheck.start }) });
    const effectiveVerdict = !checksReady ? 'block' : verdict;
    const canAsk = effectiveVerdict === 'block' && curatedOnly && checksReady && !curatedBlocked.has(vid);
    if (canAsk) {
      check.pending = true;
      const r = await ask({ type: 'kg:core:video-pass', videoId: vid });
      if (check !== watchCheck || check.url !== location.href) return;
      check.pending = false;
      if (Number.isSafeInteger(r?.until) && r.until > Date.now()) monitorPass(check, r.until, r.supervised);
    }
    if (effectiveVerdict === 'ok' || check.until > Date.now()) {
      watchCheck.done = true; setClass('kg-hold', false);
      for (const v of watchCheck.paused) { try { v.play().catch(() => {}); } catch { /* fine */ } }
    }
    else if (effectiveVerdict === 'block') videoBlock(check, canAsk);
    else { clearTimeout(check.retryTimer); check.retryTimer = setTimeout(schedule, 300); }
  }

  // Text-only Shorts entries (localized nav and chips) that CSS cannot match.
  function sweepShortsText() {
    for (const e of document.querySelectorAll('yt-chip-cloud-chip-renderer, ytd-guide-entry-renderer, ytd-mini-guide-entry-renderer, yt-tab-shape, tp-yt-paper-tab, ytm-pivot-bar-item-renderer, ytm-chip-cloud-chip-renderer')) {
      if (e.hasAttribute('data-kg-shorts')) continue;
      const txt = (e.textContent || '').trim();
      if (/^(Shorts|Шортс|შორტსი)$/i.test(txt)) e.setAttribute('data-kg-shorts', '');
    }
  }

  // ---- 6. routing ----
  function route() {
    try { topicPage(); sweepTopics(); } catch { /* keep YouTube usable */ }
    const on = st.focusMode !== false;
    setClass('kg-f', on);
    de.setAttribute('data-kg-focus', on ? 'on' : 'off');
    const p = location.pathname;
    const kind = on ? pageKind(p) : null;
    if (kind !== 'chome') { chomeStart = 0; clearChomeTimer(); }
    const feed = kind === 'feed';
    setClass('kg-feed', feed);
    setClass('kg-chome', kind === 'chome');
    setClass('kg-above', kind === 'above');
    setClass('kg-ours', !!kind);
    setClass('kg-watch', /^\/watch/.test(p));
    setClass('kg-nocom', on && st.kids);
    setClass('kg-cur', on && st.youtubeMode === 'curated' && /^\/results/.test(p));
    if (!de.classList.contains('kg-cur')) { clearTimeout(noneTimer); emptySearch = ''; }
    const sh = shortsTarget(location);
    if (sh) {
      setClass('kg-hold', true);
      pauseAllVideos();
      leaveShorts(sh);
      return;
    }
    if (!known) {
      if (/^\/(watch|live)(?:\/|$)/.test(p)) { setClass('kg-hold', true); pauseAllVideos(); }
      if (kind) placePanel(kind);
      sweepShortsText();
      return;
    }
    if (!on || !/^\/watch/.test(p)) dropSide();
    if (!on) { watchCheck = null; setClass('kg-hold', false); sweepShortsText(); return; }
    const curatedWatchPage = st.youtubeMode === 'curated' && /^\/watch/.test(p);
    if (!curatedWatchPage) { setClass('kg-hold', false); watchCheck = null; }
    if (!feed) vidsFor = '';
    if (kind) placePanel(kind);
    if (de.classList.contains('kg-cur')) markResults();
    if (/^\/watch/.test(p)) watchPage();
    if (curatedWatchPage) curatedWatch();
    sweepShortsText();
  }

  let pending = false;
  const schedule = () => { if (pending) return; pending = true; setTimeout(() => { pending = false; try { route(); } catch { /* keep YouTube usable */ } }, 200); };
  const onUrl = () => { if (location.href !== lastUrl) { lastUrl = location.href; try { route(); } catch { /* ignore */ } } };

  // Intercept Shorts before YouTube's router sees the click.
  document.addEventListener('click', (e) => {
    if (e.button !== 0) return; // Shorts links at every setting (P2-294)
    const a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    let u; try { u = new URL(a.href, location.href); } catch { return; }
    if (!/(^|\.)youtube(?:-nocookie)?\.com$/.test(u.hostname)) return;
    const sh = shortsTarget(u);
    if (!sh) return;
    e.preventDefault(); e.stopImmediatePropagation();
    leaveShorts(sh);
  }, true);

  // "/" focuses our search box where it shows (YouTube's own box is hidden there). Capture on window runs
  // before YouTube's shortcut; keys typed inside our box are left alone.
  window.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || st.focusMode === false || !de.classList.contains('kg-ours') || !shadow) return;
    if (host && e.composedPath().includes(host)) return;
    const tgt = e.target;
    if (tgt && (tgt.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName || ''))) return;
    const input = shadow.getElementById('kgq');
    if (!input) return;
    e.preventDefault(); e.stopImmediatePropagation();
    input.focus();
  }, true);

  for (const ev of ['yt-navigate-start', 'yt-navigate-finish', 'yt-page-data-updated', 'popstate', 'state-navigateend']) {
    (ev === 'popstate' ? window : document).addEventListener(ev, () => { lastUrl = ''; onUrl(); schedule(); }, true);
  }
  setInterval(onUrl, 400);
  window.addEventListener('pageshow', () => { lastUrl = ''; onUrl(); });
  new MutationObserver(schedule).observe(de, { childList: true, subtree: true });

  // ---- 7. settings ----
  const applyState = (s, fromStore) => {
    if (s && typeof s === 'object') {
      const next = { ...st, ...s };
      const bandChanged = next.ageBand !== st.ageBand || next.youtubeMode !== st.youtubeMode || Boolean(next.bibleAllowed) !== Boolean(st.bibleAllowed);
      const langChanged = next.lang !== st.lang;
      st = next;
      if (bandChanged || langChanged) { curatedEpoch++; curated = null; checksReady = false; watchCheck = null; vidsFor = ''; dropSide(); }
      if (langChanged || !strings) loadStrings();
      else if (bandChanged && shadow) fillPanel();
    }
    if (fromStore) known = true;
    lastUrl = '';
    onUrl();
  };
  async function loadStrings() {
    const reqId = ++stringsReq;
    const r = await ask({ type: 'kg:focus:i18n', lang: st.lang });
    if (reqId !== stringsReq) return;
    if (r && r.strings) { strings = r.strings; if (shadow) fillPanel(); schedule(); const n = document.getElementById(COM_ID); if (n) n.textContent = t('ytCommentsOff'); }
  }
  api.storage.local.get('kg.b.focus').then(async (r) => {
    let s = r && r['kg.b.focus'];
    if (!s) s = await ask({ type: 'kg:focus:state' });
    applyState(s, true);
  }).catch(() => applyState(null, true));
  api.storage.onChanged.addListener((c, area) => {
    if (area !== 'local') return;
    if (c['kg.topics']) { loadTopics(c['kg.topics'].newValue); lastUrl = ''; onUrl(); }
    if (c['kg.b.focus']) applyState(c['kg.b.focus'].newValue, true);
  });
  api.runtime.onMessage?.addListener((m) => {
    if (m && m.type === 'kg:core:config-changed' && m.config && typeof m.config === 'object') {
      const c = m.config, b = c.band || {};
      applyState({
        focusMode: c.focusMode !== false,
        ageBand: c.ageBand,
        youtubeMode: b.youtubeMode || 'focus',
        kids: Number.isFinite(b.minAge) ? b.minAge < 13 : true,
        lang: c.lang || 'en',
      }, true);
    }
  });
  api.storage.local.get('kg.topics').then((r) => { loadTopics(r && r['kg.topics']); lastUrl = ''; onUrl(); }).catch(() => {});
  window.addEventListener('resize', () => { if (host && host.isConnected) clearBars(); });
  document.addEventListener('DOMContentLoaded', () => { if (host && host.isConnected) clearBars(); });
  window.addEventListener('load', () => { if (host && host.isConnected) clearBars(); });
  try { document.fonts?.ready?.then(() => { if (host && host.isConnected) clearBars(); }); } catch { /* fonts API unavailable */ }


  onUrl();
})();
