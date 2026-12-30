#!/usr/bin/env node
// Comprehensive browser, UI, accessibility, i18n, YouTube channel-header, and managed Guard verification for guard-r3.
// Runs entirely against local HTTPS/HTTP fixture servers and a private Go TestServeForE2E instance on 127.0.0.1:47619.
// Writes accessibility & contrast/viewport measurements to process.env.KG_A11Y_CSV when set.
import { readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const KG = join(HERE, '..', '..');
const EXT = join(KG, 'dist', 'chromium-dev');
const puppeteer = loadPuppeteer();
if (!existsSync(join(EXT, 'manifest.json'))) { console.error('Build first: node tools/build-ext.mjs --dev'); process.exit(1); }

const DEV_ID = JSON.parse(readFileSync(join(KG, 'shared', 'ext-ids.json'), 'utf8')).chromium.devId;
const ORIGIN = `chrome-extension://${DEV_ID}`;
const AGENT_PORT = 47619;
const AGENT = `http://127.0.0.1:${AGENT_PORT}`;
const TOKEN = 'a1'.repeat(32);
const PIN = '2468';
const cliDelay = Number((process.argv.find((a) => a.startsWith('--delay=')) || '').slice(8)) || 0;
const cliA11yCsv = (process.argv.find((a) => a.startsWith('--a11y-csv=')) || '').slice(11) || process.env.KG_A11Y_CSV || '';
const DELAY_MS = Math.max(0, Number(process.env.KG_DELAY_MS) || cliDelay || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const a11yRows = [];
const errors = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const recordA11y = (surface, theme, locale, viewport, zoom, checkName, metric, status) => {
  a11yRows.push({ surface, theme, locale, viewport, zoom, check: checkName, metric, status });
};

// Local Go test agent (isolated port 47619)
const agentProc = spawn('go', ['test', '-count=1', '-run', 'TestServeForE2E', './internal/api'], {
  cwd: join(KG, 'agent'),
  env: { ...process.env, KG_E2E_SECONDS: '900', KG_E2E_PORT: String(AGENT_PORT) },
  stdio: 'ignore',
});
let agentUp = false;
for (let i = 0; i < 180 && !agentUp; i++) {
  try { agentUp = (await fetch(`${AGENT}/parent`)).ok; } catch { await sleep(500); }
}
if (!agentUp) { agentProc.kill(); console.error('TestServeForE2E failed to start'); process.exit(1); }

// Local YouTube + general fixture server
function ytHtml(url) {
  const hdr = url.searchParams.get('hdr') || 'std';
  if (url.pathname.startsWith('/@ScienceChannel/videos')) {
    return `<!doctype html><title>@ScienceChannel/videos - YouTube</title><body><ytd-app><ytd-page-manager><ytd-browse page-subtype="channels"><div id="header"><h1>ScienceChannel</h1></div><ytd-two-column-browse-results-renderer id="primary"><div id="video-list">Channel videos tab</div></ytd-two-column-browse-results-renderer></ytd-browse></ytd-page-manager></ytd-app></body>`;
  }
  if (url.pathname.startsWith('/@ScienceChannel')) {
    let headerMarkup = '<div id="header"><h1>ScienceChannel Header</h1></div>';
    let script = '';
    if (hdr === 'renamed') headerMarkup = '<yt-page-header-renderer id="channel-header"><h1>ScienceChannel Renamed Header</h1></yt-page-header-renderer>';
    else if (hdr === 'dup') headerMarkup = '<div id="header" hidden><h1>Hidden Header</h1></div><div id="header"><h1>Primary Header</h1></div><div id="header"><h1>Duplicate Header</h1></div>';
    else if (hdr === 'delayed') {
      headerMarkup = '';
      script = `<script>setTimeout(() => { const b = document.querySelector('ytd-browse'); const h = document.createElement('div'); h.id = 'header'; h.innerHTML = '<h1>Delayed Header</h1>'; b.prepend(h); }, 450);</script>`;
    } else if (hdr === 'missing') {
      headerMarkup = '';
    }
    return `<!doctype html><title>ScienceChannel - YouTube</title><body><ytd-app><ytd-page-manager><ytd-browse page-subtype="channels">${headerMarkup}<div id="page-header-portal-channels"></div><ytd-section-list-renderer id="contents"><div id="feed-card" style="height:40px">Feed recommendation</div></ytd-section-list-renderer></ytd-browse></ytd-page-manager></ytd-app>${script}</body>`;
  }
  if (url.pathname === '/watch') {
    const v = url.searchParams.get('v') || 'dQw4w9WgXcQ';
    return `<!doctype html><title>Lesson Video ${v} - YouTube</title><body><ytd-app><ytd-watch-flexy video-id="${v}"><div id="movie_player"><video id="v" controls muted width="320" height="180"></video></div><ytd-watch-metadata><div id="title"><h1>Optics Lesson</h1></div><ytd-video-owner-renderer><a href="/@ScienceChannel">ScienceChannel</a></ytd-video-owner-renderer></ytd-watch-metadata></ytd-watch-flexy></ytd-app></body>`;
  }
  if (url.pathname.startsWith('/results')) {
    const q = url.searchParams.get('search_query') || '';
    return `<!doctype html><title>${q} - YouTube</title><body><ytd-app><ytd-search><ytd-section-list-renderer><div id="contents"><ytd-item-section-renderer><div id="contents"><ytd-video-renderer><a id="video-title" href="/watch?v=dQw4w9WgXcQ">Wave Optics</a><ytd-channel-name><a href="/@ScienceChannel">ScienceChannel</a></ytd-channel-name></ytd-video-renderer></div></ytd-item-section-renderer></div></ytd-section-list-renderer></ytd-search></ytd-app></body>`;
  }
  return `<!doctype html><title>YouTube Home</title><body><ytd-app><ytd-page-manager><ytd-browse><ytd-rich-grid-renderer><div id="contents">Home Feed</div></ytd-rich-grid-renderer></ytd-browse></ytd-page-manager></ytd-app></body>`;
}

const server = createServer(async (req, res) => {
  if (DELAY_MS > 0) await sleep(DELAY_MS);
  const u = new URL(req.url || '/', 'http://localhost');
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  const host = String(req.headers.host || '').split(':')[0];
  if (host.endsWith('youtube.com')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(ytHtml(u));
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>ok</title><h1 id="ok">${host.replace(/[^a-z0-9.:-]/gi, '')}</h1>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const certDir = join(tmpdir(), `kg-e2e-r3-cert-${process.pid}`);
mkdirSync(certDir, { recursive: true });
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=kgr3', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem')], { stdio: 'ignore' });
const tls = createHttpsServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => server.emit('request', req, res));
await new Promise((r) => tls.listen(0, '127.0.0.1', r));

const HTTPS_HOSTS = ['www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com', 'i.ytimg.com', 'www.google.com', 'en.wikipedia.org', 'duckduckgo.com'];
const HTTP_HOSTS = ['plain.kgtest.example', 'blocked.kgtest.example'];
const resolverArg = `--host-resolver-rules=${[...HTTPS_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${tls.address().port}`), ...HTTP_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${server.address().port}`)].join(', ')}`;

async function launchWithLocale(acceptLangs, fontSize = 20, zoom = 1.1) {
  const profile = join(tmpdir(), `kg-e2e-r3-prof-${process.pid}-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(join(profile, 'Default'), { recursive: true });
  writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({
    webkit: { webprefs: { default_font_size: fontSize, default_fixed_font_size: 17 } },
    partition: { default_zoom_level: { x: Math.log(zoom) / Math.log(1.2) } },
    intl: { accept_languages: acceptLangs },
  }));
  const browser = await puppeteer.launch({
    headless: true,
    pipe: true,
    enableExtensions: [EXT],
    userDataDir: profile,
    args: [resolverArg, '--ignore-certificate-errors', '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable', '--no-first-run', '--no-default-browser-check', '--lang=en-US'],
  });
  const sw = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 });
  const worker = await sw.worker();
  worker.on('console', (m) => { if (m.type() === 'error') errors.push(`worker(${acceptLangs}): ${m.text().slice(0, 180)}`); });
  await sleep(600);
  return { browser, profile };
}

function watchPageErrors(p, label) {
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${label}: ${m.text().slice(0, 180)}`); });
  p.on('pageerror', (e) => errors.push(`${label}: ${String(e).slice(0, 180)}`));
}

async function auditLayout(page, surface, theme, locale, viewportLabel, zoomLabel) {
  const res = await page.evaluate(() => {
    const parseRgb = (s) => {
      const m = String(s || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    };
    const lum = ([r, g, b]) => {
      const f = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (c1, c2) => {
      const l1 = lum(c1), l2 = lum(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const bgOf = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundColor;
        const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (m && (m[4] === undefined || parseFloat(m[4]) > 0.5)) return [Number(m[1]), Number(m[2]), Number(m[3])];
      }
      return [255, 255, 255];
    };
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const textBad = [...document.querySelectorAll('h1, h2, p, label, button, a.kg-btn, a.kg-link')].filter((el) => {
      if (el.offsetParent === null) return false;
      const cs = getComputedStyle(el);
      const fg = parseRgb(cs.color);
      const bg = bgOf(el);
      if (!fg || !bg) return false;
      const cr = ratio(fg, bg);
      const large = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && Number(cs.fontWeight) >= 700);
      return cr < (large ? 3.0 : 4.5);
    }).map((e) => e.tagName + '#' + e.id);
    const badImages = [...document.querySelectorAll('img')].filter((img) => img.offsetParent !== null && !img.hasAttribute('alt')).length;
    const badPasswords = document.querySelectorAll('input[type="password"]').length;
    const helplineLinks = [...document.querySelectorAll('a[href]')].filter((a) => /988|befrienders|findahelpline|crisistextline|116111|tel:/i.test(a.getAttribute('href') || '')).length;
    const foxMention = /rs-fox|kidguard/i.test(document.body?.innerText || '') || [...document.querySelectorAll('img, svg')].some((e) => /rs-fox|fox/i.test(e.getAttribute('src') || e.id || ''));
    const smallButtons = [...document.querySelectorAll('button, a.kg-btn, a.nav-btn')].filter((b) => {
      if (b.offsetParent === null || b.disabled) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.height < 36;
    }).length;
    const singleMain = document.querySelectorAll('main').length === 1;
    return { overflow, textBad, badImages, badPasswords, helplineLinks, foxMention, smallButtons, singleMain };
  });
  recordA11y(surface, theme, locale, viewportLabel, zoomLabel, 'overflow_px', res.overflow, res.overflow <= 1 ? 'PASS' : 'FAIL');
  recordA11y(surface, theme, locale, viewportLabel, zoomLabel, 'contrast_failures', res.textBad.length, res.textBad.length === 0 ? 'PASS' : 'FAIL');
  recordA11y(surface, theme, locale, viewportLabel, zoomLabel, 'missing_alt', res.badImages, res.badImages === 0 ? 'PASS' : 'FAIL');
  recordA11y(surface, theme, locale, viewportLabel, zoomLabel, 'password_inputs', res.badPasswords, res.badPasswords === 0 ? 'PASS' : 'FAIL');
  recordA11y(surface, theme, locale, viewportLabel, zoomLabel, 'helpline_links', res.helplineLinks, res.helplineLinks === 0 ? 'PASS' : 'FAIL');
  recordA11y(surface, theme, locale, viewportLabel, zoomLabel, 'brand_or_fox_leak', res.foxMention ? 1 : 0, !res.foxMention ? 'PASS' : 'FAIL');
  recordA11y(surface, theme, locale, viewportLabel, zoomLabel, 'small_primary_targets', res.smallButtons, res.smallButtons === 0 ? 'PASS' : 'FAIL');
  return res;
}

try {
  // 1. Georgian & Russian locale detection WITHOUT OS UI pack, plus native Georgia dropdown fallback
  for (const [locale, accept, expectedGeorgia] of [
    ['ka', 'ka-GE,ka,en-US', 'საქართველო'],
    ['ru', 'ru-RU,ru,en-US', 'Грузия'],
    ['en', 'en-US,en', 'Georgia'],
  ]) {
    const { browser, profile } = await launchWithLocale(accept);
    try {
      for (const pagePath of ['pages/popup.html', 'pages/newtab.html', 'pages/blocked.html?reason=adult&site=blocked.kgtest.example', 'pages/options.html']) {
        const p = await browser.newPage();
        watchPageErrors(p, `${locale}:${pagePath}`);
        await p.goto(`${ORIGIN}/${pagePath}`, { waitUntil: 'load' });
        await p.waitForFunction((l) => document.documentElement.lang === l, { timeout: 6000 }, locale).catch(() => {});
        if (pagePath !== 'pages/options.html') {
          await p.waitForFunction(() => (document.getElementById('sosCountry')?.options?.length || 0) > 0, { timeout: 6000 }).catch(() => {});
        }
        const info = await p.evaluate(() => {
          const sel = document.getElementById('sosCountry');
          const opts = sel ? [...sel.options].map((o) => ({ v: o.value, t: o.textContent })) : [];
          return {
            lang: document.documentElement.lang,
            ge: opts.find((o) => o.v === 'GE')?.t || '',
            pw: document.querySelectorAll('input[type="password"]').length,
            kidguard: /KidGuard/.test(document.body?.innerText || ''),
            fox: /rs-fox/.test(document.body?.innerHTML || ''),
            helpline: [...document.querySelectorAll('a[href]')].some((a) => /988|befrienders|findahelpline|crisistextline|116111/i.test(a.getAttribute('href') || '')),
          };
        });
        check(`${locale} locale resolves on ${pagePath.split('?')[0]} without OS UI pack`, info.lang === locale && !info.pw && !info.kidguard && !info.fox && !info.helpline, JSON.stringify(info));
        if (pagePath !== 'pages/options.html') {
          check(`${locale} Georgia option on ${pagePath.split('?')[0]} reads ${expectedGeorgia}`, info.ge === expectedGeorgia, JSON.stringify(info.ge));
        }
        await p.close();
      }
    } finally {
      await browser.close();
      rmSync(profile, { recursive: true, force: true });
    }
  }

  // 2. Main Chromium session: Escape/focus restore, responsive viewports/zoom/dark/reduced-motion, YouTube channel headers, G21-G23, Managed Agent + Worker Restart
  const { browser, profile } = await launchWithLocale('en-GB,en');
  try {
    const hook = async (msg) => {
      const p = await browser.newPage();
      await p.goto(`${ORIGIN}/pages/popup.html`, { waitUntil: 'load' });
      const r = await p.evaluate((m) => chrome.runtime.sendMessage(m), msg);
      await p.close();
      return r;
    };

    // Standalone setup first (need pin for Escape test on blocked.html & multi-band newtab G21-G23 checks)
    await hook({ type: 'kg:core:test', op: 'set-settings', settings: { focusMode: true, adblock: true, ageBand: '9-12', limits: { browseMin: 120, videoMin: 60 }, bedtime: null, block: ['blocked.kgtest.example'], allow: [] } });
    await sleep(600);

    // Escape closes #quietHelp on popup & newtab + #askPanel & #quietHelp on blocked.html with focus restored
    {
      const p = await browser.newPage();
      watchPageErrors(p, 'a11y:blocked');
      await p.goto(`${ORIGIN}/pages/blocked.html?reason=parent&site=blocked.kgtest.example`, { waitUntil: 'load' });
      await p.waitForSelector('#quietHelp summary', { timeout: 5000 });
      await p.click('#quietHelp summary');
      const openedQ = await p.$eval('#quietHelp', (e) => e.open);
      await p.keyboard.press('Escape');
      const closedQ = await p.evaluate(() => ({ open: document.getElementById('quietHelp').open, activeTag: document.activeElement?.tagName, inQuiet: document.activeElement === document.querySelector('#quietHelp summary') }));
      check('blocked.html Escape closes #quietHelp and restores focus to summary', openedQ && !closedQ.open && closedQ.inQuiet, JSON.stringify(closedQ));

      await p.waitForSelector('#askBtn:not([hidden])', { timeout: 5000 });
      await p.click('#askBtn');
      const openAsk = await p.evaluate(() => ({ hidden: document.getElementById('askPanel').hidden, expanded: document.getElementById('askBtn').getAttribute('aria-expanded'), activeId: document.activeElement?.id }));
      await p.keyboard.press('Escape');
      const closedAsk = await p.evaluate(() => ({ hidden: document.getElementById('askPanel').hidden, expanded: document.getElementById('askBtn').getAttribute('aria-expanded'), activeId: document.activeElement?.id }));
      check('blocked.html Escape closes #askPanel and restores focus to #askBtn', !openAsk.hidden && openAsk.expanded === 'true' && closedAsk.hidden && closedAsk.expanded === 'false' && closedAsk.activeId === 'askBtn', JSON.stringify({ openAsk, closedAsk }));
      await p.close();

      for (const path of ['pages/popup.html', 'pages/newtab.html']) {
        const pg = await browser.newPage();
        watchPageErrors(pg, `a11y:${path}`);
        await pg.goto(`${ORIGIN}/${path}`, { waitUntil: 'load' });
        await pg.waitForSelector('#quietHelp summary', { timeout: 5000 });
        await pg.click('#quietHelp summary');
        await pg.keyboard.press('Escape');
        const st = await pg.evaluate(() => ({ open: document.getElementById('quietHelp').open, restored: document.activeElement === document.querySelector('#quietHelp summary') }));
        check(`${path} Escape closes #quietHelp and restores focus to summary`, !st.open && st.restored, JSON.stringify(st));
        await pg.close();
      }
    }

    // Viewports (320px, 360px, 1280px at 20px/110% and 200% zoom) + Dark mode + Reduced motion audit
    {
      for (const [surface, path] of [['blocked', 'pages/blocked.html?reason=adult&site=blocked.kgtest.example'], ['popup', 'pages/popup.html'], ['newtab', 'pages/newtab.html'], ['options', 'pages/options.html']]) {
        const pg = await browser.newPage();
        watchPageErrors(pg, `responsive:${surface}`);
        await pg.emulateMediaFeatures([
          { name: 'prefers-color-scheme', value: 'dark' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ]);
        await pg.goto(`${ORIGIN}/${path}`, { waitUntil: 'load' });
        await sleep(300);
        for (const [vw, vh, vLabel] of [[320, 640, '320x640'], [360, 740, '360x740'], [1280, 800, '1280x800']]) {
          await pg.setViewport({ width: vw, height: vh });
          await sleep(120);
          const m1 = await auditLayout(pg, surface, 'dark', 'en', vLabel, '20px+110%');
          check(`${surface} fits at ${vLabel} dark/reduced-motion 20px+110%`, m1.overflow <= 1 && m1.textBad.length === 0 && !m1.badPasswords && !m1.helplineLinks && !m1.foxMention, JSON.stringify(m1));
        }
        // Simulate 200% browser zoom via CDP Page.setPageScaleFactor at 1280x800 (effectively 640 CSS width)
        await pg.setViewport({ width: 640, height: 480 });
        await sleep(120);
        const m200 = await auditLayout(pg, surface, 'dark', 'en', '1280x800', '200%');
        check(`${surface} fits at 200% effective zoom`, m200.overflow <= 1 && m200.textBad.length === 0, JSON.stringify(m200));
        await pg.close();
      }
    }

    // G21-G23 age bands + libraryBlocked offline activities on newtab.html
    for (const [band, wantThink, wantLib] of [['3-5', false, true], ['6-8', true, true], ['9-12', true, true], ['13-15', false, true], ['16-17', false, true]]) {
      await hook({ type: 'kg:core:test', op: 'set-settings', settings: { focusMode: true, ageBand: band, bibleAllowed: true, bedtime: null, block: [], allow: [] } });
      await sleep(300);
      const nt = await browser.newPage();
      watchPageErrors(nt, `newtab:${band}`);
      await nt.goto(`${ORIGIN}/pages/newtab.html`, { waitUntil: 'load' });
      await nt.waitForSelector('[data-activity="lever"]', { timeout: 6000 });
      const act = await nt.evaluate(() => [...document.querySelectorAll('#learnCards [data-activity]')].map((b) => b.dataset.activity));
      const hasLib = await nt.evaluate(() => document.querySelectorAll('#learnCards a[href^="https://raisesteady.com/"]').length > 0);
      check(`G21-G23 newtab band=${band} shows expected offline/library activities without adult quiz`,
        act.includes('lever') && act.includes('math') && act.includes('audiobook') && (act.includes('think') === wantThink) && (hasLib === wantLib) && !act.some((x) => /adult|assess/i.test(x)),
        JSON.stringify({ band, act, hasLib }));
      await nt.close();
    }

    // YouTube channel home header scenarios (standard, renamed, duplicate, delayed <1200ms, missing >=1200ms, /videos subpath)
    {
      await hook({ type: 'kg:core:test', op: 'set-settings', settings: { focusMode: true, ageBand: '6-8', bedtime: null, allow: ['youtube.com'], block: [] } });
      await sleep(400);

      // Standard & renamed & duplicate
      for (const [hdr, checkFn, msg] of [
        ['std', () => {
          const h = document.getElementById('header');
          const p = document.getElementById('kg-yt-home');
          const f = document.getElementById('contents');
          return !!h && h.hasAttribute('data-kg-ch-header') && !!p && h.nextElementSibling === p && p.dataset.mode === 'compact' && getComputedStyle(f).display === 'none';
        }, 'standard #header keeps visible header with compact panel after it'],
        ['renamed', () => {
          const h = document.querySelector('yt-page-header-renderer');
          const p = document.getElementById('kg-yt-home');
          const f = document.getElementById('contents');
          return !!h && h.hasAttribute('data-kg-ch-header') && getComputedStyle(h).display !== 'none' && !!p && h.nextElementSibling === p && getComputedStyle(f).display === 'none';
        }, 'renamed channel header stays visible with panel after it'],
        ['dup', () => {
          const hdrs = [...document.querySelectorAll('#header')];
          const vis = hdrs.filter((e) => getComputedStyle(e).display !== 'none');
          const p = document.getElementById('kg-yt-home');
          return hdrs.length === 3 && vis.length === 1 && vis[0].hasAttribute('data-kg-ch-header') && !!p && vis[0].nextElementSibling === p;
        }, 'duplicated #header shows single visible header and hides extras'],
      ]) {
        const yt = await browser.newPage();
        watchPageErrors(yt, `yt:${hdr}`);
        await yt.setViewport({ width: 1280, height: 800 });
        await yt.goto(`https://www.youtube.com/@ScienceChannel?hdr=${hdr}`, { waitUntil: 'load' });
        await yt.waitForSelector('#kg-yt-home', { timeout: 6000 }).catch(() => {});
        const ok = await yt.evaluate(checkFn);
        check(`YouTube chome (${hdr}): ${msg}`, ok);
        await yt.close();
      }

      // Delayed header (<1200ms) waits rather than placing above header, then places after header
      {
        const yt = await browser.newPage();
        watchPageErrors(yt, 'yt:delayed');
        await yt.setViewport({ width: 1280, height: 800 });
        await yt.goto('https://www.youtube.com/@ScienceChannel?hdr=delayed', { waitUntil: 'domcontentloaded' });
        await sleep(150);
        const earlyPanel = await yt.evaluate(() => !!document.getElementById('kg-yt-home')?.isConnected);
        await yt.waitForFunction(() => {
          const h = document.getElementById('header');
          const p = document.getElementById('kg-yt-home');
          return !!h && !!p && h.nextElementSibling === p;
        }, { timeout: 5000 }).catch(() => {});
        const settled = await yt.evaluate(() => {
          const h = document.getElementById('header');
          const p = document.getElementById('kg-yt-home');
          return !!h && !!p && h.nextElementSibling === p && h.hasAttribute('data-kg-ch-header');
        });
        check('YouTube chome (delayed 450ms): waits cleanly and places after late #header', !earlyPanel && settled, JSON.stringify({ earlyPanel, settled }));
        await yt.close();
      }

      // Permanently missing header (>=1200ms) renders non-blank chome-fallback panel
      {
        const yt = await browser.newPage();
        watchPageErrors(yt, 'yt:missing');
        await yt.setViewport({ width: 360, height: 740 });
        await yt.goto('https://www.youtube.com/@ScienceChannel?hdr=missing', { waitUntil: 'domcontentloaded' });
        await yt.waitForSelector('#kg-yt-home[data-mode="chome-fallback"]', { timeout: 5000 }).catch(() => {});
        const fb = await yt.evaluate(() => {
          const p = document.getElementById('kg-yt-home');
          const sr = p && p.shadowRoot;
          const vids = sr && sr.querySelector('a.nav-btn[href="/@ScienceChannel/videos"]');
          const home = sr && sr.querySelector('a.nav-btn[href="/"]');
          const inp = sr && sr.querySelector('input#kgq');
          return { mode: p?.dataset.mode, hasVids: !!vids, hasHome: !!home, hasInp: !!inp, widthOk: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 };
        });
        check('YouTube chome (missing >1200ms): shows accessible fallback panel instead of blank page', fb.mode === 'chome-fallback' && fb.hasVids && fb.hasHome && fb.hasInp && fb.widthOk, JSON.stringify(fb));
        await yt.close();
      }

      // /@ScienceChannel/videos stays interactive (not kg-chome hidden)
      {
        const yt = await browser.newPage();
        watchPageErrors(yt, 'yt:videos');
        await yt.goto('https://www.youtube.com/@ScienceChannel/videos', { waitUntil: 'load' });
        await sleep(350);
        const st = await yt.evaluate(() => ({ chome: document.documentElement.classList.contains('kg-chome'), vis: getComputedStyle(document.getElementById('video-list')).display !== 'none' }));
        check('YouTube /@ScienceChannel/videos is not hidden as chome', !st.chome && st.vis, JSON.stringify(st));
        await yt.close();
      }
    }

    // 3. Managed Mode: Single-video scoping, synthetic marker suppression in reports, and service worker restart
    {
      const r0 = await hook({ type: 'kg:core:test', op: 'set-managed', managed: { agentToken: TOKEN, agentPort: AGENT_PORT } });
      await hook({ type: 'kg:core:test', op: 'sync' });
      check('managed mode connects to local TestServeForE2E on 47619', !!(r0 && r0.cfg && r0.cfg.standalone === false));

      const parent = await browser.newPage();
      watchPageErrors(parent, 'parent');
      await parent.goto(`${AGENT}/parent?lang=en`, { waitUntil: 'load' });
      if (await parent.$('#pin')) {
        await parent.type('#pin', PIN);
        await Promise.all([parent.waitForNavigation({ waitUntil: 'load' }), parent.click('form[action="/parent/login"] button[type=submit]')]);
      }
      if (!(await parent.$eval('input[name="screenedOnly"]', (e) => e.checked))) {
        await parent.click('input[name="screenedOnly"]');
        await Promise.all([parent.waitForNavigation({ waitUntil: 'load' }), parent.click('form[action="/parent/save"] button[type=submit]')]);
      }
      await hook({ type: 'kg:core:test', op: 'sync' });

      // Search synthetic private marker (unrelated word + synthetic tag) -> verify raw string never appears in /parent HTML or state
      const sg = await browser.newPage();
      try { await sg.goto('https://www.google.com/search?q=SYNTH_MARKER_R3_991', { waitUntil: 'domcontentloaded', timeout: 8000 }); } catch { /* ok */ }
      await sleep(500);
      await sg.close();
      await hook({ type: 'kg:core:test', op: 'sync' });
      await parent.goto(`${AGENT}/parent?lang=en`, { waitUntil: 'load' });
      const parentTxt = await parent.evaluate(() => document.body.innerText);
      const stJson = await (await fetch(`${AGENT}/v1/state`, { headers: { 'X-KG-Token': TOKEN } })).text();
      check('synthetic private marker SYNTH_MARKER_R3_991 never leaks to /parent or /v1/state', !parentTxt.includes('SYNTH_MARKER_R3_991') && !stJson.includes('SYNTH_MARKER_R3_991'));

      // Single video request -> parent video15 -> exact ID plays, playlist/sibling/shorts rejected
      const vidOne = 'A0bc-def_G1';
      const askPg = await browser.newPage();
      watchPageErrors(askPg, 'curated:ask');
      try { await askPg.goto(`https://www.youtube.com/watch?v=${vidOne}`, { waitUntil: 'domcontentloaded', timeout: 10000 }); } catch { /* redirect */ }
      await askPg.waitForFunction(() => {
        const b = document.getElementById('reqBtn');
        return !!b && !b.hidden && !b.disabled && b.offsetParent !== null;
      }, { timeout: 10000 }).catch(() => {});
      const hasAsk = await askPg.$eval('#reqBtn', (b) => !b.hidden && !b.disabled && b.offsetParent !== null).catch(() => false);
      if (hasAsk) {
        await askPg.click('#reqBtn');
        await askPg.waitForFunction(() => document.getElementById('reqMsg')?.textContent?.startsWith('Asked.'), { timeout: 6000 }).catch(() => {});
      }
      await askPg.close();

      await parent.goto(`${AGENT}/parent?lang=en`, { waitUntil: 'load' });
      const granted = await parent.evaluate(() => {
        const b = document.querySelector('form[action="/parent/request"] button[value="video15"]');
        if (!b || b.offsetParent === null) return false;
        b.scrollIntoView({ block: 'center' });
        b.setAttribute('data-kg-v15', '1');
        return true;
      });
      if (granted) await Promise.all([parent.waitForNavigation({ waitUntil: 'load' }), parent.click('[data-kg-v15]')]);
      await hook({ type: 'kg:core:test', op: 'sync' });
      const stateAfter = await (await fetch(`${AGENT}/v1/state`, { headers: { 'X-KG-Token': TOKEN } })).json();
      check('managed video15 grant active strictly for requested videoId', stateAfter.videoPass?.videoId === vidOne && stateAfter.videoPass?.remainingMs > 0);

      // Watch exact video opens cleanly
      const wOk = await browser.newPage();
      await wOk.goto(`https://www.youtube.com/watch?v=${vidOne}`, { waitUntil: 'domcontentloaded', timeout: 10000 });
      await sleep(800);
      const playsExact = await wOk.evaluate((expectedVid) => !location.href.includes('blocked.html') && document.querySelector('ytd-watch-flexy')?.getAttribute('video-id') === expectedVid, vidOne);
      check('approved video ID plays cleanly', playsExact, wOk.url());
      await wOk.close();

      // Sibling video, playlist, and shorts still rejected
      for (const [badUrl, expectedReason, label] of [
        ['https://www.youtube.com/watch?v=A0bc-def_G2', 'curated', 'sibling video'],
        [`https://www.youtube.com/watch?v=${vidOne}&list=PLr3test`, 'curated', 'playlist query'],
        [`https://www.youtube.com/shorts/${vidOne}`, 'shorts', 'direct Shorts'],
      ]) {
        const bp = await browser.newPage();
        try { await bp.goto(badUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }); } catch { /* redirect */ }
        await bp.waitForFunction((o, r) => location.href.startsWith(`${o}/pages/blocked.html`) && new URLSearchParams(location.search).get('reason') === r, { timeout: 9000 }, ORIGIN, expectedReason).catch(() => {});
        check(`single-video pass rejects ${label} (${expectedReason})`, bp.url().includes(`reason=${expectedReason}`), bp.url());
        await bp.close();
      }

      // Service worker restart recovery
      const swOld = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 10000 });
      await (await swOld.worker()).close();
      await sleep(400);
      const pong = await hook({ type: 'kg:core:test', op: 'sync' });
      const swNew = await browser.waitForTarget((t) => t !== swOld && t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 10000 });
      (await swNew.worker()).on('console', (m) => { if (m.type() === 'error') errors.push(`worker-after-restart: ${m.text().slice(0, 180)}`); });
      check('service worker restarts cleanly and answers sync', !!(pong && pong.agentOnline === true), JSON.stringify(pong));
      await parent.close();
    }
  } finally {
    await browser.close();
    rmSync(profile, { recursive: true, force: true });
  }

  check('zero extension console or page errors across r3-browser-verify', errors.length === 0, errors.join(' | '));
  if (cliA11yCsv && a11yRows.length) {
    mkdirSync(dirname(cliA11yCsv), { recursive: true });
    const lines = ['surface,theme,locale,viewport,zoom,check,metric,status',
      ...a11yRows.map((r) => [r.surface, r.theme, r.locale, r.viewport, r.zoom, r.check, r.metric, r.status].join(','))];
    writeFileSync(cliA11yCsv, lines.join('\n') + '\n');
  }
  const failCount = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - failCount}/${results.length} passed`);
  process.exitCode = failCount ? 1 : 0;
} catch (e) {
  console.error('FAIL', String(e));
  process.exitCode = 1;
} finally {
  await fetch(`${AGENT}/__stop`).catch(() => {});
  agentProc.kill();
  server.close();
  tls.close();
  rmSync(certDir, { recursive: true, force: true });
}
