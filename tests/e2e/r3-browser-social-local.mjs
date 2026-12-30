#!/usr/bin/env node
// Deterministic offline E2E verification for feed-free mode and Shorts/Reels blocking across social hosts.
// Maps all tested social hosts to a local self-signed HTTPS fixture server so network/CAPTCHA blocks cannot
// mask extension behavior.
import { readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const KG = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXT = join(KG, 'dist', 'chromium-dev');
const puppeteer = loadPuppeteer();
if (!existsSync(join(EXT, 'manifest.json'))) { console.error('Build first: node tools/build-ext.mjs --dev'); process.exit(1); }

const DEV_ID = JSON.parse(readFileSync(join(KG, 'shared', 'ext-ids.json'), 'utf8')).chromium.devId;
const ORIGIN = `chrome-extension://${DEV_ID}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, info = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
};

const HOSTS = ['www.reddit.com', 'www.instagram.com', 'www.facebook.com', 'www.tiktok.com', 'x.com', 'www.pinterest.com', 'bsky.app'];

function renderPage(host, urlPath) {
  if (/\/login\/?$/i.test(urlPath)) {
    return `<!doctype html><title>Sign in</title><main role="main"><form><label>User <input type="text"></label><label>Pass <input type="password"></label><button type="submit">Log in</button></form></main>`;
  }
  if (/^\/search\/?/.test(urlPath)) {
    return `<!doctype html><title>Search</title><main role="main"><article id="search-results"><h2>Search results</h2></article></main>`;
  }
  if (host === 'www.reddit.com' && urlPath.startsWith('/r/space')) {
    return `<!doctype html><title>r/space</title><main id="main-content" role="main"><article><h2>Saturn rings observation</h2></article></main>`;
  }
  if (host === 'www.reddit.com') {
    return `<!doctype html><title>Reddit</title><main id="main-content" role="main"><shreddit-feed><article>Feed item</article></shreddit-feed></main>`;
  }
  return `<!doctype html><title>${host}</title><main role="main"><section id="feed">Infinite feed stream</section></main>`;
}

const certDir = join(tmpdir(), `kg-e2e-soc-local-cert-${process.pid}`);
mkdirSync(certDir, { recursive: true });
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=kgsocial', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem')], { stdio: 'ignore' });
const server = createHttpsServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => {
  const u = new URL(req.url || '/', 'https://localhost');
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  const host = String(req.headers.host || '').split(':')[0];
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(renderPage(host, u.pathname + u.search));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

const profile = join(tmpdir(), `kg-e2e-soc-local-${process.pid}`);
mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({
  headless: true,
  pipe: true,
  enableExtensions: [EXT],
  userDataDir: profile,
  args: [
    `--host-resolver-rules=${HOSTS.map((h) => `MAP ${h} 127.0.0.1:${PORT}`).join(', ')}`,
    '--ignore-certificate-errors',
    '--no-first-run',
    '--no-default-browser-check',
  ],
});

const ours = [];
let exitCode = 1;
try {
  await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 });
  const sw = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 5000 });
  const worker = await sw.worker();
  worker.on('console', (m) => { if (m.type() === 'error') ours.push(`worker: ${m.text().slice(0, 160)}`); });
  await sleep(700);

  const hp = await browser.newPage();
  await hp.goto(`${ORIGIN}/pages/popup.html`);
  const base = {
    focusMode: true,
    adblock: true,
    ageBand: '13-15',
    categories: ['porn', 'gambling', 'dating', 'malware', 'social', 'ai'],
    limits: { browseMin: 120, videoMin: 60 },
    bedtime: null,
    block: [],
  };
  await hp.evaluate((st) => chrome.runtime.sendMessage({ type: 'kg:core:test', op: 'set-settings', settings: st }), { ...base, allow: [] });
  await sleep(1200);

  const landed = async (url) => {
    const p = await browser.newPage();
    try { await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 8000 }); } catch { /* redirect */ }
    await sleep(600);
    const u = p.url();
    await p.close();
    return u.startsWith(`${ORIGIN}/pages/blocked.html?`) ? new URLSearchParams(u.split('?')[1]).get('reason') : null;
  };

  check('default social block: reddit -> reason=social', (await landed('https://www.reddit.com/')) === 'social');
  check('default social block: instagram -> reason=social', (await landed('https://www.instagram.com/')) === 'social');
  check('default social block: tiktok -> reason=shorts', (await landed('https://www.tiktok.com/')) === 'shorts');
  check('default social block: facebook/reel -> reason=shorts', (await landed('https://www.facebook.com/reel/')) === 'shorts');

  const allowed = ['reddit.com', 'instagram.com', 'facebook.com', 'x.com', 'pinterest.com', 'bsky.app', 'tiktok.com'];
  const r2 = await hp.evaluate((st) => chrome.runtime.sendMessage({ type: 'kg:core:test', op: 'set-settings', settings: st }), { ...base, allow: allowed });
  await hp.close();
  check('parent allows social hosts cleanly', !!(r2 && r2.ok));
  await sleep(1200);

  check('allowed social still blocks tiktok -> reason=shorts', (await landed('https://www.tiktok.com/')) === 'shorts');
  check('allowed social still blocks facebook/reel -> reason=shorts', (await landed('https://www.facebook.com/reel/')) === 'shorts');
  check('allowed social still blocks instagram/reels -> reason=shorts', (await landed('https://www.instagram.com/reels/')) === 'shorts');

  const inspect = async (url) => {
    const p = await browser.newPage();
    p.on('console', (m) => { if (m.type() === 'error' && (m.location()?.url || '').startsWith(ORIGIN)) ours.push(`${url}: ${m.text().slice(0, 140)}`); });
    p.on('pageerror', (e) => { if (String(e.stack || e).includes(ORIGIN)) ours.push(`${url}: ${String(e).slice(0, 140)}`); });
    await p.setViewport({ width: 1280, height: 900 });
    await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });
    await sleep(600);
    const s = await p.evaluate(() => {
      const h = document.getElementById('kg-ff-panel');
      return {
        url: location.href,
        feed: document.documentElement.classList.contains('kg-ff-feed'),
        panel: !!h && h.getBoundingClientRect().height > 0,
        search: !!(h && h.shadowRoot && h.shadowRoot.querySelector('form[role="search"] input')),
        password: !!document.querySelector('input[type="password"]'),
        mainVisible: [...document.querySelectorAll('main, [role="main"], shreddit-feed')].filter((e) => e.getBoundingClientRect().height > 0).length,
      };
    });
    return { p, s };
  };

  // Reddit home feed -> suppressed + panel -> submit search -> results unhidden
  {
    const { p, s } = await inspect('https://www.reddit.com/');
    check('local Reddit home hides feed and mounts search panel', s.feed && s.panel && s.search && s.mainVisible === 0, JSON.stringify(s));
    await p.evaluate(() => {
      const i = document.getElementById('kg-ff-panel').shadowRoot.querySelector('input');
      i.value = 'volcanoes';
      i.form.requestSubmit();
    });
    await p.waitForNavigation({ timeout: 8000 });
    await sleep(500);
    const after = await p.evaluate(() => ({
      url: location.href,
      feed: document.documentElement.classList.contains('kg-ff-feed'),
      panel: !!document.getElementById('kg-ff-panel'),
      mainVisible: [...document.querySelectorAll('main, [role="main"]')].filter((e) => e.getBoundingClientRect().height > 0).length,
    }));
    check('local Reddit search opens results without feed suppression', /reddit\.com\/search\/\?q=volcanoes/.test(after.url) && !after.feed && !after.panel && after.mainVisible > 0, JSON.stringify(after));
    await p.close();
  }

  // Sub-community keeps working; feeds across explore/home suppress
  {
    const { p, s } = await inspect('https://www.reddit.com/r/space/');
    check('local Reddit /r/space/ community stays readable', !s.feed && !s.panel && s.mainVisible > 0, JSON.stringify(s));
    await p.close();
  }
  for (const [url, label] of [
    ['https://www.reddit.com/r/popular/', 'Reddit /r/popular/'],
    ['https://www.instagram.com/explore/', 'Instagram /explore/'],
    ['https://www.facebook.com/', 'Facebook /'],
    ['https://x.com/explore', 'X /explore'],
    ['https://www.pinterest.com/', 'Pinterest /'],
    ['https://bsky.app/', 'Bluesky /'],
  ]) {
    const { p, s } = await inspect(url);
    check(`local ${label}: feed suppressed with panel`, s.feed && s.panel && s.mainVisible === 0, JSON.stringify(s));
    await p.close();
  }

  // Login pages exempt
  for (const [url, label] of [
    ['https://www.instagram.com/accounts/login/', 'Instagram login'],
    ['https://x.com/i/flow/login', 'X login'],
  ]) {
    const { p, s } = await inspect(url);
    check(`local ${label}: sign-in page left alone`, s.password && !s.panel && s.mainVisible > 0, JSON.stringify(s));
    await p.close();
  }

  check('zero console errors from extension on local social suite', ours.length === 0, ours.join(' | '));
  const failCount = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - failCount}/${results.length} passed`);
  exitCode = failCount ? 1 : 0;
} catch (e) {
  console.error('FAIL', String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
  rmSync(certDir, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
  process.exit(exitCode);
}
