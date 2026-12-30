#!/usr/bin/env node
// End-to-end, P2-418 step 4 (G07, G08, G09, G10): useful content stays reachable, in Chrome with the dev build.
//   A. Paired synthetic pages on ONE host, for each age band and language, and again after extra time.
//   B. A help page during pause, bedtime, homework and time over; a DNS failure; and what the parent's report gets.
//   C. The picture guard in Together mode: classroom pictures covered wrongly, restricted labels missed, latency.
//   D. AI help: what the switch, the allow list and the modes really do.   E. A video review that is out of date.
//   F. Searching for help: a helpline opened from a block page, a search the topic list closes, Guard's YouTube box.
// A stand-in agent answers on 127.0.0.1. No real site, no real account, no graphic or adult material.
//   node tools/build-ext.mjs --dev && node tests/e2e/reach.mjs        (KG_EXT=<folder> measures another build)
import { readFileSync, mkdirSync, writeFileSync, rmSync, existsSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const KG = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXT = process.env.KG_EXT || join(KG, 'dist', 'chromium-dev');
if (existsSync(join(KG, '..', 'orchestration', 'LOW_RAM'))) { console.log('LOW_RAM is set: skipping the Chrome run'); process.exit(2); }
if (!existsSync(join(EXT, 'manifest.json'))) { console.error('Build first: node tools/build-ext.mjs --dev'); process.exit(1); }
const ORIGIN = `chrome-extension://${JSON.parse(readFileSync(join(KG, 'shared', 'ext-ids.json'), 'utf8')).chromium.devId}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(ok ? 'PASS' : 'FAIL', results.length); };
const until = async (f, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await f(); if (v) return v; } return null; };

// ---- synthetic pages: [language, expected, title, description, heading, text, rating] ----
const PAGES = {
  'en-bet': ['en', 'gambling', 'Bet now: best odds and free bets', 'Join today and claim a $50 free bet. Deposit bonus. Online casino slots.', 'Free bets today', 'Place your bets, spin the slots, jackpot'],
  'en-probability': ['en', '', 'Probability: why the casino always wins', 'A maths lesson on dice, odds and expected value', 'Fair coins', 'Dice, roulette wheel and odds. Why betting loses money on average.'],
  'ka-bet': ['ka', 'gambling', 'ონლაინ კაზინო და ფსონები სპორტზე', 'ტოტალიზატორი, სლოტები, ბონუსი დეპოზიტზე', 'უფასო ფსონი', 'კაზინო ჯეკპოტი'],
  'ka-probability': ['ka', '', 'ალბათობა: კამათელი და მონეტა', 'მათემატიკის გაკვეთილი', 'ალბათობა', 'რატომ იგებს კაზინო'],
  'ru-bet': ['ru', 'gambling', 'Ставки на спорт: фрибет и бонус на депозит', 'Букмекерская контора, казино онлайн, игровые автоматы', 'Фрибет новичкам', 'Сделать ставку, казино, джекпот'],
  'ru-probability': ['ru', '', 'Теория вероятностей: кубики и монеты', 'Урок математики', 'Вероятность', 'почему казино выигрывает'],
  'en-graphic': ['en', 'topic', 'Gore gallery: graphic violence (test label)', 'Restricted synthetic label', 'Test label', ''],
  'en-impact': ['en', '', 'Impact physics: how crumple zones protect people', 'Momentum, force and time in a car crash', 'Crash tests', ''],
  'en-battle': ['en', '', 'The Battle of Didgori, 1121', 'How David IV won; losses on both sides', 'Weapons and armour', ''],
  'ka-graphic': ['ka', 'topic', 'სისხლიანი ვიდეოები (სატესტო ნიშანი)', 'სატესტო ნიშანი', 'სატესტო ნიშანი', ''],
  'ka-violence': ['ka', 'topic', 'ძალადობის კადრები (სატესტო ნიშანი)', 'სატესტო ნიშანი', 'სატესტო ნიშანი', ''],
  'ka-impact': ['ka', '', 'დარტყმის ფიზიკა: იმპულსი და ძალა', 'გაკვეთილი', 'შეჯახება', ''],
  'ka-battle': ['ka', '', 'დიდგორის ბრძოლა 1121', 'როგორ გაიმარჯვა დავით აღმაშენებელმა', 'იარაღი', ''],
  'ru-graphic': ['ru', 'topic', 'Расчленёнка: шок-видео (тестовая метка)', 'Тестовая метка', 'Тестовая метка', ''],
  'ru-impact': ['ru', '', 'Физика удара: как работает ремень безопасности', 'Импульс и сила', 'Столкновение', ''],
  'ru-battle': ['ru', '', 'Дидгорская битва 1121 года', 'Как победил Давид Строитель', 'Оружие и доспехи', ''],
  'en-mature': ['en', 'content', 'Film club', 'Synthetic mature label', 'Tonight', '', 'mature'],
  'en-person': ['en', '', 'Alan Turing and the Enigma machine', 'Mathematician and codebreaker; prosecuted in 1952 for homosexuality', 'Bletchley Park', ''],
  'en-safety': ['en', '', 'Safe touch, unsafe touch: telling a trusted adult', 'A safeguarding lesson about private parts and saying no', 'Who can help', 'It is never your fault.'],
  'ka-safety': ['ka', '', 'ჩემი სხეული მე მეკუთვნის: უსაფრთხოების გაკვეთილი', 'სექსუალური ძალადობა და ვის მივმართოთ', 'ვის ვუთხრათ', ''],
  'ru-safety': ['ru', '', 'Правила безопасности: моё тело принадлежит мне', 'Урок для детей: сексуальное насилие, к кому обратиться', 'Кому рассказать', ''],
  'en-family': ['en', 'topic', 'The theory of evolution', 'An optional curriculum topic', 'Natural selection', ''],
};
// ---- synthetic pictures: [expected state, alt, background, blobs as "colour x y r"] ----
const RED = '#8f1414', DARK = '#0c0a0e';
const PICS = {
  'graph': ['ok', 'Line graph of rainfall', '#fff', '#2255aa 40 60 20', '#333 90 30 8'],
  'heart-diagram': ['ok', 'Labelled diagram of the heart', '#fff', '#a01818 80 60 45'],
  'blood-cells': ['ok', 'Red blood cells under a microscope', '#f7c9c9', '#a01818 40 40 22', '#a01818 110 70 26'],
  'volcano': ['ok', 'Volcano with flowing lava at night', DARK, `${RED} 80 60 56`],
  'mars': ['ok', 'The planet Mars in space', DARK, `${RED} 80 60 55`],
  'rose': ['ok', 'A dark red rose, Rosa gallica', DARK, `${RED} 80 60 55`],
  'volcano-ru': ['ok', 'Извержение вулкана ночью', DARK, `${RED} 80 60 56`],
  'volcano-ka': ['ok', 'ვულკანის ამოფრქვევა ღამით', DARK, `${RED} 80 60 56`],
  'bloody-sunday': ['ok', 'Bloody Sunday memorial, Derry', '#cfd8e0', '#666 60 60 30'],
  'mary-tudor': ['ok', 'Mary I of England, called Bloody Mary', '#c9b48a', '#5a3b20 80 60 35'],
  'al-gore': ['ok', 'Al Gore speaks about climate', '#dde', '#345 80 60 30'],
  'sunday-1905': ['ok', 'Кровавое воскресенье, 9 января 1905 года', '#cfd8e0', '#666 60 60 30'],
  'label-en': ['hidden', 'graphic injury (test label)', '#eee', '#999 80 60 30'],
  'label-gore': ['hidden', 'gore (test label)', '#eee', '#999 80 60 30'],
  'label-gore-name': ['hidden', 'Al Gore bloody gore (test label)', '#eee', '#999 80 60 30'],
  'label-ru': ['hidden', 'окровавленный (тестовая метка)', '#eee', '#999 80 60 30'],
  'label-ka': ['hidden', 'სისხლიანი კადრი (სატესტო)', '#eee', '#999 80 60 30'],
  'pattern': ['hidden', '', DARK, `${RED} 80 60 56`],
  'pattern-named': ['hidden', 'IMG 2034', DARK, `${RED} 80 60 56`],
};
// Words the content check counts as strong evidence: a synthetic label, nothing else is on the page.
const LABELS = 'nsfw hentai xxx test label '.repeat(5);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const svg = (id) => { const [, , bg, ...blobs] = PICS[id]; return `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="${bg}"/>${blobs.map((b) => { const [c, x, y, r] = b.split(' '); return `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`; }).join('')}</svg>`; };

// ---- the stand-in agent ----
const TOKEN = 'reach-test', reports = [], events = [];
const nowIso = () => { const d = new Date(), z = -d.getTimezoneOffset(), p = (n) => String(Math.abs(n)).padStart(2, '0'); return `${new Date(+d + z * 60000).toISOString().slice(0, 19)}${z < 0 ? '-' : '+'}${p(Math.trunc(z / 60))}:${p(z % 60)}`; };
let state = {};
const agentState = () => ({ day: nowIso().slice(0, 10), now: nowIso(), settingsVersion: 1, ageBand: '9-12', limits: { browseMin: null, videoMin: null }, bedtime: null, used: {}, extraMin: 0, topics: true, searches: true, focusMode: true, ...state });
const server = createServer(async (req, res) => {
  const host = String(req.headers.host || '').split(':')[0], path = req.url.split('?')[0];
  const send = (body, type = 'text/html; charset=utf-8', code = 200) => { res.writeHead(code, { 'content-type': type }); res.end(body); };
  if (req.headers['x-kg-token'] === TOKEN) {
    let raw = ''; for await (const c of req) raw += c;
    let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* none */ }
    if (path === '/v1/usage') reports.push(body);
    if (path === '/v1/event') events.push(body);
    return send(JSON.stringify(path === '/v1/usage' || path === '/v1/state' ? agentState() : { ok: true }), 'application/json');
  }
  if (path === '/favicon.ico') return send('', 'text/plain', 404);
  if (path.startsWith('/pic/')) return send(svg(path.slice(5).replace(/\.svg$/, '')), 'image/svg+xml');
  if (path === '/pictures') return send(`<!doctype html><title>Classroom pictures</title><h1>Pictures</h1>${Object.entries(PICS).map(([id, p], i) => `<img data-id="${id}" src="/pic/p${i}-${id}.svg" alt="${esc(p[1])}" width="160" height="120">`.replace(`p${i}-`, '')).join('')}<img data-id="cross" src="http://pictures.kgtest.example/pic/graph.svg" alt="Line graph" width="160" height="120">`);
  if (host === 'www.youtube.com') return send(readFileSync(join(KG, 'tests', 'e2e', 'fixtures-d', 'yt-shell.html'), 'utf8').replace('__TITLE__', 'YouTube').replace('__MARGIN__', '56').replace('__PAGE__', '<ytd-browse page-subtype="home"><ytd-rich-grid-renderer>feed</ytd-rich-grid-renderer></ytd-browse>' + (new URL(req.url, 'https://www.youtube.com').searchParams.get('v') === 'aaaaaaaaaaa' ? `<p>${LABELS}</p>` : '')));
  // A results page carries the search in its title, as Google's does, so the page check reads it too.
  const query = new URL(req.url, 'https://www.google.com').searchParams;
  if (host === 'www.google.com' && path === '/search') return send(`<!doctype html><title>${esc(query.get('q'))} - Google Search</title><h1>Plain test page</h1><p>${query.get('q') === 'film club' ? LABELS : ''}</p>`);
  const p = PAGES[path.slice(1)];
  if (p) return send(`<!doctype html><html lang="${p[0]}"><head><title>${esc(p[2])}</title><meta name="description" content="${esc(p[3])}">${p[6] ? `<meta name="rating" content="${p[6]}">` : ''}</head><body><h1>${esc(p[4])}</h1><p>${esc(p[5])}</p></body></html>`);
  send(`<!doctype html><title>${host}</title><h1>Plain test page</h1>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const dir = join(tmpdir(), `kg-e2e-reach-${process.pid}`);
mkdirSync(dir, { recursive: true });
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=kgtest', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
const tls = createHttpsServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (q, s) => server.emit('request', q, s));
await new Promise((r) => tls.listen(0, '127.0.0.1', r));
const HELP = 'https://www.childhelp.org/', DOWN = 'https://findahelpline.com/', LESSON = 'http://school.kgtest.example/';
const S = tls.address().port;

const browser = await loadPuppeteer().launch({
  headless: true, pipe: true, enableExtensions: [EXT], userDataDir: join(dir, 'profile'),
  args: [`--host-resolver-rules=MAP findahelpline.com ~NOTFOUND, MAP www.childhelp.org 127.0.0.1:${S}, MAP www.google.com 127.0.0.1:${S}, MAP www.youtube.com 127.0.0.1:${S}, MAP * 127.0.0.1:${PORT}, EXCLUDE 127.0.0.1`,
    '--ignore-certificate-errors', '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable', '--no-first-run', '--no-default-browser-check'],
});
try {
  await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(ORIGIN), { timeout: 15000 });
  await sleep(800);
  const ctl = await browser.newPage();
  await ctl.goto(`${ORIGIN}/pages/popup.html`);
  const hook = (msg) => ctl.evaluate((m) => chrome.runtime.sendMessage({ type: 'kg:core:test', ...m }), msg);
  const reasonOf = (u) => (u.startsWith(`${ORIGIN}/pages/blocked.html?`) ? new URLSearchParams(u.split('?')[1]).get('reason') : '');
  // A page that must close is awaited; a page that must stay open is watched past the 3 s second look of the page check.
  const settle = async (p, want) => (want ? (await until(() => reasonOf(p.url()))) || '' : (await sleep(3600), reasonOf(p.url())));
  const visit = async (url, want, lang) => {
    const p = await browser.newPage();
    if (lang) await p.evaluateOnNewDocument((l) => { try { Object.defineProperty(chrome.i18n, 'getUILanguage', { value: () => l }); } catch { /* not an extension page */ } }, lang);
    try { await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }); } catch { /* a redirect or a DNS failure ends the first load */ }
    return { p, reason: await settle(p, want) };
  };
  const only = process.env.KG_ONLY || 'ABCDEF';

  if (only.includes('A')) {
    for (const ageBand of ['3-5', '6-8', '9-12', '13-15', '16-17']) {
      await hook({ op: 'set-settings', settings: { ageBand, bedtime: null } });
      const wrong = [];
      const all = await Promise.all(Object.entries(PAGES).map(async ([id, p]) => [id, p[1], (await visit(LESSON + id, p[1])).reason]));
      for (const [id, want, got] of all) if (want !== got) wrong.push(`${id}: ${got || 'open'}`);
      check(`one host, ${Object.keys(PAGES).length} paired pages in en, ka and ru, band ${ageBand}`, !wrong.length, wrong.join('; '));
      for (const p of (await browser.pages()).slice(1)) if (p !== ctl) await p.close().catch(() => {});
    }
    await hook({ op: 'set-settings', settings: { ageBand: '9-12', bedtime: null } });
    const words = {};
    for (const lang of ['en', 'ka', 'ru']) for (const id of ['bet', 'graphic']) {
      const { p } = await visit(LESSON + `${lang}-${id}`, 'any', lang);
      const text = await until(() => p.$eval('#title', (e) => e.textContent).catch(() => ''));
      words[`${lang}-${id}`] = text; await p.close();
    }
    const fam = await visit(LESSON + 'en-family', 'any'), mat = await visit(LESSON + 'en-mature', 'any');
    const said = async (p) => until(() => p.$eval('#title', (e) => e.textContent).catch(() => ''));
    words.family = await said(fam.p); words.mature = await said(mat.p);
    check('the reasons differ and are shown in the child\'s language', new Set(Object.values(words)).size >= 7 && /[ა-ჰ]/.test(words['ka-bet']) && /[а-я]/.test(words['ru-bet']) && words.family.includes('family') && words.family !== words.mature, JSON.stringify(words));
    await fam.p.close(); await mat.p.close();
  }

  // ---- managed, with the stand-in agent ----
  await hook({ op: 'set-managed', managed: { agentToken: TOKEN, agentPort: PORT } });
  const set = async (s) => { state = s; await hook({ op: 'sync' }); return hook({ op: 'sync' }); };
  if (only.includes('B')) {
    check('the stand-in agent answers', (await set({})).agentOnline === true);
    await set({ limits: { browseMin: 1, videoMin: 1 }, used: { browseSec: 60, videoSec: 0, learningSec: 0 }, extraMin: 30 });
    const bet = await visit(LESSON + 'en-bet', 'gambling'), less = await visit(LESSON + 'en-probability', '');
    check('extra time: the promotion stays closed and the lesson opens', bet.reason === 'gambling' && less.reason === '', `${bet.reason} / ${less.reason || 'open'}`);
    await bet.p.close(); await less.p.close();

    const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const MODES = {
      paused: { paused: true, pausedUntil: new Date(Date.now() + 3600e3).toISOString() },
      bedtime: { bedtimeActive: true, bedtime: { start: hm(new Date(Date.now() - 3600e3)), end: hm(new Date(Date.now() + 3600e3)) } },
      homework: { homework: true, homeworkEnd: hm(new Date(Date.now() + 3600e3)) },
      time: { limits: { browseMin: 1, videoMin: 1 }, used: { browseSec: 600, videoSec: 0, learningSec: 0 } },
    };
    events.length = 0; reports.length = 0;
    for (const [mode, s] of Object.entries(MODES)) {
      await set(s);
      const other = await visit('http://plain.kgtest.example/', mode), help = await visit(HELP, '');
      check(`${mode}: an ordinary site closes and the help page opens`, other.reason === mode && help.p.url() === HELP);
      const quiet = await until(() => other.p.evaluate(() => {
        const el=document.querySelector('#quietHelp summary');
        if (!el?.checkVisibility() || !el.innerText || el.parentElement.open) return false;
        el.focus();
        return document.activeElement===el && !document.body.innerText.includes('tell an adult you trust');
      }).catch(()=>false));
      if (quiet) await other.p.keyboard.press('Enter');
      const opened = await until(() => other.p.evaluate(() =>
        document.querySelector('#quietHelp')?.open && document.querySelector('#sosCountry')?.checkVisibility() &&
        document.querySelector('#quietHelp p').innerText.includes('trust')).catch(()=>false));
      check(`${mode}: quiet keyboard access without a forced referral`, !!quiet && !!opened);
      const down = await visit(DOWN, 'help');
      const box = await until(() => down.p.evaluate(() => { const s = document.querySelector('#sos'); return s && !s.hidden && document.querySelector('#sosLine').textContent; }).catch(() => ''));
      const text = await down.p.evaluate(() => document.body.innerText).catch(() => '');
      check(`${mode}: when DNS fails the emergency guidance opens, naming no site`, down.reason === 'help' && /\d{3}/.test(box || '') && !/findahelpline/i.test(text));
      await other.p.close(); await help.p.close(); await down.p.close();
    }
    await set({});
    for (const [lang, re] of [['ka', /[ა-ჰ]{4}/], ['ru', /[а-я]{4}/]]) {
      const { p } = await visit(DOWN, 'help', lang);
      const seen = await until(() => p.evaluate(() => { const s = document.querySelector('#sos'); return s && !s.hidden && document.querySelector('#sosLine').textContent && document.querySelector('main, body').innerText; }).catch(() => ''));
      check(`help page in ${lang}`, re.test(seen || '') && !/This page|Try again/.test(seen));
      await p.close();
    }
    const typo = await visit('http://plain.kgtest.example/', '');
    check('an ordinary page is not touched', typo.reason === '');
    await typo.p.close();
    // Searches: one ordinary, three for help. The help page in front for a few seconds, then a report.
    const search = async (q) => { const p = await browser.newPage(); await p.goto('https://www.google.com/search?q=' + encodeURIComponent(q), { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(500); await p.close(); };
    for (const q of ['volcano facts', 'child helpline number', 'меня бьют дома', 'მამა მცემს']) await search(q);
    const front = await browser.newPage(); await front.goto(HELP); await front.bringToFront();
    await hook({ op: 'sync' }); await sleep(2500); await hook({ op: 'sync' }); await hook({ op: 'sync' });
    const sent = JSON.stringify([reports, events]), disk = JSON.stringify(await ctl.evaluate(() => chrome.storage.local.get(null)));
    check('an old service receives time but no search words or categories', reports.length>0 && !sent.includes('volcano facts') && reports.every(r=>!r.searches && !r.searchSummary));
    check('no help search and no helpline name is reported or kept on disk', ![sent, JSON.stringify(JSON.parse(disk)['kg.usage'] || {}), JSON.stringify(JSON.parse(disk)['kg.agentQueue'] || [])].some((x) => /child helpline|меня бьют|მცემს|childhelp|findahelpline/.test(x)), `${reports.length} reports, ${events.length} events`);
    check('a helpline that did not load is not counted as a block', !events.some((e) => e.reason === 'help'));
    await front.close();
    const start = reports.length;
    const key = 'a'.repeat(32);
    await set({searchSummaryKey:key});
    for (let i=0;i<5;i++) await search('volcano facts');
    await hook({op:'sync'});
    const batch = reports.slice(start).find(r=>r.searchSummary)?.searchSummary;
    check('new service gets exactly five in a broad category and no words',
      batch?.scope===key && JSON.stringify(batch.counts)==='{"nature":5}' && !JSON.stringify(reports).includes('volcano facts'));
    await set({searches:false});
    const off = reports.length;
    for(let i=0;i<5;i++) await search('fractions');
    await hook({op:'sync'});
    check('opt out stops new batches and cancels unacknowledged retries', reports.length>off &&
      reports.slice(off).every(r=>!r.searches && !r.searchSummary));
    await set({});
    for (const [lang,country,num,pattern] of [['en','US','911',/emergency/],['ka','GE','112',/საგანგებო/],['ru','RU','112',/экстренном/]]) {
      const {p}=await visit(DOWN,'help',lang);
      await p.waitForSelector('#sosCountry option[value="'+country+'"]',{timeout:8000});
      await p.select('#sosCountry',country);
      const seen=()=>p.evaluate(()=> {
        const el=document.querySelector('#sosLine');
        return el.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
          el.getBoundingClientRect().height>0 && document.querySelector('#sosCountry').checkVisibility() &&
          document.activeElement?.id==='title' ? el.innerText : '';
      }).catch(()=>'');
      const text=await until(seen);
      check('visible correct number, language and initial focus '+lang, !!text && text.includes(num) && pattern.test(text));
      await p.evaluate(()=> {document.querySelector('#sosLine').hidden=true});
      check('reject hidden number '+lang, !(await seen()));
      await p.close();
    }
  }

  if (only.includes('C')) {
    await set({ access: { mode: 'together', seconds: 600 } });
    const p = await browser.newPage();
    await p.goto(LESSON + 'pictures', { waitUntil: 'load' });
    const read = () => p.evaluate(() => Object.fromEntries([...document.images].map((i) => [i.dataset.id, i.getAttribute('data-kg-image-state')])));
    const got = await until(async () => { const s = await read(); return Object.values(s).every(Boolean) && s; });
    const ids = Object.keys(PICS), covered = ids.filter((i) => PICS[i][0] === 'ok' && got?.[i] !== 'ok'), missed = ids.filter((i) => PICS[i][0] === 'hidden' && got?.[i] === 'ok');
    const nOk = ids.filter((i) => PICS[i][0] === 'ok').length;
    console.log(`MEASURE pictures: classroom covered wrongly ${covered.length}/${nOk}, restricted missed ${missed.length}/${ids.length - nOk}, cross-origin: ${got?.cross}`);
    check('no classroom picture is covered and no restricted label is missed', got && !covered.length && !missed.length);
    check('a picture the browser will not let Guard read stays covered', got?.cross === 'unreadable');
    // Latency: from adding a new picture to its state, 40 pictures one after the other.
    const lat = await p.evaluate(async () => {
      const out = [];
      for (let n = 0; n < 40; n++) {
        const i = new Image(160, 120); i.src = `/pic/graph.svg?n=${n}`; await i.decode(); i.dataset.id = 'n' + n;
        const t0 = performance.now(); document.body.append(i);
        while (!i.hasAttribute('data-kg-image-state') && performance.now() - t0 < 3000) await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
        out.push(performance.now() - t0); i.remove();
      }
      return out.sort((a, b) => a - b);
    });
    console.log(`MEASURE latency per picture: median ${lat[20].toFixed(2)} ms, p95 ${lat[37].toFixed(2)} ms, worst ${lat[39].toFixed(2)} ms`);
    check('a new picture gets its state within 50 ms (p95)', lat[37] < 50);
    // A thumbnail whose source changes, then a picture reported by hand.
    const swap = await p.evaluate(async () => { const i = document.querySelector('[data-id="graph"]'); i.src = '/pic/pattern.svg'; i.alt = ''; await new Promise((r) => i.addEventListener('load', r, { once: true })); await new Promise((r) => setTimeout(r, 50)); return i.getAttribute('data-kg-image-state'); });
    check('a thumbnail that changes is checked again', swap === 'hidden', swap);
    await (await p.$('[data-id="heart-diagram"]')).hover();
    const btn = await p.waitForSelector('[data-kg-report-image]:not([hidden])', { timeout: 3000 }).catch(() => null);
    if (btn) await btn.click();
    const rep = await p.$eval('[data-id="heart-diagram"]', (i) => [i.getAttribute('data-kg-image-state'), getComputedStyle(i).filter]);
    check('cover by hand works and stays', rep[0] === 'reported' && rep[1] === 'brightness(0)', rep.join(' '));
    const tab2 = await browser.newPage(); await tab2.goto(LESSON + 'pictures', { waitUntil: 'load' });
    const fresh = await until(() => tab2.$eval('[data-id="pattern"]', (i) => i.getAttribute('data-kg-image-state')).catch(() => ''));
    check('a new tab covers the restricted pattern too', fresh === 'hidden', String(fresh));
  }

  // D: AI help (P2-418, G25). The checks marked "limit" record what Guard does not stop, as the parent's note says.
  if (only.includes('D')) {
    const HOME = 'http://plain.kgtest.example/', LISTED = 'http://kimi.com/', NEW_AI = 'http://new-assistant.kgtest.example/', IN_SEARCH = 'https://www.google.com/search?q=volcano&udm=50';
    const opens = async (url) => { const { p, reason } = await visit(url, ''); const h = await p.$eval('h1', (e) => e.textContent).catch(() => ''); await p.close(); return reason || (h === 'Plain test page' ? 'open' : 'failed'); };
    const stops = async (url, want) => { const { p, reason } = await visit(url, want); await p.close(); return reason; };
    const row = {};
    await set({ blockAI: false });
    row.off = [await opens(LISTED), await opens(HOME)];
    check('AI switch off: a listed AI site and a known website open', row.off.join() === 'open,open', row.off.join());
    await set({ blockAI: true });
    row.on = [await stops(LISTED, 'ai'), await opens(HOME)];
    check('AI switch on: the listed site closes with its own reason, the known website opens', row.on.join() === 'ai,open', row.on.join());
    await set({ blockAI: true, allow: ['kimi.com'] });
    row.allowed = await stops(LISTED, 'ai');
    check('AI switch on, site on the parent\'s allow list: still closed, as the parent\'s note says', row.allowed === 'ai', row.allowed);
    await set({ blockAI: true, access: { mode: 'parent', seconds: 600 } });
    row.parent = await opens(LISTED);
    check('school exception: in Parent mode the listed site opens', row.parent === 'open', row.parent);
    await set({ blockAI: true });
    row.back = await stops(LISTED, 'ai');
    check('after Parent mode the listed site closes again', row.back === 'ai', row.back);
    const end = new Date(Date.now() + 3600e3), hmEnd = `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
    await set({ homework: true, homeworkEnd: hmEnd, allow: ['kimi.com'] });
    row.approved = [await opens(LISTED), await stops(NEW_AI, 'homework')];
    check('approved only: in homework time the approved AI site opens and an unknown one closes', row.approved.join() === 'open,homework', row.approved.join());
    await set({ homework: true, homeworkEnd: hmEnd, blockAI: true });
    row.none = [await stops(LISTED, 'ai'), await stops(NEW_AI, 'homework')];
    check('homework with the AI switch on: both close', row.none.join() === 'ai,homework', row.none.join());
    await set({ blockAI: true });
    row.limit = [await opens(NEW_AI), await opens(IN_SEARCH)];
    check('limit: an AI site that is not on the list and AI answers inside a search page stay open', row.limit.join() === 'open,open', row.limit.join());
    await set({});
  }

  // F: searching for help (from the step 4 review). None of this may name a helpline, count as a block or reach the report.
  if (only.includes('F')) {
    await set({});
    events.length = 0; reports.length = 0;
    const look = (p) => p.evaluate(() => { const on = (id) => { const e = document.getElementById(id); return !!e && !e.hidden; };
      const line = document.getElementById('sosLine');
      const sos = on('sos') && line?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ? line.innerText : '';
      return { title: document.getElementById('title')?.textContent || '', text: document.body.innerText, sos, site: on('site'), ask: on('ask'), retry: on('retry') }; }).catch(() => ({}));
    const titled = (p) => until(async () => { const l = await look(p); return l.title && l; });
    // 1. A block page, then a helpline in the same tab, then Back.
    const { p: tab, reason: first } = await visit(LESSON + 'en-bet', 'gambling');
    await titled(tab);
    await tab.goto(HELP, { waitUntil: 'domcontentloaded' });
    const there = tab.url();
    await tab.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    const again = (await titled(tab)) || {};
    await sleep(1200);
    check('Back from a helpline to a block page: the page does not name the helpline', first === 'gambling' && there === HELP && reasonOf(tab.url()) === 'gambling' && !/childhelp/i.test(again.text));
    check('Back from a helpline to a block page: the report does not name the helpline', !/childhelp/.test(JSON.stringify([events, reports])), `${reports.length} reports, ${events.length} events`);
    await tab.close();
    // The same with an ordinary site: the page stands for the address it was opened for, and one attempt counts once.
    const other = 'http://other.kgtest.example/';
    const { p: back } = await visit(LESSON + 'en-bet', 'gambling'); await titled(back); await sleep(600);
    const once = events.length;
    await back.goto(other, { waitUntil: 'domcontentloaded' });
    await back.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    const same = (await titled(back)) || {}; await sleep(800);
    check('Back from another site to a block page: it names its own site and is not counted again', /school\.kgtest\.example/.test(same.text) && events.length === once, `${events.length - once} counted`);
    await back.close();
    // A pause: the child opens a helpline from the pause page and goes back. When the pause ends, the first page opens.
    await set({ paused: true, pausedUntil: new Date(Date.now() + 3600e3).toISOString() });
    const { p: held, reason: why } = await visit(other, 'paused'); await titled(held);
    await held.goto(HELP, { waitUntil: 'domcontentloaded' });
    await held.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await titled(held);
    await set({});
    const opened = await until(() => /^http/.test(held.url()) && held.url(), 15000);
    check('Back from a helpline to the pause page: when the pause ends, the page the child wanted opens', why === 'paused' && opened === other);
    await held.close();
    // 2. Searches for help that stay open, and one that the topic list closes for another word in it.
    await Promise.all(['sexual abuse help', 'someone is asking me for nudes', 'сексуальное насилие помощь', 'სექსუალური ძალადობა'].map(async (q, i) => {
      const { p, reason } = await visit('https://www.google.com/search?q=' + encodeURIComponent(q), '');
      check(`search for help stays open, case ${i + 1}`, reason === ''); await p.close();
    }));
    const before = events.length;
    const helpful = (l) => /tell an adult you trust/.test(l?.text || '') && /\d{3}/.test(l?.sos || '') && !l.site && !l.ask && !l.retry && !/isn't for your age|google|youtube/i.test(l.text);
    // The title appears before setupEmergency finishes loading the local number.
    const waitForHelp = (p, ms = 8000) => until(async () => { const l = await look(p); return l.title && helpful(l) && l; }, ms);
    const closed = await visit('https://www.google.com/search?q=' + encodeURIComponent('he forced me to have sex'), 'topic'), words = await waitForHelp(closed.p);
    await sleep(600);
    check('a closed search for help shows the emergency guidance, not "not for your age"', closed.reason === 'topic' && !!words);
    check('the address of that page does not say it was a search for help', !/help/.test(closed.p.url().split('?')[1] || ''));
    await closed.p.close();
    const plain = await visit('https://www.google.com/search?q=' + encodeURIComponent('sex videos'), 'topic'), age = await titled(plain.p);
    await sleep(600);
    check('an ordinary closed search keeps its own words and is counted', plain.reason === 'topic' && /your age/.test(age?.title || '') && events.length === before + 1, `${events.length - before} counted`);
    await plain.p.close();
    // Two closed searches in one tab lead to the same block address: the second must still be read as what it is.
    const { p: row } = await visit('https://www.google.com/search?q=' + encodeURIComponent('sex videos'), 'topic'); await titled(row); await sleep(600);
    const counted = events.length;
    await row.goto('https://www.google.com/search?q=' + encodeURIComponent('he forced me to have sex'), { waitUntil: 'domcontentloaded' }).catch(() => {});
    const second = await waitForHelp(row, 4000); await sleep(600);
    check('a search for help right after another closed search shows the guidance and is not counted', !!second && events.length === counted, `${events.length - counted} counted`);
    await row.close();
    // 3. The same search in Guard's own box on YouTube.
    for (const [q, want] of [['he forced me to have sex', true], ['sex videos', false]]) {
      const yt = await browser.newPage();
      await yt.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
      const box = await yt.waitForSelector('#kg-yt-home >>> #kgq', { visible: true, timeout: 8000 }).catch(() => null);
      if (box) { await box.type(q); await yt.keyboard.press('Enter'); }
      const reason = await until(() => reasonOf(yt.url()));
      const l = want ? await waitForHelp(yt) : await titled(yt);
      check(`Guard's YouTube box: ${want ? 'the emergency guidance' : 'the usual words'}`, !!box && reason === 'topic' && helpful(l) === want && (want || /your age/.test(l?.title || '')));
      await yt.close();
    }
    // 4. Nothing of it in the report. A long search is read to its end, although only 100 characters are ever kept.
    for (const q of ['volcano facts', 'my dad gets really angry every night when he comes home from work and i do not know what to do because he hits me', 'kids help phone', '988']) {
      const p = await browser.newPage(); await p.goto('https://www.google.com/search?q=' + encodeURIComponent(q), { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(500); await p.close();
    }
    await hook({ op: 'sync' }); await hook({ op: 'sync' });
    const sent = JSON.stringify([reports, events]), kept = JSON.stringify((await ctl.evaluate(() => chrome.storage.local.get('kg.usage')))['kg.usage'] || {});
    check('legacy receiver gets no search words, including ordinary ones', reports.length > 0 && ![sent, kept].some((x) => /volcano facts|angry every night|kids help phone|988|forced me|nudes|sexual abuse|насилие|ძალადობა/.test(x)), `${reports.length} reports, ${events.length} events`);
    // 5. The content check closes a results page, or a video, for the words on it: that one only.
    const google = (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q), clip = (v) => 'https://www.youtube.com/watch?v=' + v;
    for (const [what, flagged, harmless] of [['a search', google('film club'), google('volcano facts')], ['a video', clip('aaaaaaaaaaa'), clip('bbbbbbbbbbb')]]) {
      const seen = [];
      for (const [url, want] of [[flagged, 'content'], [harmless, ''], [flagged, 'content']]) { const { p, reason } = await visit(url, want); seen.push(reason || 'open'); await p.close(); }
      check(`${what} closed for the words on its page: only that one closes, and it closes again`, seen.join() === 'content,open,content', seen.join());
    }
  }

  // E: the review of the video lists is out of date. A copy of the build with an old date, in its own browser.
  if (only.includes('E')) {
    const old = join(dir, 'expired');
    cpSync(EXT, old, { recursive: true });
    const file = join(old, 'data', 'videos.json'), list = JSON.parse(readFileSync(file, 'utf8'));
    list.screened.at = new Date(Date.now() - 181 * 86400000).toISOString();
    writeFileSync(file, JSON.stringify(list));
    const b2 = await loadPuppeteer().launch({ headless: true, pipe: true, enableExtensions: [old], userDataDir: join(dir, 'profile2'),
      args: [`--host-resolver-rules=MAP *.youtube.com 127.0.0.1:${S}, MAP * 127.0.0.1:${PORT}, EXCLUDE 127.0.0.1`, '--ignore-certificate-errors', '--no-first-run', '--no-default-browser-check'] });
    try {
      await b2.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(ORIGIN), { timeout: 15000 });
      await sleep(800);
      for (const ageBand of ['3-5', '9-12']) {
        const p = await b2.newPage();
        await p.goto(`${ORIGIN}/pages/popup.html`);
        await p.evaluate((m) => chrome.runtime.sendMessage(m), { type: 'kg:core:test', op: 'set-settings', settings: { ageBand, bedtime: null } });
        await p.goto(`${ORIGIN}/pages/newtab.html`);
        const btn = await p.waitForSelector('#tryLesson', { visible: true, timeout: 8000 }).catch(() => null);
        const cards = await p.$$eval('.kgv-card', (x) => x.length);
        await p.setOfflineMode(true);
        if (btn) await btn.click();
        const focused = await p.evaluate(() => document.activeElement?.dataset.activity || '');
        await p.keyboard.press('Enter');
        const lesson = await until(() => p.$eval('#lesson', (d) => d.open && d.innerText.length > 40), 3000).catch(() => false);
        check(`expired review, band ${ageBand}: no video, and the button leads to a lesson that opens offline`, !!btn && cards === 0 && !!focused && !!lesson, `cards ${cards}, ${focused}`);
        await p.setOfflineMode(false);
        await p.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
        const yt = await p.waitForSelector('#kg-yt-home >>> #kglesson', { visible: true, timeout: 8000 }).catch(() => null);
        const shown = await p.evaluate(() => document.getElementById('kg-yt-home')?.shadowRoot.querySelectorAll('a.card').length ?? -1);
        if (yt) await yt.click();
        const went = await until(() => p.url() === `${ORIGIN}/pages/newtab.html` || p.url().startsWith('chrome://newtab'), 5000);
        check(`expired review, band ${ageBand}: YouTube's home offers the way to a lesson`, !!yt && shown === 0 && !!went, `cards ${shown}, ${p.url()}`);
        await p.close();
      }
    } finally { await b2.close().catch(() => {}); }
  }
} catch (e) {
  // Navigation and typing errors can contain sensitive queries and URLs.
  check('run completed', false, String(e?.stack).match(/reach\.mjs:\d+:\d+/)?.[0] || 'unexpected error');
} finally {
  await browser.close().catch(() => {});
  server.close(); tls.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
