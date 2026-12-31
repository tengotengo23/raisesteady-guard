#!/usr/bin/env node
import { screenedFixture } from './screened-fixture.mjs';
// End-to-end, P2-416: the 3-5 "general search" check of b-e2e.mjs, made deterministic. b-e2e runs it on live
// YouTube, where it failed now and then. Here a YouTube-like results page (fixtures-d/yt-shell.html on
// www.youtube.com, mapped to a local server) renders late, in batches, under constant unrelated DOM changes,
// and the same check (copied word for word) must pass for each layout:
//   late   only unscreened videos, added at 0.6 s and 1.4 s: the way back to the picked videos must appear;
//   shelf  the same, plus one screened video inside a shelf ("Latest from ..."), which our rules hide: the child
//          sees no video, so the way back must still appear (the intermittent live failure);
//   found  a screened video arrives as a normal result at 2 s: it shows, and no way-back link does.
// No retries: one wait of at most 20 s per layout, as in b-e2e. No agent, no real site.
//   node tools/build-ext.mjs --dev && node tests/e2e/search-empty.mjs
import { readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const KG = join(HERE, '..', '..');
const REPO = join(KG, '..');
const EXT = join(KG, 'dist', 'chromium-dev');
const puppeteer = loadPuppeteer();
if (existsSync(join(REPO, 'orchestration', 'LOW_RAM'))) { console.log('LOW_RAM is set: skipping the Chrome run'); process.exit(2); }
if (!existsSync(join(EXT, 'manifest.json'))) { console.error('Build first: node tools/build-ext.mjs --dev'); process.exit(1); }
const DEV_ID = JSON.parse(readFileSync(join(KG, 'shared', 'ext-ids.json'), 'utf8')).chromium.devId;
const ORIGIN = `chrome-extension://${DEV_ID}`;
let SEED_CHANNEL = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(ok ? 'PASS' : 'FAIL', results.length); };

const SHELL = readFileSync(join(HERE, 'fixtures-d', 'yt-shell.html'), 'utf8');
let SEED = '';
const item = (id, title, chan) => `<ytd-video-renderer><a id="video-title" href="/watch?v=${id}" title="${title}">${title}</a><ytd-channel-name><a href="${chan}">Channel</a></ytd-channel-name></ytd-video-renderer>`;
const OTHER_A = item('zzzzzzzzzz1', 'Sheep on a farm', '/@farmclips') + item('zzzzzzzzzz2', 'Funny sheep compilation', '/@clipsdaily');
const OTHER_B = item('zzzzzzzzzz3', 'Cartoon sheep song', '/@songsforkids') + item('zzzzzzzzzz4', 'Sheep shearing', '/channel/UCzzzzzzzzzzzzzzzzzzzzzz');
function resultsPage(layout) {
  const seed = item(SEED, 'A screened video', `/channel/${SEED_CHANNEL}`);
  const late = {
    shelf: `setTimeout(() => add('<ytd-shelf-renderer style="display:block"><h2>Latest from the channel</h2><div id="items">${seed}</div></ytd-shelf-renderer>'), 1800);`,
    found: `setTimeout(() => add('${seed}'), 2000);`,
  }[layout] || '';
  const page = `<ytd-search><ytd-section-list-renderer><div id="contents"><ytd-item-section-renderer><div id="contents"></div></ytd-item-section-renderer></div></ytd-section-list-renderer></ytd-search>
<script>
(() => {
  const box = document.querySelector('ytd-item-section-renderer #contents');
  const add = (html) => box.insertAdjacentHTML('beforeend', html);
  const tick = document.getElementById('start'); let n = 0;
  setInterval(() => { tick.textContent = 'YouTube ' + (n++ % 10); }, 120); // YouTube's own page never stops changing
  setTimeout(() => add('${OTHER_A}'), 600);
  setTimeout(() => history.replaceState(history.state, '', location.href), 900);
  setTimeout(() => add('${OTHER_B}'), 1400);
  ${late}
})();
</script>`;
  return SHELL.replace('__TITLE__', 'sheep - YouTube').replace('__MARGIN__', '56').replace('__PAGE__', page);
}
const server = createServer((req, res) => {
  const u = new URL(req.url, 'https://www.youtube.com');
  if (u.pathname !== '/results') { res.writeHead(204); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(resultsPage(u.searchParams.get('layout')));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const certDir = join(tmpdir(), `kg-e2e-se-cert-${process.pid}`);
mkdirSync(certDir, { recursive: true });
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=kgtest', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem')], { stdio: 'ignore' });
const tls = createHttpsServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => server.emit('request', req, res));
await new Promise((r) => tls.listen(0, '127.0.0.1', r));

const profile = join(tmpdir(), `kg-e2e-se-${process.pid}`);
mkdirSync(join(profile, 'Default'), { recursive: true });
writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({
  webkit: { webprefs: { default_font_size: 20, default_fixed_font_size: 17 } },
  partition: { default_zoom_level: { x: Math.log(1.1) / Math.log(1.2) } },
  intl: { accept_languages: 'en-GB,en' },
}));
const browser = await puppeteer.launch({
  headless: true, pipe: true, enableExtensions: [EXT], userDataDir: profile,
  args: [`--host-resolver-rules=MAP www.youtube.com 127.0.0.1:${tls.address().port}, MAP i.ytimg.com 127.0.0.1:${tls.address().port}`,
    '--ignore-certificate-errors', '--no-first-run', '--no-default-browser-check', '--lang=en-GB'],
});
const errors = [];

let exitCode = 1;
try {
  await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 });
  await sleep(800);
  const hook = async (msg) => {
    const p = await browser.newPage();
    await p.goto(`${ORIGIN}/pages/popup.html`);
    const r = await p.evaluate((m) => chrome.runtime.sendMessage(m), msg);
    await p.close();
    return r;
  };
  const r = await hook({ type: 'kg:core:test', op: 'set-settings', settings: { ageBand: '3-5', bedtime: null, limits: { browseMin: null, videoMin: null } } });
  await sleep(700);
  check('test hook sets the 3-5 band', r && r.cfg && r.cfg.ageBand === '3-5');
  const choices = await hook({ type: 'kg:focus:channels', ageBand: '3-5' });
  const allowed = choices.videos.filter((id) => !choices.blocked.includes(id));
  const fixture = screenedFixture(EXT,choices);
  SEED_CHANNEL = fixture.channel;
  SEED = fixture.video.id;
  if (!SEED || !choices.screenedOnly) throw Error('Missing screened search fixture');

  // Copied from b-e2e.mjs ("3-5 general search shows only screened IDs or a working way back to the picked videos").
  const resultCheck = async (ids) => {
    const cards = [...document.querySelectorAll('ytd-search ytd-video-renderer, ytd-search yt-lockup-view-model')];
    const visible = cards.filter((e) => e.getBoundingClientRect().height > 0);
    const approved = visible.every((e) => e.hasAttribute('data-kg-ok') && ids.includes(e.querySelector('a[href*="watch?v="]')?.href.match(/[?&]v=([\w-]{11})/)?.[1]));
    const link = document.querySelector('#kg-yt-note a[href="/"]');
    const extra = [...document.querySelectorAll('ytd-search ytd-item-section-renderer #contents > *')].some((e) => e.getBoundingClientRect().height > 0 && !e.hasAttribute('data-kg-ok'));
    return cards.length > 0 && approved && !extra && (visible.length > 0 ? !link : !!link && link.getBoundingClientRect().height > 0);
  };
  const waitFor = async (p, fn, arg, ms = 20000) => { try { await p.waitForFunction(fn, { timeout: ms, polling: 250 }, arg); return true; } catch { return false; } };
  const seen = (p) => p.evaluate(() => ({
    visible: [...document.querySelectorAll('ytd-search ytd-video-renderer')].filter((e) => e.getBoundingClientRect().height > 0).length,
    link: !!document.querySelector('#kg-yt-note a[href="/"]'),
    note: (document.getElementById('kg-yt-note') || {}).textContent || '',
  }));

  for (const layout of ['late', 'shelf', 'found']) {
    const p = await browser.newPage();
    p.on('pageerror', (e) => errors.push(`${layout}: ${String(e).slice(0, 200)}`));
    await p.setViewport({ width: 1280, height: 900 });
    const t0 = Date.now();
    await p.goto(`https://www.youtube.com/results?search_query=sheep&layout=${layout}`, { waitUntil: 'domcontentloaded' });
    const ok = await waitFor(p, resultCheck, allowed);
    const took = Date.now() - t0;
    await sleep(3500); // the end state holds: no late flip back
    const end = await p.evaluate(resultCheck, allowed);
    const s = await seen(p);
    const want = layout === 'found' ? s.visible === 1 && !s.link : s.visible === 0 && s.link;
    check(`${layout}: only screened videos or a working way back (the b-e2e check), within 20 s`, ok, `${took} ms`);
    check(`${layout}: still right 3.5 s later`, end && want, JSON.stringify(s));
    await p.close();
  }
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  exitCode = results.every((x) => x.ok) ? 0 : 1;
} catch (e) {
  console.error('FAIL crash after', results.length);
} finally {
  await browser.close().catch(() => {});
  server.close(); tls.close();
  rmSync(profile, { recursive: true, force: true });
  rmSync(certDir, { recursive: true, force: true });
}
const passed = results.filter((x) => x.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(exitCode);
