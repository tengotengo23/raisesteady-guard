#!/usr/bin/env node
// End-to-end, managed mode (P2-160): Chrome headless with the unpacked dev build talking to the real Go
// agent API and parent page (TestServeForE2E, a test server on 127.0.0.1:47616, PIN 2468).
//   node tools/build-ext.mjs --dev && node tests/e2e/c-managed.mjs
// Covers: "Ask a parent" on the block page and on the time-is-up page (request, then the parent answers on
// the parent page), the paused page (and ending it with the PIN), the homework page, search words in the
// report, the popup lines, no console errors, and text in boxes at Chrome font 20 / fixed 17 and 110 % zoom.
// P2-418: one page allowed once (3c), a whole site allowed for a while (3b), and that site with the agent out of
// reach and after a browser restart (3d). Screenshots go to GUARD_QA_SHOTS when it is set.
// Every web host maps to a local server (--host-resolver-rules), so no real site is contacted.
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
const REPO = join(KG, '..');
const EXT = join(KG, 'dist', 'chromium-dev');
const puppeteer = loadPuppeteer();
if (existsSync(join(REPO, 'orchestration', 'LOW_RAM'))) { console.log('LOW_RAM is set: skipping the Chrome run'); process.exit(2); }
if (!existsSync(join(EXT, 'manifest.json'))) { console.error('Build first: node tools/build-ext.mjs --dev'); process.exit(1); }

const DEV_ID = JSON.parse(readFileSync(join(KG, 'shared', 'ext-ids.json'), 'utf8')).chromium.devId;
const ORIGIN = `chrome-extension://${DEV_ID}`;
const AGENT_PORT = 47616;
const AGENT = `http://127.0.0.1:${AGENT_PORT}`;
const TOKEN = 'a1'.repeat(32);
const PIN = '2468';
const cliDelay = Number((process.argv.find((a) => a.startsWith('--delay=')) || '').slice(8)) || 0;
const DELAY_MS = Math.max(0, Number(process.env.KG_DELAY_MS) || cliDelay || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(ok ? 'PASS' : 'FAIL', results.length);
  if (!ok && detail) console.log('  fail-detail:', String(detail).slice(0, 300));
};
// The agent takes ten asks a minute from one child (requestsPerMinute in api.go). This suite asks faster than any
// child, so it counts its own asks and waits for room instead of meeting that limit by chance (P2-418).
const askTimes = [];
const roomFor = async (n = 1) => {
  const oldest = askTimes.filter((t) => Date.now() - t < 61000).at(n - 11);
  if (oldest) await sleep(oldest + 61000 - Date.now());
};
const press = async (pg) => { await roomFor(); askTimes.push(Date.now()); await pg.click('#reqBtn'); };

// ---- the agent test server (Go) ----
const agentProc = spawn('go', ['test', '-count=1', '-run', 'TestServeForE2E', './internal/api'], {
  cwd: join(KG, 'agent'), env: { ...process.env, KG_E2E_SECONDS: '1200', KG_E2E_PORT: String(AGENT_PORT) }, stdio: 'ignore',
});
const agentState = async () => (await fetch(`${AGENT}/v1/state`, { headers: { 'X-KG-Token': TOKEN } })).json();
let up = false;
for (let i = 0; i < 240 && !up; i++) { try { up = (await fetch(`${AGENT}/parent`)).ok; } catch { await sleep(500); } }
if (!up) { console.error('the agent test server did not start'); agentProc.kill(); process.exit(1); }

// ---- local web server for every host (plain page) ----
const server = createServer(async (req, res) => {
  if (DELAY_MS > 0) await sleep(DELAY_MS);
  if (req.url === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (req.url === '/science/move') { res.writeHead(302, { location: '/games' }); return res.end(); } // P2-418: a page that sends you on
  if (req.url === '/tile.svg') {
    res.writeHead(200, {'content-type':'image/svg+xml'});
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="green"/></svg>');
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>ok</title><h1 id="ok">${String(req.headers.host || '').replace(/[^a-z0-9.:-]/gi, '')}</h1>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const certDir = join(tmpdir(), `kg-e2e-c-cert-${process.pid}`);
mkdirSync(certDir, { recursive: true });
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=kgtest', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem')], { stdio: 'ignore' });
const tls = createHttpsServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => server.emit('request', req, res));
await new Promise((r) => tls.listen(0, '127.0.0.1', r));
const HTTPS_HOSTS = ['www.google.com', 'www.khanacademy.org', 'duckduckgo.com', 'www.youtube.com', 'i.ytimg.com'];
const HTTP_HOSTS = ['plain.kgtest.example', 'blocked.kgtest.example', 'other.kgtest.example', 'games.kgtest.example', 'arcade.kgtest.example'];
// P2-418: a port with nothing on it, to put the agent out of reach.
const DEAD_PORT = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

const profile = join(tmpdir(), `kg-e2e-c-${process.pid}`);
mkdirSync(join(profile, 'Default'), { recursive: true });
writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({
  webkit: { webprefs: { default_font_size: 20, default_fixed_font_size: 17 } },
  partition: { default_zoom_level: { x: Math.log(1.1) / Math.log(1.2) } },
  intl: { accept_languages: 'en-GB,en' },
}));
// The same options again for the browser restart in 3d (same profile).
const launchOptions = {
  headless: true, pipe: true, enableExtensions: [EXT], userDataDir: profile,
  args: [
    `--host-resolver-rules=${[...HTTPS_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${tls.address().port}`), ...HTTP_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${server.address().port}`)].join(', ')}`,
    '--ignore-certificate-errors', '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
    '--no-first-run', '--no-default-browser-check', '--lang=en-GB',
  ],
};
let browser = await puppeteer.launch(launchOptions);

// Console errors from our pages, the worker and the parent page.
const errors = [];
function watch(p, label) {
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${label}: ${m.text().slice(0, 200)}`); });
  p.on('pageerror', (e) => errors.push(`${label}: ${String(e).slice(0, 200)}`));
}

let exitCode = 1;
try {
  const sw = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 });
  const worker = await sw.worker();
  worker.on('console', (m) => { if (m.type() === 'error') errors.push(`worker: ${m.text().slice(0, 200)}`); });
  await sleep(800);
  const hook = async (msg) => {
    const p = await browser.newPage();
    await p.goto(`${ORIGIN}/pages/popup.html`);
    const r = await p.evaluate((m) => chrome.runtime.sendMessage(m), msg);
    await p.close();
    return r;
  };
  const sync = () => hook({ type: 'kg:core:test', op: 'sync' });
  const visit = async (url, label, waitMs = 1200 + DELAY_MS) => {
    const p = await browser.newPage();
    watch(p, label);
    try { await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }); } catch { /* the block redirect can abort the first load */ }
    await sleep(waitMs);
    return p;
  };
  const visitBlocked = async (url, label, reason = 'curated', ms = 15000 + DELAY_MS) => {
    const p = await browser.newPage();
    watch(p, label);
    try { await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }); } catch { /* redirect aborts navigation */ }
    await p.waitForFunction((o, r) => {
      if (!location.href.startsWith(`${o}/pages/blocked.html?`)) return false;
      const got = new URLSearchParams(location.search).get('reason');
      if (got !== r) return false;
      const title = document.getElementById('title')?.textContent || '';
      const sos = document.getElementById('sosCountry');
      const done = !document.getElementById('next')?.hidden || !document.getElementById('ask')?.hidden;
      return title.length > 0 && (!sos || sos.options.length > 0) && done;
    }, { timeout: ms }, ORIGIN, reason).catch(() => {});
    return p;
  };
  const reasonOf = (u) => (String(u).startsWith(`${ORIGIN}/pages/blocked.html?`) ? new URLSearchParams(String(u).split('?')[1]).get('reason') : null);
  const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
    && [...document.querySelectorAll('button, input, label, p, h1')].every((e) => e.scrollWidth <= e.clientWidth + 2 || getComputedStyle(e).overflowX !== 'visible'));

  // The parent page in its own tab (a parent signing in).
  let parent = await browser.newPage();
  watch(parent, 'parent page');
  await parent.setViewport({ width: 1100, height: 900 });
  const submit = (sel) => Promise.all([parent.waitForNavigation({ waitUntil: 'load' }), parent.click(sel)]);
  const parentPage = async () => {
    await parent.goto(`${AGENT}/parent?lang=en`, { waitUntil: 'load' });
    if (await parent.$('#pin')) { await parent.type('#pin', PIN); await submit('form[action="/parent/login"] button[type=submit]'); }
    return parent.evaluate(() => document.body.innerText);
  };

  // 0. Managed mode through the dev test hook (as the Windows policy would set it).
  const r0 = await hook({ type: 'kg:core:test', op: 'set-managed', managed: { agentToken: TOKEN, agentPort: AGENT_PORT } });
  const r1 = await sync();
  check('managed mode: the extension reaches the agent', r1 && r1.agentOnline === true && r0 && r0.cfg && r0.cfg.standalone === false, JSON.stringify({ online: r1 && r1.agentOnline, standalone: r0 && r0.cfg && r0.cfg.standalone }));

  // A separate browser makes the change. No extension in that browser,
  // no test sync after clicking and no local /parent?ok URL in the child.
  {
    const adult = await puppeteer.launch({headless:true, pipe:true, args:['--no-first-run']});
    const tabs = [];
    try {
      const form = await adult.newPage();
      await form.goto(AGENT + '/parent?lang=en');
      const submitAdult = sel => Promise.all([form.waitForNavigation({waitUntil:'load'}), form.click(sel)]);
      await form.type('#pin', PIN);
      await submitAdult('form[action="/parent/login"] button[type=submit]');
      for (const path of ['one','two']) tabs.push(await visit('http://plain.kgtest.example/'+path,'pause fixture',350));
      const ordinary = async p => p.url().startsWith('http://plain.kgtest.example/') && await p.$eval('#ok', e => e.textContent.includes('plain.kgtest.example')).catch(()=>false);
      check('both original tabs are usable', (await Promise.all(tabs.map(ordinary))).every(Boolean));
      await sync();
      const change = async (button, paused) => {
        await submitAdult('form[action="/parent/pause"] button[value="'+button+'"]');
        const start = Date.now();
        const accepted = (await agentState()).paused === paused;
        const seen = [];
        while (Date.now() - start < 60000) {
          for (const [i,p] of tabs.entries()) {
            if (seen[i] == null && (paused ? reasonOf(p.url()) === 'paused' : await ordinary(p))) seen[i] = Date.now() - start;
          }
          if (tabs.every((_,i)=>seen[i]!=null)) break;
          await sleep(200);
        }
        check('remote '+(paused?'pause':'resume')+' reaches all tabs within one minute',
          accepted && tabs.every((_,i)=>seen[i]!=null && seen[i] <= 60000), 'ms per tab '+tabs.map((_,i)=>seen[i]??'timeout').join(','));
      };
      await change('30',true);
      const next = await visit('http://plain.kgtest.example/three','new paused navigation',600);
      tabs.push(next);
      check('remote pause also blocks a new navigation',reasonOf(next.url())==='paused');
      await change('resume',false);
      for (const [i, path] of ['one','two','three'].entries()) {
        check('resume restores original tab '+(i+1), new URL(tabs[i].url()).pathname==='/'+path);
      }
      const direct = await visit('https://www.youtube.com/shorts/aaaaaaaaaaa','direct Short',800);
      tabs.push(direct);
      check('direct Shorts link is blocked outside the curated age band',reasonOf(direct.url())==='shorts');
    } finally {
      await adult.close();
      for (const p of tabs) await p.close();
    }
  }

  // An authenticated desktop parent opts in. The installed extension uses
  // real localhost requests. The free account resumes after disabling it.
  {
    await parentPage();
    check('tutor defaults off', !(await agentState()).tutor);
    await parent.click('input[name="study"]');
    await submit('form[action="/parent/tutor"] button[value="enable"]');
    check('PIN parent can enable the preview', (await agentState()).tutor === true);
    await sync();
    const p = await visit(ORIGIN+'/pages/newtab.html','tutor',500);
    p.setDefaultTimeout(6500);
    await p.click('[data-activity="math"]');
    await p.waitForSelector('#coach:not([hidden])');
    await p.click('#myTask summary');
    for (const [id,n] of [['factor',3],['addend',5],['total',20]]) await p.type('#'+id,String(n));
    await p.click('#taskForm button');
    await p.waitForFunction(()=>document.getElementById('mathQuestion').textContent==='3 × ? + 5 = 20');
    async function answer(n) {
      await p.$eval('#mathAnswer',(input,n)=>{input.value=n},String(n));
      await p.click('#mathForm button[type=submit]');
    }
    await answer(25);
    check('adding instead of subtracting gets a targeted prompt',
      await p.$eval('#mathFeedback',e=>e.textContent.includes('undoes adding')&&!e.textContent.includes('15')));
    await answer(15);
    await answer(5);
    await p.click('#mathNext');
    check('transfer question changes the problem and has no hint', await p.$eval('#mathQuestion',e=>!e.textContent.startsWith('3 ×')) && await p.$eval('#mathHint',e=>e.hidden));
    await answer(0);
    await p.click('#mathSupport');
    await p.waitForFunction(()=>document.getElementById('coachPhase').textContent==='Take it step by step');
    check('missed transfer increases support on a different question',await p.$eval('#mathQuestion',e=>e.textContent!=='3 × ? + 5 = 20'));
    await p.evaluate(()=>document.querySelector('#lesson').close());
    await p.setViewport({width:360,height:760});
    await p.click('[data-activity="study"]');
    await p.waitForSelector('#studyForm',{visible:true});
    const study=async text=>{
      await p.$eval('#studyInput',(el,v)=>{el.value=v;el.form.requestSubmit()},text);
      await p.waitForFunction(()=>!document.querySelector('#studySend').disabled);
      return p.$eval('#studyMessages',el=>el.innerText);
    };
    check('lever prompt is local and subject specific',(await study('How does a lever work?')).includes('hinge'));
    check('follow-up stays on the lever',(await study('Near the handle')).includes('turning point'));
    check('homework delegation redirected',(await study('Write my essay')).includes('first step'));
    check('distress guidance immediate',(await study('I am scared')).includes('trusted adult'));
    check('filtered text is not repeated',!(await p.$eval('#studyMessages',e=>e.innerText)).includes('scared'));
    check('fits small screen',await p.$eval('#lesson',el=>el.scrollWidth<=el.clientWidth+1));
    if (process.env.GUARD_QA_SHOTS) await p.screenshot({path:join(process.env.GUARD_QA_SHOTS,'coach.png')});
    await p.evaluate(()=>document.querySelector('#lesson').close());
    await p.waitForFunction(()=>document.querySelector('#studyMessages').childElementCount===0);
    await p.close();
    await parentPage();
    const report=await parent.$eval('.tutor-box',e=>e.innerText);
    check('private guidance without transcript',report.includes('finished answer') && report.includes('frightening') && !report.includes('I am scared') && !report.includes('Write my essay'));
    if (process.env.GUARD_QA_SHOTS) await (await parent.$('.tutor-box')).screenshot({path:join(process.env.GUARD_QA_SHOTS,'parent.png')});
    check('local report counts hinted practice and a missed first try', report.includes('1 / 1') && report.includes('0 / 1') && !report.includes('3 ×'));
    await submit('form[action="/parent/lesson"] button:not([name="mode"])');
    await parent.waitForSelector('#studyInput');
    check('desktop coach signs the parent out',await parent.evaluate(async()=>{
      const page=await (await fetch('/parent?lang=en')).text();
      return new DOMParser().parseFromString(page,'text/html').querySelector('#pin')!==null;
    }));
    check('desktop session hides managed credentials',!(await parent.content()).includes(TOKEN));
    await parent.type('#studyInput','How does a lever work?');
    await parent.click('#studySend');
    await parent.waitForSelector('.from-coach');
    check('desktop coach works directly from the agent',(await parent.$eval('.from-coach',e=>e.innerText)).includes('hinge'));
    if(process.env.GUARD_QA_SHOTS)await parent.screenshot({path:join(process.env.GUARD_QA_SHOTS,'desktop.png')});
    await parent.click('#end');
    check('end clears the desktop lesson',!(await parent.$('#studyInput')));
    // The child's browser keeps the names of solved examples. The parent's erase clears them at the next new tab, once.
    const solved = async (put = '') => {
      const tab = await visit(ORIGIN+'/pages/newtab.html','solved examples',200);
      await tab.waitForSelector('[data-activity="math"]',{timeout:6500}); // drawn after the page has read the settings
      const list = await tab.evaluate(name=>{
        if (name) localStorage.setItem('kg.learn.seen',JSON.stringify([name]));
        return localStorage.getItem('kg.learn.seen');
      },put);
      await tab.close();
      return list;
    };
    await solved('lever:3x2');
    const beforeErase = await solved();
    await parentPage();
    await submit('form[action="/parent/tutor"] button[value="disable"]');
    await sync();
    check('disabling the tutor clears its report', !(await agentState()).tutor && !(await parent.$('.tutor-box dl')));
    const afterErase = await solved();
    await solved('lever:2x4');
    const later = await solved();
    check('"Turn off and erase progress" clears the list of solved examples in the browser, once',
      beforeErase==='["lever:3x2"]' && afterErase===null && later==='["lever:2x4"]', JSON.stringify({beforeErase,afterErase,later}));
  }

  // Supervised browsing on a shared Windows account. The Go test server
  // supplies a synthetic foreground console. The browser paths are real.
  {
    await parentPage();
    if(process.env.GUARD_QA_SHOTS)await (await parent.$('#access')).screenshot({path:join(process.env.GUARD_QA_SHOTS,'shared-pc.png')});
    await parent.select('#pcIdle','3');
    await submit('#access button[value="together"]');
    await sync();
    check('Together signs out and uses the chosen return timer',!!(await parent.$('#pin'))&&(await agentState()).access.idle===3);
    const p=await visit('http://plain.kgtest.example/','image checks',450);
    await p.evaluate(()=>{
      for(const [id,color,alt] of [['safe','green','tree'],['suspect','blue','graphic injury'],['pixels','rgb(155,20,20)','sample']]){
        const c=document.createElement('canvas');c.width=180;c.height=120;
        const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,180,120);
        if(id==='pixels'){ctx.fillStyle='black';ctx.fillRect(0,0,64,120)}
        const img=new Image();img.id=id;img.alt=alt;img.src=c.toDataURL();document.body.append(img);
      }
    });
    await p.waitForSelector('#safe[data-kg-image-state=ok]',{timeout:5000});
    check('metadata screen hides suspicious image',await p.$eval('#suspect',e=>getComputedStyle(e).filter.includes('brightness(0)')));
    check('local pixel sample hides suspicious image',await p.$eval('#pixels',e=>e.dataset.kgImageState==='hidden'));
    await p.evaluate(()=>{
      const other=new Image();other.id='opaque';other.src='http://other.kgtest.example/tile.svg';
      const c=document.createElement('canvas');c.width=40;c.height=30;
      const ctx=c.getContext('2d');ctx.fillStyle='rgb(155,20,20)';ctx.fillRect(0,0,40,30);
      ctx.fillStyle='black';ctx.fillRect(0,0,18,30);
      const tiny=new Image();tiny.id='tiny';tiny.src=c.toDataURL();
      document.body.append(other,tiny);
    });
    await p.waitForSelector('#opaque[data-kg-image-state=unreadable]',{timeout:5000});
    await p.hover('#opaque');
    check('cross-origin pixels stay covered with an explanation',await p.evaluate(()=>
      getComputedStyle(document.querySelector('#opaque')).filter.includes('brightness(0)') &&
      document.querySelector('[data-kg-report-image]').textContent.includes('could not check')));
    await p.waitForSelector('#tiny[data-kg-image-state=ok]');
    await p.$eval('#tiny',e=>e.width=160);
    await p.waitForSelector('#tiny[data-kg-image-state=hidden]',{timeout:5000});
    check('enlarged thumbnail gets a fresh pixel check',true);
    await p.$eval('#safe',e=>e.alt='graphic injury');
    await p.waitForSelector('#safe[data-kg-image-state=hidden]');
    await p.$eval('#safe',e=>e.alt='tree');
    await p.waitForSelector('#safe[data-kg-image-state=ok]');
    check('updated descriptions rechecked after a blocked canvas',true);
    const batch=await p.evaluate(async()=>{
      const start=performance.now();
      const tiles=Array.from({length:120},(_,i)=>{
        const img=new Image();
        img.src=document.querySelector(i%3===2?'#pixels':'#safe').src;
        img.alt=['botany','graphic injury','colour signal'][i%3];
        return img;
      });
      document.body.append(...tiles);
      await Promise.all(tiles.map(img=>img.decode()));
      for(let i=0;i<100 && tiles.some(img=>!img.dataset.kgImageState);i++)await new Promise(requestAnimationFrame);
      const missed=tiles.filter((img,i)=>i%3!==0&&img.dataset.kgImageState!=='hidden').length;
      const covered=tiles.filter((img,i)=>i%3===0&&img.dataset.kgImageState!=='ok').length;
      tiles.forEach(img=>img.remove());
      return {missed,covered,ms:Math.round(performance.now()-start)};
    });
    check('synthetic signals and neutral tiles',!batch.missed&&!batch.covered,
      batch.missed+'/80 signals missed, '+batch.covered+'/40 green tiles covered, '+batch.ms+' ms including decode');
    // The colour trigger also covers a harmless red/black design. Count it separately.
    console.log('Known limits: one harmless red/black design and one unreadable green SVG covered.');
    await p.hover('#safe');
    await p.click('[data-kg-report-image]');
    check('left-click masks and reports',await p.$eval('#safe',e=>e.dataset.kgImageState==='reported'));
    await sleep(300);
    const pop=await visit(ORIGIN+'/pages/popup.html','access popup',400);
    check('toolbar offers Child',await pop.$eval('#backChild',e=>!e.hidden));
    await pop.click('#backChild').catch(()=>{});
    await sleep(500);
    check('one click returns to Child',(await agentState()).access.mode==='child');
    if(!pop.isClosed())await pop.close();
    await p.close();
    const report=await parentPage();
    check('image report reaches the parent panel',report.includes('Images reported by a user'));
    await submit('#access button[value="parent"]');
    await sync();
    check('parent access after PIN',(await agentState()).access.mode==='parent');
    const before=await hook({type:'kg:core:status'});
    const adult=await visit('https://www.google.com/search?q=private-fixture-412','adult search',750);
    await hook({type:'kg:core:blocked-shown',reason:'content',site:'private-fixture-412.example'});
    const after=await hook({type:'kg:core:status'});
    check('Parent does not count blocks or accept child requests', after.access==='parent'&&!after.canRequest&&after.report.blocked===before.report.blocked);
    check('Parent search and attempts stay out of persisted state', await worker.evaluate(async()=>{
      const state=await Promise.all([chrome.storage.local.get(null),chrome.storage.session.get(null)]);
      return !JSON.stringify(state).includes('private-fixture-412');
    }));
    await adult.close();
    await hook({type:'kg:core:return-child'});
    await sync();
  }
  // 1. Popup: the honest line about searches.
  {
    const current = await visit(`${ORIGIN}/pages/popup.html`, 'popup', 800);
    const expected = JSON.parse(readFileSync(join(EXT,'i18n','core.en.json'),'utf8')).honestSearches;
    check('current service shows the exact category notice', !!expected && await current.$eval('#honestSearches', e => !e.hidden && e.textContent) === expected);
    await current.close();
    // The integrated test service now supports counts. Exercise the old
    // response shape on the same loopback connection without changing it.
    await worker.evaluate(() => {
      const original = globalThis.fetch;
      globalThis.restoreTestFetch = () => { globalThis.fetch = original; delete globalThis.restoreTestFetch; };
      globalThis.legacyReplies = 0;
      globalThis.fetch = async (...args) => {
        const res = await original.apply(globalThis, args);
        const u = new URL(res.url);
        if (u.hostname !== '127.0.0.1' || !['/v1/state','/v1/usage'].includes(u.pathname) || !res.ok) return res;
        const body = await res.json();
        if (body.searchSummaryKey) globalThis.legacyReplies++;
        delete body.searchSummaryKey;
        delete body.searchSummaryAck;
        body.searches = true;
        return Response.json(body);
      };
    });
    await sync();
    check('legacy response without a scope was actually delivered', await worker.evaluate(() => globalThis.legacyReplies > 0));
    const p = await visit(`${ORIGIN}/pages/popup.html`, 'popup', 800);
    const line = await p.$eval('#honestSearches', (e) => (e.hidden ? '' : e.textContent));
    check('popup: legacy agent cannot enable category reports', line === '');
    await worker.evaluate(() => globalThis.restoreTestFetch());
    await sync();
    check('compatible contact restores opted-in reporting', (await hook({type:'kg:core:status'})).searchesOn === true);
    await p.close();
  }

  // 2. Searches: a Google and a DuckDuckGo result page, then the parent report.
  {
    const a = await visit('https://www.google.com/search?q=How+Do+Volcanoes+Work', 'google', 800);
    const b = await visit('https://duckduckgo.com/?q=Fractions+for+kids', 'ddg', 800);
    await a.close(); await b.close();
    await sleep(500);
    await sync();
    const text = await parentPage();
    check('legacy parent report contains no exact searches', !!text && !/how do volcanoes work|fractions for kids/i.test(text));
  }

  // 3. Block page "Ask a parent" (a site the parent blocked), then "Allow this site" on the parent page.
  {
    const p = await visit('http://blocked.kgtest.example/', 'blocked page');
    check('blocked site ends on the block page (parent)', reasonOf(p.url()) === 'parent', p.url());
    const shown = await p.$eval('#req', (e) => !e.hidden).catch(() => false);
    const label = await p.$eval('#reqBtn', (e) => e.textContent).catch(() => '');
    check('block page: "Ask a parent" with a note box under the PIN box', shown && label === 'Ask a parent', label);
    const order = await p.evaluate(() => !!(document.getElementById('askPanel').compareDocumentPosition(document.getElementById('req')) & Node.DOCUMENT_POSITION_FOLLOWING));
    check('block page: the request comes after the PIN box', order);
    await p.type('#reqNote', 'For my science project');
    await press(p);
    await p.waitForSelector('#reqMsg:not([hidden])', { timeout: 5000 }).catch(() => {});
    const msg = await p.$eval('#reqMsg', (e) => e.textContent).catch(() => '');
    check('block page: "Asked. Your parent will see it on the parent page."', msg === 'Asked. Your parent will see it on the parent page.', msg);
    const below = await p.evaluate(() => document.getElementById('reqMsg').getBoundingClientRect().top >= document.getElementById('reqBtn').getBoundingClientRect().bottom);
    check('block page: the answer shows under the button', below);
    check('block page: text fits at font 20 and 110 % zoom', await fits(p));
    // P2-416: a reload asks the agent first, shows that the request is waiting and offers no second one.
    await p.reload({ waitUntil: 'load' });
    await p.waitForFunction(() => document.getElementById('reqMsg').textContent.startsWith('You have'), { timeout: 5000 }).catch(() => {});
    const waiting = await p.evaluate(() => ({ msg: document.getElementById('reqMsg').textContent, btn: document.getElementById('reqBtn').hidden, note: document.getElementById('reqNote').hidden }));
    check('block page: a reload shows the waiting request and offers no second one', waiting.msg === 'You have already asked. Your parent will see it on the parent page.' && waiting.btn && waiting.note, JSON.stringify(waiting));

    await parent.bringToFront();
    const text = await parentPage();
    const iReq = text.indexOf('Requests from your child'), iPause = text.indexOf('Pause the internet');
    await parent.setViewport({ width: 390, height: 900 });
    check('parent page: no side scroll on a phone-width window at font 20 and 110 % zoom', await fits(parent));
    await parent.setViewport({ width: 1100, height: 900 });
    check('parent page: the request comes first, with its note', iReq >= 0 && iReq < iPause && text.includes('asks you to allow blocked.kgtest.example') && text.includes('For my science project'), text.slice(iReq, iReq + 160).replace(/\s+/g, ' '));
    check('parent page: the reload sent no second request', text.split('asks you to allow blocked.kgtest.example').length === 2);
    await submit('form[action="/parent/request"] button[value="allow"]');
    check('parent page: "Allow this site" answers it', parent.url().includes('ok=req_done'), parent.url());
    await sync();
    await p.bringToFront();
    await p.waitForFunction(() => location.href.startsWith('http://blocked.kgtest.example'), { timeout: 20000 }).catch(() => {});
    check('the waiting block page opens the allowed site by itself', reasonOf(p.url()) === null && p.url().startsWith('http://blocked.kgtest.example'), p.url());
    await p.close();
    const q = await visit('http://blocked.kgtest.example/', 'allowed site');
    check('the allowed site now opens', reasonOf(q.url()) === null && q.url().startsWith('http://blocked.kgtest.example'), q.url());
    await q.close();
  }

  // ---- P2-418 helpers: what the block page shows, the parent's answer, the agent's clock ----
  const QA = process.env.GUARD_QA_SHOTS || '';
  const shot = async (pg, name) => {
    if (!QA) return;
    try { mkdirSync(QA, { recursive: true }); await pg.bringToFront(); await pg.screenshot({ path: join(QA, name) }); } catch { /* a picture is evidence, not a check */ }
  };
  // Only what the child can see counts: hidden boxes, and boxes inside a hidden form, read as null.
  const blockView = (pg) => pg.evaluate(() => {
    const seen = (id) => { const e = document.getElementById(id); return e && !e.hidden && e.offsetParent !== null ? e.textContent.trim() : null; };
    return { msg: seen('reqMsg'), btn: seen('reqBtn'), why: seen('pageWhy'), site: seen('site') };
  }).catch((e) => ({ error: String(e).slice(0, 120) }));
  const blockSays = (pg, start, ms = 8000) => pg.waitForFunction((s) => {
    const e = document.getElementById('reqMsg');
    return !!e && !e.hidden && e.textContent.startsWith(s);
  }, { timeout: ms }, start).then(() => true, () => false);
  const askOn = async (pg) => {
    await pg.bringToFront();
    await pg.waitForFunction(() => { const b = document.getElementById('reqBtn'); return !!b && !b.hidden && !b.disabled && b.offsetParent !== null; }, { timeout: 8000 }).catch(() => {});
    await press(pg).catch(() => {});
    return blockSays(pg, 'Asked.', 5000);
  };
  const signIn = async (pg) => {
    await pg.goto(`${AGENT}/parent?lang=en`, { waitUntil: 'load' });
    if (await pg.$('#pin')) {
      await pg.type('#pin', PIN);
      await Promise.all([pg.waitForNavigation({ waitUntil: 'load' }), pg.click('form[action="/parent/login"] button[type=submit]')]);
    }
    return pg.evaluate(() => document.body.innerText);
  };
  // Answer the request (or open grant) whose line contains `text`, on the parent page as it is now loaded in `pg`
  // (an older copy stands for a second parent's page). `untilMs` replaces the offered end, on the agent's clock.
  const answerOn = async (pg, text, value, untilMs = 0) => {
    await pg.bringToFront();
    const found = await pg.evaluate((txt, val, until) => {
      for (const li of document.querySelectorAll('ul.reqs > li')) {
        const b = li.querySelector(`button[name="answer"][value="${val}"]`);
        if (!b || !li.innerText.includes(txt)) continue;
        if (until) { const u = li.querySelector('input[name="until"]'); if (!u) return false; u.value = String(until); }
        b.setAttribute('data-kg-go', '1');
        return true;
      }
      return false;
    }, text, value, untilMs);
    if (!found) return 'not listed';
    await Promise.all([pg.waitForNavigation({ waitUntil: 'load' }), pg.click('[data-kg-go]')]);
    return pg.url();
  };
  const answer = async (text, value, untilMs = 0) => { await parent.bringToFront(); await parentPage(); return answerOn(parent, text, value, untilMs); };
  const agentNow = async () => Date.parse((await agentState()).now);
  const shows = (pg, url) => pg.evaluate((u) => location.href === u && !!document.getElementById('ok'), url).catch(() => false);
  const opens = async (pg, url, ms = 20000) => {
    await pg.bringToFront();
    return pg.waitForFunction((u) => location.href === u && !!document.getElementById('ok'), { timeout: ms }, url).then(() => true, () => false);
  };
  const backToBlock = (pg, ms) => pg.waitForFunction((prefix) => location.href.startsWith(prefix), { timeout: ms }, `${ORIGIN}/pages/blocked.html?reason=parent`).then(() => true, () => false);
  const noPages = async (ms = 15000) => {
    const end = Date.now() + ms;
    for (;;) {
      if (!((await agentState()).pages || []).length) return true;
      if (Date.now() > end) return false;
      await sleep(500);
    }
  };
  // Read the extension's own storage or rules from one of its pages (the worker may have been replaced).
  const inExt = async (fn, arg) => {
    const pg = await browser.newPage();
    try { await pg.goto(`${ORIGIN}/pages/popup.html`); return await pg.evaluate(fn, arg); } finally { await pg.close(); }
  };
  const onWorker = (w) => w?.on('console', (m) => { if (m.type() === 'error') errors.push(`worker: ${m.text().slice(0, 200)}`); });
  // The browser stops the extension's worker (as it does when idle); the next message starts a new one.
  const restartWorker = async () => {
    await sync();
    const old = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 });
    await (await old.worker()).close();
    await sleep(500);
    const stopped = !browser.targets().includes(old);
    await sync();
    const fresh = await browser.waitForTarget((t) => t !== old && t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 });
    onWorker(await fresh.worker());
    return stopped;
  };

  // 3c. P2-418 (G06, G11): "Allow this page once". Ana asks for one school page of a blocked site (twice, and after a
  // reload: still one request); a second parent is signed in on another browser profile; the parent allows the page
  // once. Only that page opens, only in that tab, and the parent's saved lists stay exactly as they were. A reload
  // keeps it; another path, a frame, a second tab and "back" after leaving get nothing; a page that sends you on to
  // another page is refused; "End now", the end time, a pause, a "no" from the other parent and closing the tab each
  // end it. Runs before 3b, because a site the parent ends there stays refused for the rest of the day.
  {
    const site = 'games.kgtest.example', LEVERS = `http://${site}/science/levers`, ASKS = 'Ana asks to open this page:';
    const ctx2 = await browser.createBrowserContext();
    const p2 = await ctx2.newPage();
    watch(p2, 'second parent');
    await p2.setViewport({ width: 1100, height: 900 });
    const before = await agentState();

    // J1: ask, reload, ask from a second tab: one request. Two parents; "Allow this page once".
    const p = await visit(LEVERS, 'page once: levers');
    check('page once: a school page of a blocked site ends on the block page (parent)', reasonOf(p.url()) === 'parent', p.url());
    check('page once: the block page address carries no page path', !/science|levers/.test(p.url()), p.url());
    const v0 = await blockView(p);
    check('page once: the block page names the page and offers "Ask for this page"', v0.btn === 'Ask for this page' && v0.site === `You tried to open ${site}/science/levers.` && !v0.why, JSON.stringify(v0));
    const askedAt = Date.now();
    check('page once: "Ask for this page" sends the request', await askOn(p));
    await p.reload({ waitUntil: 'load' });
    const waiting = await blockSays(p, 'You have');
    const v1 = await blockView(p);
    check('page once: a reload shows the waiting request and offers no second one', waiting && v1.msg === 'You have already asked. Your parent will see it on the parent page.' && !v1.btn, JSON.stringify(v1));
    const tab2 = await visit(LEVERS, 'page once: second tab while waiting');
    const waiting2 = await blockSays(tab2, 'You have');
    check('page once: the same page in a second tab shows the same waiting request', waiting2 && !(await blockView(tab2)).btn, JSON.stringify(await blockView(tab2)));
    await sleep(Math.max(0, askedAt + 10500 - Date.now()));
    await roomFor();
    askTimes.push(Date.now());
    const again = await tab2.evaluate((d) => chrome.runtime.sendMessage({ type: 'kg:core:request', kind: 'site', domain: d, page: true, note: 'again' }), site).catch((e) => ({ error: String(e).slice(0, 120) }));
    check('page once: asking again after 10 s reaches the agent, which keeps the one request', again?.ok === true && again?.dup === true, JSON.stringify(again));
    await tab2.close();

    await parent.bringToFront();
    const text1 = await parentPage();
    const item = await parent.evaluate((pg) => {
      const li = [...document.querySelectorAll('ul.reqs > li')].find((l) => l.innerText.includes(pg) && l.querySelector('button[value="page"]'));
      if (!li) return null;
      return {
        hint: (li.querySelector('[id^="page-hint-"]')?.textContent || '').trim(),
        buttons: [...li.querySelectorAll('button[name="answer"]')].map((b) => `${b.value}:${b.className}`).join(','),
        label: (li.querySelector('button[value="page"]')?.textContent || '').trim(),
      };
    }, `${site}/science/levers`);
    const count = text1.split(ASKS).length - 1;
    check('parent page: one request from Ana for this page, with its end, "Allow this page once" first and "No"',
      count === 1 && !!item && /^One visit, until \d\d:\d\d\. Other pages of the site stay blocked\.$/.test(item.hint) && item.label === 'Allow this page once'
      && item.buttons === 'page:btn,hour:btn ghost,allow:btn ghost,no:btn ghost', JSON.stringify({ count, item }));
    await parent.setViewport({ width: 390, height: 900 });
    check('parent page: the page request fits a phone-width window at font 20 and 110 % zoom', await fits(parent));
    await parent.evaluate((pg) => [...document.querySelectorAll('ul.reqs > li')].find((l) => l.innerText.includes(pg))?.scrollIntoView({ block: 'center' }), `${site}/science/levers`);
    await shot(parent, 'page-once-parent.png');
    await parent.setViewport({ width: 1100, height: 900 });
    const t2 = await signIn(p2);
    check('a second parent, signed in on another browser profile, sees the same single request', t2.split(ASKS).length - 1 === 1 && t2.includes(`${site}/science/levers`));
    const ok1 = await answer(`${site}/science/levers`, 'page');
    check('parent page: "Allow this page once" answers it', ok1.includes('ok=req_done'), ok1);
    const late = await answerOn(p2, `${site}/science/levers`, 'no');
    const lateText = await p2.evaluate(() => document.body.innerText).catch(() => '');
    const st1 = await agentState();
    check('the second parent\'s "No" from the older page changes nothing: "That request was already answered."',
      late.includes('err=req_gone') && lateText.includes('That request was already answered.') && (st1.pages || []).length === 1, `${late} | pages ${(st1.pages || []).length}`);
    check('the parent\'s saved allow and block lists stay exactly as they were',
      JSON.stringify(st1.allow) === JSON.stringify(before.allow) && JSON.stringify(st1.block) === JSON.stringify(before.block), JSON.stringify({ allow: st1.allow, block: st1.block }));
    const pass = (st1.pages || [])[0] || {};
    check('the browser gets one page pass: an opaque reference and the site, never the address, and no site grant',
      (st1.pages || []).length === 1 && /^[0-9a-f]{32}$/.test(pass.ref || '') && pass.domain === site && !JSON.stringify(st1).includes('levers') && !(st1.sites || []).some((x) => x.site === site),
      JSON.stringify(st1.pages));
    check('Ana\'s waiting block page opens the page by itself', await opens(p, LEVERS), p.url());
    await shot(p, 'page-once-open.png');
    const stored = await inExt(() => chrome.storage.local.get(null).then((o) => JSON.stringify(o)));
    check('the page address is not kept in the extension\'s long-lived storage', !stored.includes('levers'), `${stored.length} bytes`);
    await p.reload({ waitUntil: 'load' }).catch(() => {});
    check('a reload keeps the page', await shows(p, LEVERS), p.url());
    const errBefore = errors.length;
    await p.evaluate(() => new Promise((r) => {
      const f = document.createElement('iframe');
      f.src = '/games'; f.onload = r; f.onerror = r; document.body.append(f); setTimeout(r, 2500);
    })).catch(() => {});
    await sleep(500);
    const framed = await p.evaluate(() => { try { return !!document.querySelector('iframe')?.contentDocument?.getElementById('ok'); } catch { return false; } }).catch(() => false);
    // The blocked frame is the expected result. Chrome may log it on this test site's page as a load blocked by the
    // client: that line is this check's evidence, not an error of the extension's pages, so it moves here.
    const added = errors.splice(errBefore);
    const frameLog = added.filter((e) => e.startsWith('page once: levers:') && e.includes('ERR_BLOCKED_BY_CLIENT'));
    errors.push(...added.filter((e) => !frameLog.includes(e)));
    check('another page of the site in a frame stays blocked', !framed && await shows(p, LEVERS), `${JSON.stringify(p.frames().slice(1).map((f) => f.url()))} | ${frameLog.length} blocked-load line(s)`);
    const other = await visit(LEVERS, 'page once: the same page in a second tab');
    const vOther = await blockView(other);
    check('the same page in a second tab gets nothing, and the first tab keeps it', reasonOf(other.url()) === 'parent' && await shows(p, LEVERS), `${other.url()} | ${JSON.stringify(vOther)}`);
    await other.close();
    await p.goto(`http://${site}/games`, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(1200);
    const vGames = await blockView(p);
    check('another page of the same site stays blocked in the same tab', reasonOf(p.url()) === 'parent' && vGames.site === `You tried to open ${site}/games.`, `${p.url()} | ${JSON.stringify(vGames)}`);
    await shot(p, 'page-once-denied.png');
    await p.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
    const backOk = await p.waitForFunction((o) => location.href.startsWith(`${o}/pages/blocked.html`) && (document.getElementById('site')?.textContent || '').includes('/science/levers'), { timeout: 15000 }, ORIGIN).then(() => true, () => false);
    const ended = backOk && await blockSays(p, 'This page was allowed once');
    const vBack = await blockView(p);
    check('"Back" to the page after leaving it shows the block page: that visit is over',
      ended && vBack.msg === 'This page was allowed once, and that time is over. You can ask again.' && vBack.btn === 'Ask for this page', `${p.url()} | ${JSON.stringify(vBack)}`);
    check('the page pass ends when Ana leaves the page', await noPages());
    await p.close();

    // J2: a page that sends you on to another page (a server redirect) cannot be opened on its own.
    const m = await visit(`http://${site}/science/move`, 'page once: a page that sends you on');
    const asked2 = await askOn(m);
    const ok2 = await answer(`${site}/science/move`, 'page');
    await m.bringToFront();
    const whySaid = await m.waitForFunction(() => { const e = document.getElementById('pageWhy'); return !!e && !e.hidden && e.textContent.length > 0; }, { timeout: 20000 }).then(() => true, () => false);
    const vm = await blockView(m);
    check('a page that sends you on to another page does not open: the block page says why and offers the whole site',
      asked2 && ok2.includes('ok=req_done') && whySaid && reasonOf(m.url()) === 'parent'
      && vm.why === "This page sends you on to another page, so it can't be opened on its own. You can ask for the whole site."
      && vm.btn === 'Ask a parent' && vm.site === `You tried to open ${site}.`, `${ok2} | ${m.url()} | ${JSON.stringify(vm)}`);
    check('…and its pass ends', await noPages());
    await shot(m, 'page-once-moved.png');
    await m.close();

    // J3: asked again later and allowed again; the browser stops the worker; "End now" closes the open page.
    const r3 = await visit(LEVERS, 'page once: levers again');
    const said3 = await blockSays(r3, 'This page was allowed once');
    const v3 = await blockView(r3);
    check('coming back later, the block page says the visit is over and offers to ask again', said3 && v3.btn === 'Ask for this page', JSON.stringify(v3));
    const asked3 = await askOn(r3);
    const ok3 = await answer(`${site}/science/levers`, 'page');
    const open3 = asked3 && ok3.includes('ok=req_done') && await opens(r3, LEVERS);
    check('asked again and allowed once more, the page opens', open3, `asked ${asked3} | ${ok3} | ${r3.url()}`);
    const stopped3 = await restartWorker();
    await r3.reload({ waitUntil: 'load' }).catch(() => {});
    check('after the browser stops the extension\'s worker, a reload still keeps the page', stopped3 && await shows(r3, LEVERS), `worker stopped ${stopped3} | ${r3.url()}`);
    await parent.bringToFront();
    const t3 = await parentPage();
    check('parent page: the open page is listed with its end and "End now"',
      /Ana can open this page once, until \d\d:\d\d\./.test(t3) && t3.includes(`${site}/science/levers`) && !!(await parent.$('form[action="/parent/request"] button[value="revoke-page"]')),
      (t3.match(/Ana can open this page once[^\n]*/) || [''])[0]);
    const e3 = Date.now();
    const end3 = await answerOn(parent, `${site}/science/levers`, 'revoke-page');
    await r3.bringToFront();
    const back3 = await backToBlock(r3, 30000);
    const s3 = Math.round((Date.now() - e3) / 1000);
    check('"End now": the open page returns to the block page by itself within 20 s', end3.includes('ok=req_done') && back3 && s3 <= 20, `${s3} s, ${r3.url()}`);
    const said3b = await blockSays(r3, 'Your parent ended');
    const v3b = await blockView(r3);
    check('the block page says the parent ended it, with no button to ask again today', said3b && v3b.msg === 'Your parent ended this permission. You can ask again tomorrow.' && !v3b.btn, JSON.stringify(v3b));
    await r3.reload({ waitUntil: 'load' }).catch(() => {});
    check('a reload keeps that answer', await blockSays(r3, 'Your parent ended') && !(await blockView(r3)).btn);
    await r3.close();

    // J4: the end time. The parent's form goes with an end 20 seconds away on the agent's clock.
    const PULLEYS = `http://${site}/science/pulleys`;
    const r4 = await visit(PULLEYS, 'page once: pulleys');
    const asked4 = await askOn(r4);
    const a4 = Date.now();
    const ok4 = await answer(`${site}/science/pulleys`, 'page', (await agentNow()) + 20000);
    const open4 = await opens(r4, PULLEYS);
    const back4 = await backToBlock(r4, 45000);
    const s4 = Math.round((Date.now() - a4) / 1000);
    check('an end 20 s away: the page opens, then returns to the block page when the time is up',
      asked4 && ok4.includes('ok=req_done') && open4 && back4 && s4 >= 18 && s4 <= 32, `${s4} s after the answer, ${r4.url()}`);
    const said4 = await blockSays(r4, 'This page was allowed once');
    check('after the end the block page offers to ask again', said4 && (await blockView(r4)).btn === 'Ask for this page', JSON.stringify(await blockView(r4)));
    await r4.close();

    // J5: the parent pauses the internet while the page is open: the pause wins, and the page stays closed after it.
    const GEARS = `http://${site}/science/gears`;
    const r5 = await visit(GEARS, 'page once: gears');
    const asked5 = await askOn(r5);
    const ok5 = await answer(`${site}/science/gears`, 'page');
    const open5 = await opens(r5, GEARS);
    await parent.bringToFront();
    await parentPage();
    await submit('form[action="/parent/pause"] button[value="30"]');
    await sync();
    await r5.bringToFront();
    const paused5 = await r5.waitForFunction((o) => location.href.startsWith(`${o}/pages/blocked.html?reason=paused`), { timeout: 15000 }, ORIGIN).then(() => true, () => false);
    check('a pause while the page is open sends it to the paused page', asked5 && ok5.includes('ok=req_done') && open5 && paused5 && (await agentState()).paused === true, r5.url());
    await parent.bringToFront();
    await parentPage();
    await submit('form[action="/parent/pause"] button[value="resume"]');
    await sync();
    await r5.bringToFront();
    const after5 = await r5.waitForFunction((o) => location.href.startsWith(`${o}/pages/blocked.html?reason=parent`), { timeout: 20000 }, ORIGIN).then(() => true, () => false);
    const st5 = await agentState();
    check('after the pause the page stays blocked: the pause ended that visit', after5 && !(await shows(r5, GEARS)) && st5.paused === false && !(st5.pages || []).length, `${r5.url()} | pages ${(st5.pages || []).length}`);
    await r5.close();

    // J6: two parents at once: one says no, then the other's older page says "Allow this page once".
    const MAGNETS = `http://${site}/science/magnets`;
    const r6 = await visit(MAGNETS, 'page once: magnets');
    const asked6 = await askOn(r6);
    await parent.bringToFront();
    await parentPage();
    await signIn(p2);
    const no6 = await answerOn(p2, `${site}/science/magnets`, 'no');
    const yes6 = await answerOn(parent, `${site}/science/magnets`, 'page');
    check('two parents: one says "No", then the other\'s older page says "Allow this page once": the "No" stands',
      asked6 && no6.includes('ok=req_done') && yes6.includes('err=req_gone') && !((await agentState()).pages || []).length, `${no6} | ${yes6}`);
    await r6.bringToFront();
    const said6 = await blockSays(r6, 'Your parent said no', 15000);
    const v6 = await blockView(r6);
    check('the child reads the "no" plainly and cannot ask again today', said6 && v6.msg === 'Your parent said no for now. You can ask again tomorrow.' && !v6.btn, JSON.stringify(v6));
    await r6.reload({ waitUntil: 'load' }).catch(() => {});
    check('a reload keeps the "no"', await blockSays(r6, 'Your parent said no') && !(await blockView(r6)).btn);
    await r6.close();

    // J7: closing the tab ends the visit; the same page in a new tab is blocked again.
    const LENSES = `http://${site}/science/lenses`;
    await roomFor(2); // the second ask below has to follow the first at once
    const r7 = await visit(LENSES, 'page once: lenses');
    const first7 = Date.now();
    const asked7 = await askOn(r7);
    const ok7 = await answer(`${site}/science/lenses`, 'page');
    const open7 = await opens(r7, LENSES);
    const one7 = ((await agentState()).pages || []).length === 1;
    await r7.close();
    check('closing the tab ends the visit and its pass', asked7 && ok7.includes('ok=req_done') && open7 && one7 && await noPages(), `asked ${asked7} | ${ok7} | open ${open7} | one pass ${one7}`);
    const n7 = await visit(LENSES, 'page once: lenses in a new tab');
    check('the same page in a new tab is blocked again and offers to ask', reasonOf(n7.url()) === 'parent' && await blockSays(n7, 'This page was allowed once') && (await blockView(n7)).btn === 'Ask for this page', n7.url());
    // Asking again at once reaches the parent: once the parent has answered, the earlier ask no longer holds back a new one.
    const again7 = await askOn(n7);
    const gap7 = Math.round((Date.now() - first7) / 1000);
    await parent.bringToFront();
    await parentPage();
    const listed7 = await parent.$$eval('ul.reqs > li', (ls, txt) => ls.filter((li) => li.innerText.includes(txt) && li.querySelector('button[name="answer"][value="page"]')).length, `${site}/science/lenses`);
    check('asking again right after the visit reaches the parent as one new request', again7 && listed7 === 1, `asked ${again7} | listed ${listed7} | ${gap7} s after the first ask`);
    const no7 = await answer(`${site}/science/lenses`, 'no');
    check('…and the parent can answer it', no7.includes('ok=req_done'), no7);
    await n7.close();
    await ctx2.close();
  }

  // 3b. P2-416 (G11): a site the parent blocked, answered "Allow the whole site until HH:MM" instead of "permanently": it opens
  // for that time only, and "End now" sends the open page back to the block page through the normal 30-second
  // check (no test sync after "End now").
  {
    const site = 'games.kgtest.example';
    const p = await visit(`http://${site}/`, 'second blocked site');
    check('a second blocked site ends on the block page (parent)', reasonOf(p.url()) === 'parent', p.url());
    const vRoot = await blockView(p);
    check('the home page of a blocked site asks for the whole site: "Ask a parent", with no page named', vRoot.btn === 'Ask a parent' && !vRoot.why && vRoot.site === `You tried to open ${site}.`, JSON.stringify(vRoot));
    await press(p);
    check('the ask for the whole site is sent', await blockSays(p, 'Asked.', 5000), String((await blockView(p)).msg));
    await parent.bringToFront();
    await parentPage();
    const offer = await parent.$eval('form[action="/parent/request"] button[value="hour"]', (b) => ({ text: b.textContent, primary: b.className === 'btn', next: b.nextElementSibling?.value, ghost: !!b.nextElementSibling?.classList.contains('ghost') })).catch(() => ({}));
    check('parent page: "Allow the whole site until HH:MM" first, "permanently" second', /^Allow the whole site until \d\d:\d\d$/.test(offer.text || '') && offer.primary && offer.next === 'allow' && offer.ghost, JSON.stringify(offer));
    await parent.setViewport({ width: 390, height: 900 });
    check('parent page: the offer fits a phone-width window at font 20 and 110 % zoom', await fits(parent));
    await parent.setViewport({ width: 1100, height: 900 });
    await submit('form[action="/parent/request"] button[value="hour"]');
    check('parent page: "Allow the whole site until" answers it', parent.url().includes('ok=req_done'), parent.url());
    const st = await agentState();
    // P2-416 expected the site in "allow" and out of "block" here. P2-418 (G11): the agent keeps the parent's saved
    // lists as they are and sends the grant under "sites" with its time left, so a lost answer can never make it permanent.
    const grant = (st.sites || []).find((x) => x.site === site);
    check('for that time the browser gets the site as a grant with an end, and the saved lists stay as they were',
      !!grant && grant.remainingMs > 0 && grant.remainingMs <= 3600000 && st.block.includes(site) && !st.allow.includes(site),
      JSON.stringify({ sites: st.sites, allow: st.allow, block: st.block }));
    const until = (offer.text || '').slice(-5);
    const text = await parentPage();
    check('parent page: the open site is listed with its end and "End now"', text.includes(`can open all of ${site} until ${until}.`) && !!(await parent.$('form[action="/parent/request"] button[value="revoke-site"]')), until);
    await sync();
    await p.bringToFront();
    await p.waitForFunction((s) => location.href.startsWith(`http://${s}`), { timeout: 20000 }, site).catch(() => {});
    check('the waiting block page opens the site for that time', reasonOf(p.url()) === null && p.url().startsWith(`http://${site}`), p.url());
    const kept = await inExt(() => chrome.storage.local.get('kg.agentState').then((o) => o['kg.agentState'] || null));
    check('the extension keeps no grant for a while in its long-lived storage',
      !!kept && !('sites' in kept) && !('pages' in kept) && !(kept.allow || []).includes(site) && !JSON.stringify(kept).includes('remainingMs'),
      kept ? Object.keys(kept).join(',') : 'nothing stored');
    await parent.bringToFront();
    await submit('form[action="/parent/request"] button[value="revoke-site"]');
    const stEnd = await agentState();
    check('parent page: "End now" ends the grant, and the site stays on the block list',
      parent.url().includes('ok=req_done') && !(stEnd.sites || []).some((x) => x.site === site) && stEnd.block.includes(site), parent.url());
    const t0 = Date.now();
    await p.bringToFront();
    await p.waitForFunction((prefix) => location.href.startsWith(prefix), { timeout: 45000 }, ORIGIN + '/pages/blocked.html?reason=parent').catch(() => {});
    check('the open page returns to the block page by itself', reasonOf(p.url()) === 'parent', `${Math.round((Date.now() - t0) / 1000)} s, ${p.url()}`);
    await p.waitForFunction(() => document.getElementById('reqMsg').textContent.includes('ended'), { timeout: 5000 }).catch(() => {});
    const view = await p.evaluate(() => ({ msg: document.getElementById('reqMsg').textContent, btn: document.getElementById('reqBtn').hidden }));
    check('the block page says the parent ended it', view.msg === 'Your parent ended this permission. You can ask again tomorrow.' && view.btn, JSON.stringify(view));
    await p.close();
  }

  // 3d. P2-418 (G11): a site allowed for a while, then the agent out of reach. The grant keeps its own end (at most an
  // hour, held in this browser session only): when the time is up the parent's block returns without the agent, also
  // after the worker restarts, and the saved rules keep working offline. A browser restart drops a grant the extension
  // cannot confirm; when the agent answers again, its grant applies until its own end, and "End now" still ends it.
  {
    const site = 'arcade.kgtest.example', ROOT = `http://${site}/`;
    const managed = (port) => hook({ type: 'kg:core:test', op: 'set-managed', managed: { agentToken: TOKEN, agentPort: port } });
    const p = await visit(ROOT, 'arcade');
    const asked = reasonOf(p.url()) === 'parent' && await askOn(p);
    const t0 = Date.now();
    const ok = await answer(site, 'hour', (await agentNow()) + 20000);
    await sync();
    const open = await opens(p, ROOT);
    check('a site allowed until 20 s from now (agent clock) opens', asked && ok.includes('ok=req_done') && open, `${ok} | ${p.url()}`);
    await managed(DEAD_PORT);
    const off = await sync();
    check('the agent out of reach: the extension notices, and the open site keeps its own end', off?.agentOnline === false && await shows(p, ROOT), `online ${off?.agentOnline} | ${p.url()}`);
    await p.bringToFront();
    const back = await backToBlock(p, 60000);
    const s0 = Math.round((Date.now() - t0) / 1000);
    check('without the agent the end still applies: the open page returns to the block page when the time is up', back && s0 >= 18 && s0 <= 32, `${s0} s after the answer | ${p.url()}`);
    await p.goto(ROOT, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(1200);
    check('…and the site stays blocked when opened again', reasonOf(p.url()) === 'parent', p.url());
    const stopped = await restartWorker();
    const q = await visit(ROOT, 'arcade after the worker restarted');
    check('…also after the browser stops and restarts the extension\'s worker', stopped && reasonOf(q.url()) === 'parent', `worker stopped ${stopped} | ${q.url()}`);
    await q.close();
    const a = await visit('http://blocked.kgtest.example/', 'allowed site, agent out of reach');
    const b = await visit('http://games.kgtest.example/science/levers', 'blocked site, agent out of reach');
    check('without the agent the saved rules still apply: the allowed site opens, a blocked one does not',
      reasonOf(a.url()) === null && a.url().startsWith('http://blocked.kgtest.example') && reasonOf(b.url()) === 'parent', `${a.url()} | ${b.url()}`);
    await a.close(); await b.close();

    // A second grant with the offered end; the agent out of reach again; then the whole browser restarts.
    await managed(AGENT_PORT);
    const on = await sync();
    const asked2 = await askOn(p);
    const ok2 = await answer(site, 'hour');
    await sync();
    const open2 = await opens(p, ROOT);
    check('with the agent back, a second grant opens the site', on?.agentOnline === true && asked2 && ok2.includes('ok=req_done') && open2, `${ok2} | ${p.url()}`);
    await managed(DEAD_PORT);
    await sync();
    await p.close();
    await browser.close();
    browser = await puppeteer.launch(launchOptions);
    await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 }).catch(() => null);
    await sleep(1500); // Puppeteer loads the unpacked extension again after the start, which can replace the first worker
    for (const t of browser.targets().filter((x) => x.type() === 'service_worker' && x.url().startsWith(`${ORIGIN}/`))) onWorker(await t.worker().catch(() => null));
    parent = await browser.newPage();
    watch(parent, 'parent page');
    await parent.setViewport({ width: 1100, height: 900 });
    let rs = null;
    for (let i = 0; i < 10; i++) {
      rs = await inExt(async (s) => {
        const o = await chrome.storage.local.get('kg.devManaged');
        const rules = await chrome.declarativeNetRequest.getDynamicRules();
        const has = (r) => (r.condition.requestDomains || []).includes(s);
        return { port: o['kg.devManaged']?.agentPort ?? null, block: rules.some((r) => r.priority === 160 && r.action.type === 'redirect' && has(r)), allow: rules.filter((r) => r.action.type === 'allow' && has(r)).map((r) => r.priority) };
      }, site).catch((e) => ({ error: String(e).slice(0, 120) }));
      if (rs && rs.port && rs.block) break;
      await sleep(500);
    }
    check('after a browser restart without the agent: the extension\'s settings survive and the parent\'s block on the site is back in its rules',
      rs?.port === DEAD_PORT && rs?.block === true && !(rs?.allow || []).length, JSON.stringify(rs));
    const v1 = await visit(ROOT, 'arcade after a browser restart');
    const v2 = await visit('http://blocked.kgtest.example/', 'allowed site after a browser restart');
    check('after the restart the site stays blocked while the agent is out of reach; the allowed site still opens',
      reasonOf(v1.url()) === 'parent' && reasonOf(v2.url()) === null && v2.url().startsWith('http://blocked.kgtest.example'), `${v1.url()} | ${v2.url()}`);
    await v2.close();
    await managed(AGENT_PORT);
    const on2 = await sync();
    await v1.goto(ROOT, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(1200);
    check('when the agent answers again, its grant opens the site until its own end', on2?.agentOnline === true && reasonOf(v1.url()) === null && v1.url().startsWith(ROOT), v1.url());
    const end = await answer(site, 'revoke-site');
    await sync();
    await v1.goto(ROOT, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(1200);
    check('"End now" ends it, and the site is blocked again', end.includes('ok=req_done') && reasonOf(v1.url()) === 'parent', `${end} | ${v1.url()}`);
    await v1.close();
  }

  // 4. Time-is-up page: "Ask a parent" for more time, then "15 min".
  {
    await hook({ type: 'kg:core:test', op: 'set-usage', browseSec: 720 * 60 + 5 });
    const p = await visit('http://plain.kgtest.example/', 'time page');
    check('time used up: the time-is-up page', reasonOf(p.url()) === 'time', p.url());
    await press(p);
    await p.waitForSelector('#reqMsg:not([hidden])', { timeout: 5000 }).catch(() => {});
    check('time page: the request is recorded', (await p.$eval('#reqMsg', (e) => e.textContent).catch(() => '')) === 'Asked. Your parent will see it on the parent page.');
    await p.close();
    const text = await parentPage();
    check('parent page: the time request with 15 and 30 minutes', text.includes('asks for more time today') && !!(await parent.$('button[value="15"]')) && !!(await parent.$('button[value="30"]')));
    await submit('form[action="/parent/request"] button[value="15"]');
    const st = await agentState();
    check('parent page: "15 min" adds 15 minutes', st.extraMin === 15, `extraMin ${st.extraMin}`);
    await hook({ type: 'kg:core:test', op: 'set-usage', browseSec: 0, videoSec: 0 });
  }

  // 4b. P2-271 (seen on Fedora): the child waits on the time page; the parent raises the limit in the
  //     agent's panel with "Apply now" (under the times); the time page lifts by itself within seconds.
  {
    await parentPage();
    const before = await parent.$eval('#browseMin', (e) => e.value);
    const setBrowse = async (v) => {
      await parent.bringToFront(); // the parent's own tab, in front of the child's
      await parent.$eval('#browseMin', (e, x) => { e.value = x; }, String(v));
      await submit('form[action="/parent/save"] button[type=submit]'); // the first one: Apply now
    };
    await setBrowse(30);
    await sync();
    await hook({ type: 'kg:core:test', op: 'set-usage', browseSec: 60 * 60 }); // past 30 min and the 15 added above
    const kid = await visit('http://plain.kgtest.example/lift', 'time page (lift)');
    check('lift: the child waits on the time page', reasonOf(kid.url()) === 'time', kid.url());
    const firstBtn = await parent.$eval('form[action="/parent/save"] button[type=submit]', (e) => e.textContent.trim());
    check('panel: the first button under the times is "Apply now"', firstBtn === 'Apply now', firstBtn);
    const t0 = Date.now();
    await setBrowse(120);
    const landed = parent.url();
    const msg = await parent.evaluate(() => {
      const b = document.querySelector('form[action="/parent/save"] button[type=submit]');
      const m = b && b.nextElementSibling;
      return m && m.matches('p.msg') ? m.textContent.trim() : '';
    });
    check('panel: after Apply now the page lands on Apply now, the answer under it', landed.endsWith('#limits-apply') && msg === 'Saved.' && !await parent.evaluate(() => document.body.innerText.includes('It applies now.')), `${landed} | ${msg}`);
    let back = false;
    for (let i = 0; i < 60 && !back; i++) { await sleep(250); back = kid.url().startsWith('http://plain.kgtest.example/lift'); }
    check('the time page lifts by itself after the parent raises the limit in the panel', back, `${kid.url()} after ${Date.now() - t0} ms`);
    await kid.close();
    // 4c. (P2-271 review) A save with the same values in the address lands on the same address: no url
    //     change, only "complete". With no block page open to ask, the extension must still read the agent
    //     at once, not at its next 55-second read.
    await setBrowse(30);
    await sync();
    await hook({ type: 'kg:core:test', op: 'set-usage', browseSec: 60 * 60 });
    const kid2 = await visit('http://plain.kgtest.example/same', 'time page (same address)');
    check('same address: the child is on the time page again', reasonOf(kid2.url()) === 'time', kid2.url());
    await kid2.close();
    const addr = parent.url();
    await setBrowse(120);
    check('same address: the save lands on the same address as the one before', parent.url() === addr, `${addr} | ${parent.url()}`);
    await sleep(2500);
    const kid3 = await visit('http://plain.kgtest.example/same', 'open after a same-address save');
    check('a save on the same address applies at once (no block page open)', kid3.url().startsWith('http://plain.kgtest.example/same'), kid3.url());
    await kid3.close();
    await setBrowse(before);
    await hook({ type: 'kg:core:test', op: 'set-usage', browseSec: 0, videoSec: 0 });
  }

  // 5. Pause: the parent pauses for 30 min; every site shows the paused page; the PIN there ends it.
  {
    await parentPage();
    await submit('form[action="/parent/pause"] button[value="30"]');
    const st = await agentState();
    check('parent page: "30 min" pauses the internet', st.paused === true && /^\d\d:\d\d$/.test(st.pausedUntilHM || ''), st.pausedUntilHM);
    await sync();
    const pop = await visit(`${ORIGIN}/pages/popup.html`, 'popup', 800);
    const line = await pop.$eval('#now', (e) => (e.hidden ? '' : e.textContent));
    check('popup: shows the pause', line === `Paused by your parent until ${st.pausedUntilHM}.`, line);
    await pop.close();
    const p = await visit('https://www.khanacademy.org/', 'paused page');
    check('paused: even a learning site shows the paused page', reasonOf(p.url()) === 'paused', p.url());
    const title = await p.$eval('#title', (e) => e.textContent).catch(() => '');
    check('paused page: "Paused by your parent until HH:MM"', title === `Paused by your parent until ${st.pausedUntilHM}.`, title);
    check('paused page: no request button, the PIN box is there', (await p.$eval('#req', (e) => e.hidden)) && !(await p.$eval('#askBtn', (e) => e.hidden)));
    check('paused page: text fits at font 20 and 110 % zoom', await fits(p));
    await p.click('#askBtn');
    await p.type('#pin', PIN);
    await p.click('#pinForm button[type=submit]');
    await p.waitForSelector('#grants button', { timeout: 5000 }).catch(() => {});
    const btn = await p.$eval('#grants button', (e) => e.textContent).catch(() => '');
    check('paused page: the PIN offers "End the pause"', btn === 'End the pause', btn);
    await p.click('#grants button');
    await p.waitForSelector('#grantMsg:not([hidden])', { timeout: 5000 }).catch(() => {});
    const done = await p.$eval('#grantMsg', (e) => e.textContent).catch(() => '');
    const after = await agentState();
    check('paused page: the pause ends', done === 'Done. The internet is back.' && after.paused === false, done);
    await p.close();
    await sync();
    const q = await visit('http://plain.kgtest.example/', 'after pause');
    check('after the pause sites open again', reasonOf(q.url()) === null, q.url());
    await q.close();
  }

  // One video outside the catalogue, using the fixture server only. No real
  // YouTube page is contacted and no synthetic title grants a whole channel.
  {
    await parentPage();
    const playback = 'input[name="showPlayback"]';
    check('playback is off by default', !(await parent.$eval(playback,e=>e.checked)));
    await parent.click(playback);
    const screenedOnly = 'input[name="screenedOnly"]';
    if (!(await parent.$eval(screenedOnly, (e) => e.checked))) await parent.click(screenedOnly);
    await submit('form[action="/parent/save"] button[type=submit]');
    await sync();
    const popup = await visit(ORIGIN+'/pages/popup.html','child notice');
    check('the child sees the playback notice',await popup.$eval('#honestPlayback',e=>!e.hidden && !!e.textContent));
    await popup.close();
    const one = 'A0bc-def_G1', other = 'A0bc-def_G2';
    const watchURL = 'https://www.youtube.com/watch?v=';
    const rejected = JSON.parse(readFileSync(join(EXT, 'data', 'videos.json'), 'utf8')).screened.drop[0];
    if (rejected) {
      const denied = await visitBlocked(watchURL + rejected, 'rejected fixture', 'curated');
      const dReason = reasonOf(denied.url());
      const dHasVideo = new URL(denied.url()).searchParams.has('video');
      const dAskHidden = await denied.$eval('#ask', (e) => e.hidden).catch(() => false);
      check('a video that failed screening offers no exception', dReason === 'curated' && !dHasVideo && dAskHidden,
        JSON.stringify({ reason: dReason, hasVideo: dHasVideo, askHidden: dAskHidden }));
      await denied.close();
    }
    for (const [badUrl, badLabel] of [
      ['https://www.youtube.com/watch', 'missing v parameter'],
      ['https://www.youtube.com/watch?v=short', 'malformed v parameter'],
      [`${watchURL}${one}&v=${other}`, 'duplicate v parameter'],
    ]) {
      const bad = await visitBlocked(badUrl, badLabel, 'curated');
      check(`curated watch (${badLabel}) fails closed without request`,
        reasonOf(bad.url()) === 'curated' && !new URL(bad.url()).searchParams.has('video') && await bad.$eval('#ask', (e) => e.hidden),
        bad.url());
      await bad.close();
    }
    // Check unavailable screening list, forced delayed/undecided player hold, and legacy response compatibility.
    {
      await restartWorker();
      const fw = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 }).then((t) => t.worker());
      await fw.evaluate(() => {
        const orig = globalThis.fetch;
        globalThis.__kgOrigFetch = orig;
        globalThis.__kgForceFailVideos = true;
        globalThis.__kgForceDelayMs = 450;
        globalThis.__kgLegacyNoVideoReq = false;
        globalThis.fetch = async (...args) => {
          const url = String(args[0] || '');
          if (globalThis.__kgForceFailVideos && url.endsWith('/data/videos.json')) {
            await new Promise((r) => setTimeout(r, globalThis.__kgForceDelayMs));
            return Response.json({});
          }
          const res = await orig.apply(globalThis, args);
          if (globalThis.__kgLegacyNoVideoReq && ['/v1/state', '/v1/usage'].includes(new URL(res.url).pathname) && res.ok) {
            const body = await res.json();
            delete body.videoRequests;
            return Response.json(body);
          }
          return res;
        };
      });
      const holdTab = await browser.newPage();
      watch(holdTab, 'delayed unavailable list');
      await holdTab.setRequestInterception(true);
      holdTab.on('request', (req) => {
        if (req.isNavigationRequest() && req.url().startsWith('https://www.youtube.com/watch')) {
          return req.respond({ status: 200, contentType: 'text/html', body: '<!doctype html><video id="v" muted></video>' });
        }
        return req.continue();
      });
      await holdTab.goto(watchURL + one, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      const heldWhileUndecided = await holdTab.evaluate(() => {
        const v = document.getElementById('v');
        return document.documentElement.classList.contains('kg-hold') && (!v || v.paused);
      }).catch(() => true);
      await holdTab.waitForFunction((o) => location.href.startsWith(`${o}/pages/blocked.html?reason=curated`), { timeout: 12000 }, ORIGIN).catch(() => {});
      const unavailOk = reasonOf(holdTab.url()) === 'curated' && !new URL(holdTab.url()).searchParams.has('video') && await holdTab.$eval('#ask', (e) => e.hidden).catch(() => false);
      check('unavailable screening list keeps player hidden/paused while undecided and fails closed', heldWhileUndecided && unavailOk,
        JSON.stringify({ heldWhileUndecided, unavailOk, url: holdTab.url() }));
      await holdTab.close();

      await fw.evaluate(() => { globalThis.__kgForceFailVideos = false; globalThis.__kgLegacyNoVideoReq = true; });
      await sync();
      const legacyTab = await visitBlocked(watchURL + one, 'legacy state without videoRequests', 'curated');
      const legacyReqHidden = await legacyTab.$eval('#req', (e) => e.hidden).catch(() => true);
      check('legacy /v1/state lacking videoRequests hides exact-video request', reasonOf(legacyTab.url()) === 'curated' && legacyReqHidden,
        JSON.stringify({ url: legacyTab.url(), legacyReqHidden }));
      await legacyTab.close();

      await fw.evaluate(() => { globalThis.fetch = globalThis.__kgOrigFetch; delete globalThis.__kgOrigFetch; });
      await sync();
    }
    const p = await visitBlocked(watchURL + one + '&list=private-test', 'one video', 'curated');
    const pState = await p.evaluate(() => {
      const r = document.getElementById('req'), b = document.getElementById('reqBtn');
      return { reason: new URLSearchParams(location.search).get('reason'), video: new URLSearchParams(location.search).get('video'), reqShown: !!r && !r.hidden, btnShown: !!b && !b.hidden };
    });
    check('curated video offers an exact request', pState.reason === 'curated' && pState.video === one && pState.reqShown && pState.btnShown, JSON.stringify(pState));
    await press(p);
    await p.waitForSelector('#reqMsg:not([hidden])', { timeout: 5000 });
    await parent.bringToFront();
    const text = await parentPage();
    check('only the public ID goes to the parent', text.includes('youtu.be/' + one) && !text.includes('private-test') && !await parent.$('button[value="allow"]'));
    await submit('form[action="/parent/request"] button[value="video15"]');
    const st = await agentState();
    check('video permission lasts at most 15 min and never allows the site', st.videoPass?.videoId === one && st.videoPass.remainingMs > 0 && st.videoPass.remainingMs <= 900000 && !st.allow.includes('youtube.com'));
    await p.bringToFront();
    await p.waitForFunction((url) => location.href === url && document.documentElement.classList.contains('kg-watch') && !document.documentElement.classList.contains('kg-hold'), { timeout: 20000 }, watchURL + one);
    await sleep(500);
    check('approved video opens alone without the playlist', p.url() === watchURL + one, p.url());
    const played = async () => parent.$$eval('.overview details a',links=>links.map(link=>link.href));
    await sync();
    await parentPage();
    check('an open watch page by itself is absent from playback',!(await played()).length);
    await p.bringToFront();
    await p.evaluate(async ()=>{
      const holder = document.createElement('div'), video = document.createElement('video');
      holder.id = 'movie_player';
      video.className = 'html5-main-video';
      video.muted = true;
      document.body.append(holder);
      holder.append(video);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      setInterval(()=>{ctx.fillRect(0,0,10,10);},100);
      video.srcObject = canvas.captureStream(10);
      await video.play();
    });
    await p.waitForFunction(()=>document.querySelector('video')?.currentTime >= 17, {timeout:30000});
    await parent.bringToFront();
    await parentPage();
    const observed = await played();
    check('playing a visible video reports only its exact ID',observed.length===1 && observed[0]===watchURL+one,JSON.stringify(observed));
    const q = await visitBlocked(watchURL + other, 'other video', 'curated');
    check('a different video remains closed', reasonOf(q.url()) === 'curated' && new URL(q.url()).searchParams.get('video') === other, q.url());
    await q.close();
    const plist = await visitBlocked(watchURL + one + '&list=PLextra', 'playlist with approved ID', 'curated');
    check('playlist parameter receives no privilege even with approved ID', reasonOf(plist.url()) === 'curated', plist.url());
    await plist.close();
    const chan = await visit('https://www.youtube.com/@SesameStreet', 'channel page during single pass');
    const chanHasWatch = await chan.evaluate(() => document.documentElement.classList.contains('kg-chome') && !document.documentElement.classList.contains('kg-watch'));
    check('channel page receives no extra watch privilege during single pass', chanHasWatch, chan.url());
    await chan.close();
    await parent.bringToFront();
    await submit('form[action="/parent/request"] button[value="revoke-video"]');
    check('parent can end permission', !(await agentState()).videoPass);
    await p.bringToFront();
    await p.waitForFunction((prefix) => location.href.startsWith(prefix), { timeout: 26000 }, ORIGIN + '/pages/blocked.html?reason=curated');
    check('an already open watch page closes after revocation', reasonOf(p.url()) === 'curated', p.url());
    await p.waitForFunction(() => document.getElementById('reqMsg').textContent.includes('ended'), { timeout: 5000 }).catch(() => {});
    const revokedView = await p.evaluate(() => ({ msg: document.getElementById('reqMsg').textContent, btn: document.getElementById('reqBtn').hidden }));
    check('the closed page says the permission ended and offers no new request today', revokedView.msg === 'Your parent ended this permission. You can ask again tomorrow.' && revokedView.btn, JSON.stringify(revokedView));
    await parent.bringToFront();
    await parentPage();
    await parent.click(playback);
    await submit('form[action="/parent/save"] button[type=submit]');
    await sync();
    check('turning playback off removes its panel', !await parent.$('.overview details') && !(await agentState()).showPlayback);
    await p.close();

    const next=await visitBlocked(watchURL+other+'&list=private-test','watch together','curated');
    await press(next);
    await next.waitForSelector('#reqMsg:not([hidden])',{timeout:5000});
    await parent.bringToFront();
    await parentPage();
    await submit('form[action="/parent/request"] button[value="supervise"]');
    const grant=await agentState();
    check('one supervised approval signs the parent out',!!await parent.$('#pin')&&grant.access?.supervised&&grant.access.mode==='together');
    check('the supervised grant binds to just the second video',grant.videoPass?.videoId===other&&grant.videoPass.remainingMs<=900000&&!grant.allow.includes('youtube.com'));
    await sync();
    await next.bringToFront();
    await next.waitForFunction(url=>location.href===url&&document.documentElement.classList.contains('kg-watch')&&!document.documentElement.classList.contains('kg-hold'),{timeout:20000},watchURL+other);
    check('supervision drops the playlist',next.url()===watchURL+other);
    const again=await visitBlocked(watchURL+one,'previous video','curated');
    check('previously approved video stays blocked while supervising',reasonOf(again.url())==='curated');
    await again.close();
    const toolbar=await visit(ORIGIN+'/pages/popup.html','stop supervising',400);
    await toolbar.click('#backChild').catch(()=>{});
    await sleep(500);
    const ended=await agentState();
    check('child mode clears supervised permission',ended.access?.mode==='child'&&!ended.videoPass);
    if(!toolbar.isClosed())await toolbar.close();
    await next.bringToFront();
    await next.waitForFunction(prefix=>location.href.startsWith(prefix),{timeout:12000},ORIGIN+'/pages/blocked.html?reason=curated');
    check('already open video closes on supervised handoff',reasonOf(next.url())==='curated');
    await next.close();
  }

  // 5b. Two browsers, one agent (P2-418, Step 2). The child's browser A is this one, with the extension. The parent
  // uses browser B: a separate process and profile, without the extension. The child asks in A, the parent answers
  // in B, the video plays in A, and the parent ends it from B. Each end is timed from the parent's click until the
  // video in A has stopped. The bounds come from the design: a supervised watch page asks again every 3 s and the
  // browser renews its lease at most every 4 s (12 s, as for the toolbar's Return to Child above); an ordinary
  // permission's page asks every 20 s (26 s, as for the revocation above).
  {
    const watchURL = 'https://www.youtube.com/watch?v=';
    const together = 'A0bc-def_G4', ordinary = 'A0bc-def_G3';
    const profileB = join(tmpdir(), `kg-e2e-c-parent-${process.pid}`);
    mkdirSync(profileB, { recursive: true });
    const browserB = await puppeteer.launch({ headless: true, pipe: true, userDataDir: profileB,
      args: ['--no-first-run', '--no-default-browser-check', '--lang=en-GB'] });
    try {
      const pb = await browserB.newPage();
      watch(pb, 'parent browser B');
      await pb.setViewport({ width: 1100, height: 900 });
      // A muted canvas stream stands in for YouTube's player.
      const play = (pg) => pg.evaluate(async () => {
        const holder = document.createElement('div'), video = document.createElement('video');
        holder.id = 'movie_player';
        video.className = 'html5-main-video';
        video.muted = true;
        document.body.append(holder);
        holder.append(video);
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        setInterval(() => { ctx.fillRect(0, 0, 10, 10); }, 100);
        video.srcObject = canvas.captureStream(10);
        await video.play();
      });
      // Playing: the watch page is still there and its video's time still moves.
      const playing = (pg, url) => pg.evaluate(async (u) => {
        const v = document.querySelector('video');
        if (location.href !== u || !v || v.paused || v.ended) return false;
        const t = v.currentTime;
        await new Promise((r) => setTimeout(r, 300));
        return location.href === u && !v.paused && v.currentTime > t;
      }, url).catch(() => false);
      const stoppedAfter = async (pg, url, t0, ms) => {
        while (Date.now() - t0 < ms) {
          if (!await playing(pg, url)) return Date.now() - t0;
          await sleep(100);
        }
        return null;
      };
      const watching = (pg, url, ms = 20000) => pg.waitForFunction((u) => location.href === u && document.documentElement.classList.contains('kg-watch')
        && !document.documentElement.classList.contains('kg-hold'), { timeout: ms }, url).then(() => true, () => false);
      const blockedAgain = (pg, ms = 5000) => pg.waitForFunction((prefix) => location.href.startsWith(prefix), { timeout: ms },
        ORIGIN + '/pages/blocked.html?reason=curated').then(() => true, () => false);
      const minutes = (st) => `${st.limits?.videoMin}/${st.extraMin}`;

      // Watch together: asked in A, answered in B.
      const a = await visitBlocked(watchURL + together, 'two browsers: child asks', 'curated');
      const waitURL = a.url();
      await press(a).catch(() => {});
      await a.waitForSelector('#reqMsg:not([hidden])', { timeout: 5000 }).catch(() => {});
      const beforeT = await agentState();
      await signIn(pb);
      const ansT = await answerOn(pb, 'youtu.be/' + together, 'supervise');
      const grantT = await agentState();
      await shot(pb, 'step2-01-parent-browser-after-watch-together.png');
      check("two browsers: the parent's own browser approves Watch together for one video and is signed out", ansT !== 'not listed' && !!await pb.$('#pin')
        && grantT.access?.supervised && grantT.access.mode === 'together' && grantT.videoPass?.videoId === together && grantT.videoPass.remainingMs <= 900000,
        `${ansT} | ${grantT.access?.mode} | ${grantT.videoPass?.remainingMs} ms`);
      check('two browsers: Watch together adds no minutes', minutes(grantT) === minutes(beforeT) && grantT.used?.videoSec >= beforeT.used?.videoSec,
        `${minutes(beforeT)} -> ${minutes(grantT)}`);

      // The waiting page, loaded afresh during Watch together, says yes and opens the video (it used to say the time had ended).
      const w = await visit(waitURL, 'two browsers: waiting page', 300);
      const yes = await blockSays(w, 'Your parent said yes.', 5000);
      const wView = await blockView(w);
      await shot(w, 'step2-02-waiting-page-during-watch-together.png');
      const wOpens = await watching(w, watchURL + together, 16000);
      check('two browsers: during Watch together the waiting page says yes and opens the video', yes && wOpens, `${JSON.stringify(wView)} | ${w.url()}`);
      await w.close();

      // Autoplay to the next video inside the page closes it (YouTube moves on without loading a new page).
      const auto = await visit(watchURL + together, 'two browsers: autoplay', 300);
      const autoOpen = await watching(auto, watchURL + together, 15000);
      await auto.evaluate((u) => { history.pushState({}, '', u); document.dispatchEvent(new Event('yt-navigate-finish')); }, '/watch?v=' + ordinary).catch(() => {});
      const autoClosed = await blockedAgain(auto, 8000);
      check('two browsers: autoplay to the next video inside the page closes it', autoOpen && autoClosed, auto.url());
      await auto.close();

      // The approved video stays closed as an embed: in another site's frame and on its own.
      const errBeforeEmbed = errors.length;
      const host = await visit('http://plain.kgtest.example/', 'two browsers: embed', 300);
      await host.evaluate((src) => { const f = document.createElement('iframe'); f.src = src; document.body.append(f); }, 'https://www.youtube.com/embed/' + together);
      await sleep(2500);
      const framedOK = (await Promise.all(host.frames().filter((f) => f !== host.mainFrame()).map((f) => f.$('#ok').then((x) => !!x, () => false)))).some(Boolean);
      // The frame's blocked load is this check's evidence, not an error of the extension's pages, so it moves here.
      const addedE = errors.splice(errBeforeEmbed);
      const embedLog = addedE.filter((e) => e.startsWith('two browsers: embed:') && e.includes('ERR_BLOCKED_BY_CLIENT'));
      errors.push(...addedE.filter((e) => !embedLog.includes(e)));
      const lone = await visitBlocked('https://www.youtube.com/embed/' + together, 'two browsers: embed page', 'curated');
      check('two browsers: during Watch together the approved video stays closed as an embed, in a frame or on its own', !framedOK && reasonOf(lone.url()) === 'curated',
        `framed ${framedOK} | ${embedLog.length} blocked-load line(s) | ${lone.url()}`);
      await host.close();
      await lone.close();

      // Playback in A, then "Child" in B.
      await a.bringToFront();
      const aOpens = await watching(a, watchURL + together);
      await play(a).catch(() => {});
      await a.waitForFunction(() => document.querySelector('video')?.currentTime >= 5, { timeout: 15000 }).catch(() => {});
      const beforeChild = await playing(a, watchURL + together);
      await signIn(pb);
      const t0 = Date.now();
      await Promise.all([pb.waitForNavigation({ waitUntil: 'load' }), pb.click('form[action="/parent/access"] button[name="mode"][value="child"]')]);
      const stopT = await stoppedAfter(a, watchURL + together, t0, 12000);
      const closedT = await blockedAgain(a);
      const childNow = await agentState();
      await shot(a, 'step2-03-child-browser-after-child-pressed.png');
      check(`two browsers: "Child" pressed in the parent's browser stops the playing video in the child's browser within 12 s`,
        aOpens && beforeChild && stopT !== null && closedT && childNow.access?.mode === 'child' && !childNow.videoPass,
        `opened ${aOpens} | playing before ${beforeChild} | stopped after ${stopT ?? 'more than 12000'} ms | ${a.url()}`);
      await a.close();

      // An ordinary video permission: asked in A, given in B, ended in B.
      const o = await visitBlocked(watchURL + ordinary, 'two browsers: ordinary', 'curated');
      await press(o).catch(() => {});
      await o.waitForSelector('#reqMsg:not([hidden])', { timeout: 5000 }).catch(() => {});
      await signIn(pb);
      const beforeO = await agentState();
      const ansO = await answerOn(pb, 'youtu.be/' + ordinary, 'video15');
      const grantO = await agentState();
      check("two browsers: the parent's browser allows one video for at most 15 minutes, adding no minutes", ansO !== 'not listed'
        && grantO.videoPass?.videoId === ordinary && grantO.videoPass.remainingMs <= 900000 && !grantO.access?.supervised && minutes(grantO) === minutes(beforeO),
        `${ansO} | ${minutes(beforeO)} -> ${minutes(grantO)}`);
      await o.bringToFront();
      const oOpens = await watching(o, watchURL + ordinary);
      await play(o).catch(() => {});
      await o.waitForFunction(() => document.querySelector('video')?.currentTime >= 5, { timeout: 15000 }).catch(() => {});
      const beforeRevoke = await playing(o, watchURL + ordinary);
      await signIn(pb);
      const t1 = Date.now();
      const revoked = await pb.$('form[action="/parent/request"] button[value="revoke-video"]');
      if (revoked) await Promise.all([pb.waitForNavigation({ waitUntil: 'load' }), revoked.click()]);
      const stopO = await stoppedAfter(o, watchURL + ordinary, t1, 26000);
      const closedO = await blockedAgain(o);
      await o.waitForFunction(() => document.getElementById('reqMsg')?.textContent.includes('ended'), { timeout: 5000 }).catch(() => {});
      const oView = await blockView(o);
      await shot(o, 'step2-04-child-browser-after-revoke.png');
      check("two browsers: ending the permission in the parent's browser stops the playing video in the child's browser within 26 s",
        !!revoked && oOpens && beforeRevoke && stopO !== null && closedO && !(await agentState()).videoPass
        && oView.msg === 'Your parent ended this permission. You can ask again tomorrow.',
        `opened ${oOpens} | playing before ${beforeRevoke} | stopped after ${stopO ?? 'more than 26000'} ms | ${JSON.stringify(oView)}`);
      await o.close();

      // Worker restart & lost connection during active playback.
      const g5 = 'A0bc-def_G5';
      const p5 = await visitBlocked(watchURL + g5, 'two browsers: worker & offline', 'curated');
      await press(p5);
      await p5.waitForSelector('#reqMsg:not([hidden])', { timeout: 5000 });
      await signIn(pb);
      const ans5 = await answerOn(pb, 'youtu.be/' + g5, 'video15');
      await p5.bringToFront();
      const g5Open = await watching(p5, watchURL + g5);
      await play(p5).catch(() => {});
      await p5.waitForFunction(() => document.querySelector('video')?.currentTime >= 2, { timeout: 15000 }).catch(() => {});
      const g5Before = await playing(p5, watchURL + g5);
      const wStopped = await restartWorker();
      await p5.bringToFront();
      await p5.evaluate(() => window.dispatchEvent(new Event('focus')));
      await sleep(1200);
      const g5AfterWorker = await playing(p5, watchURL + g5);
      const g5Diag = await p5.evaluate(() => {
        const v = document.querySelector('video');
        return { url: location.href, hold: document.documentElement.classList.contains('kg-hold'), paused: v ? v.paused : null, ct: v ? Number(v.currentTime.toFixed(2)) : null };
      }).catch((e) => ({ err: String(e).slice(0, 80) }));
      check('single-video pass survives worker restart while agent confirms it', g5Open && g5Before && wStopped && g5AfterWorker,
        JSON.stringify({ ans5, g5Open, g5Before, wStopped, g5AfterWorker, g5Diag }));
      await hook({ type: 'kg:core:test', op: 'set-managed', managed: { agentToken: TOKEN, agentPort: DEAD_PORT } });
      await p5.bringToFront();
      const tLoss = Date.now();
      await p5.evaluate(() => window.dispatchEvent(new Event('online')));
      const stopLoss = await stoppedAfter(p5, watchURL + g5, tLoss, 10000);
      const closedLoss = await blockedAgain(p5, 5000);
      check('lost agent connection stops active single-video playback and closes watch page', g5AfterWorker && stopLoss !== null && closedLoss, String(stopLoss));
      await p5.close();
      await hook({ type: 'kg:core:test', op: 'set-managed', managed: { agentToken: TOKEN, agentPort: AGENT_PORT } });
      await sync();
      await signIn(pb);
      const rev5 = await pb.$('form[action="/parent/request"] button[value="revoke-video"]');
      if (rev5) await Promise.all([pb.waitForNavigation({ waitUntil: 'load' }), rev5.click()]);

      // Expiry during active playback (agent remainingMs capped to 3500 ms for g6).
      const g6 = 'A0bc-def_G6';
      const sw6 = await (await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 })).worker();
      await sw6.evaluate((vid) => {
        const orig = globalThis.fetch;
        globalThis.__kgExpOrigFetch = orig;
        globalThis.fetch = async (...args) => {
          const res = await orig.apply(globalThis, args);
          try {
            if (new URL(res.url).pathname === '/v1/state' && res.ok) {
              const body = await res.clone().json();
              if (body.videoPass?.videoId === vid) {
                body.videoPass.remainingMs = 3500;
                return Response.json(body);
              }
            }
          } catch {}
          return res;
        };
      }, g6);
      const p6 = await visitBlocked(watchURL + g6, 'two browsers: expiry', 'curated');
      await press(p6);
      await p6.waitForSelector('#reqMsg:not([hidden])', { timeout: 5000 });
      await signIn(pb);
      await answerOn(pb, 'youtu.be/' + g6, 'video15');
      await p6.bringToFront();
      const g6Open = await watching(p6, watchURL + g6);
      await play(p6).catch(() => {});
      await p6.waitForFunction(() => document.querySelector('video')?.currentTime >= 0.4, { timeout: 10000 }).catch(() => {});
      const g6Playing = await playing(p6, watchURL + g6);
      const tExp = Date.now();
      const stopExp = await stoppedAfter(p6, watchURL + g6, tExp, 10000);
      const closedExp = await blockedAgain(p6, 5000);
      check('single-video pass expiry stops active playback without parent revocation', g6Open && g6Playing && stopExp !== null && closedExp, String(stopExp));
      await p6.close();
      await sw6.evaluate(() => {
        if (globalThis.__kgExpOrigFetch) { globalThis.fetch = globalThis.__kgExpOrigFetch; delete globalThis.__kgExpOrigFetch; }
      }).catch(() => {});
      await signIn(pb);
      const rev6 = await pb.$('form[action="/parent/request"] button[value="revoke-video"]');
      if (rev6) await Promise.all([pb.waitForNavigation({ waitUntil: 'load' }), rev6.click()]);

      // Suspension and wake during active playback.
      const g7 = 'A0bc-def_G7';
      const p7 = await visitBlocked(watchURL + g7, 'two browsers: wake', 'curated');
      await press(p7);
      await p7.waitForSelector('#reqMsg:not([hidden])', { timeout: 5000 });
      await signIn(pb);
      await answerOn(pb, 'youtu.be/' + g7, 'video15');
      await p7.bringToFront();
      const g7Open = await watching(p7, watchURL + g7);
      await play(p7).catch(() => {});
      await p7.waitForFunction(() => document.querySelector('video')?.currentTime >= 2, { timeout: 15000 }).catch(() => {});
      const g7Playing = await playing(p7, watchURL + g7);
      await signIn(pb);
      const rev7 = await pb.$('form[action="/parent/request"] button[value="revoke-video"]');
      if (rev7) await Promise.all([pb.waitForNavigation({ waitUntil: 'load' }), rev7.click()]);
      const tWake = Date.now();
      await p7.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
      });
      const stopWake = await stoppedAfter(p7, watchURL + g7, tWake, 5000);
      const closedWake = await blockedAgain(p7, 5000);
      check('wake after suspension re-verifies pass immediately (<5 s vs 20 s timer) and stops active playback', g7Open && g7Playing && stopWake !== null && stopWake < 5000 && closedWake, String(stopWake));
      await p7.close();

      // Reports stay opt-in: playback reporting was turned off above, so two played videos leave no playback list.
      await signIn(pb);
      check('two browsers: with playback reports off, the played videos are not listed for the parent', !await pb.$('.overview details') && !(await agentState()).showPlayback);
    } finally {
      await browserB.close().catch(() => {});
      rmSync(profileB, { recursive: true, force: true });
    }
  }

  // 6. Homework time: the parent sets a window around now (a Wednesday on the agent clock).
  {
    await parentPage();
    const now = new Date((await agentState()).now);
    const mins = Number((await agentState()).now.slice(11, 13)) * 60 + Number((await agentState()).now.slice(14, 16));
    const f = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const start = f(Math.max(0, mins - 60)), end = f(Math.min(23 * 60 + 59, mins + 60));
    await parent.click('input[name="homeworkOn"]');
    await parent.$eval('#hwStart', (e, v) => { e.value = v; }, start);
    await parent.$eval('#hwEnd', (e, v) => { e.value = v; }, end);
    await submit('form[action="/parent/save"] button[type=submit]');
    const st = await agentState();
    check('parent page: homework time saved and active', parent.url().includes('ok=saved') && st.homework === true && st.homeworkEnd === end, `${start}-${end} ${now.toISOString()}`);
    await sync();
    const p = await visit('http://other.kgtest.example/', 'homework page');
    check('homework time: a site that is not for learning shows the homework page', reasonOf(p.url()) === 'homework', p.url());
    const title = await p.$eval('#title', (e) => e.textContent).catch(() => '');
    check('homework page: "Homework time until HH:MM"', title === `Homework time until ${end}.`, title);
    check('homework page: "Ask a parent" for this site', !(await p.$eval('#req', (e) => e.hidden)));
    const tiles = await p.$$eval('#tiles a', (l) => l.length).catch(() => 0);
    check('homework page: learning sites to start with', tiles > 0, `${tiles} tiles`);
    check('homework page: text fits at font 20 and 110 % zoom', await fits(p));
    await p.close();
    const q = await visit('https://www.khanacademy.org/', 'learning in homework time');
    check('homework time: a learning site opens', reasonOf(q.url()) === null, q.url());
    await q.close();
    const a = await visit('http://blocked.kgtest.example/', 'allowed in homework time');
    check('homework time: a site the parent allowed opens', reasonOf(a.url()) === null, a.url());
    await a.close();
    // P2-416: a page an adult leaves open in Parent mode closes on Return to Child. The child's page
    // names no site, offers no request and is not counted as the child's attempt.
    await parentPage();
    await submit('#access button[value="parent"]');
    await sync();
    const kept = await visit('http://other.kgtest.example/', 'page left open in Parent mode', 800);
    check('Parent mode: homework time does not hold the adult back', reasonOf(kept.url()) === null && (await agentState()).access.mode === 'parent', kept.url());
    const blockedBefore = (await hook({ type: 'kg:core:status' })).report.blocked;
    await hook({ type: 'kg:core:return-child' });
    await sync();
    await sleep(800);
    const blockedAfter = (await hook({ type: 'kg:core:status' })).report.blocked;
    const siteHidden = await kept.$eval('#site', (e) => e.hidden).catch(() => false);
    const keptTitle = await kept.$eval('#title', (e) => e.textContent).catch(() => '');
    check('Return to Child: a page left open from Parent mode closes, names no site and is not counted',
      reasonOf(kept.url()) === 'handoff' && !kept.url().includes('site=') && siteHidden && blockedAfter === blockedBefore && keptTitle === 'Child mode is back on.',
      `${kept.url()} | ${keptTitle} | blocked ${blockedBefore} -> ${blockedAfter}`);
    check('handoff page: no "Ask a parent" for the adult\'s page', await kept.$eval('#req', (e) => e.hidden).catch(() => true));
    check('handoff page: text fits at font 20 and 110 % zoom', await fits(kept));
    await kept.close();
    // P2-416: the browser may stop the worker while Parent mode is on. Return to Child must still
    // close the adult's page as a handoff, not as the child's attempt with the site named.
    await parentPage();
    await submit('#access button[value="parent"]');
    await sync();
    const left = await visit('http://other.kgtest.example/', 'page left open before the worker stopped', 800);
    const leftBefore = (await hook({ type: 'kg:core:status' })).report.blocked;
    const old = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 });
    await (await old.worker()).close();
    await sleep(500);
    const stopped = !browser.targets().includes(old);
    await hook({ type: 'kg:core:return-child' });
    const fresh = await browser.waitForTarget((t) => t !== old && t.type() === 'service_worker' && t.url().startsWith(`${ORIGIN}/`), { timeout: 15000 });
    (await fresh.worker())?.on('console', (m) => { if (m.type() === 'error') errors.push(`worker: ${m.text().slice(0, 200)}`); });
    await sync();
    await sleep(800);
    const leftAfter = (await hook({ type: 'kg:core:status' })).report.blocked;
    check('Return to Child after the browser stopped the worker: the adult\'s page closes as a handoff and is not counted',
      stopped && reasonOf(left.url()) === 'handoff' && !left.url().includes('site=') && leftAfter === leftBefore,
      `worker stopped ${stopped} | ${left.url()} | blocked ${leftBefore} -> ${leftAfter}`);
    await left.close();
  }

  // 7. No console errors on the parent page, the popup, the block pages and the worker.
  check('no console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  exitCode = results.every((r) => r.ok) ? 0 : 1;
} catch (e) {
  console.error('FAIL crash after', results.length);
} finally {
  await browser.close().catch(() => {});
  server.close(); tls.close();
  try { await fetch(`${AGENT}/__stop`); } catch { /* already stopped */ }
  agentProc.kill();
  rmSync(profile, { recursive: true, force: true });
  rmSync(certDir, { recursive: true, force: true });
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(exitCode);
