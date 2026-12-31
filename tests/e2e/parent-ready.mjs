// "Check this computer before subscribing" in a real browser (P2-416), against a fictional family (a test fixture):
//   cd kidguard/agent && KG_SERVE_SECONDS=240 KG_SERVE_FIXTURE=ready go test ./internal/api -run TestServeForBrowser &
//   node kidguard/tests/e2e/parent-ready.mjs [screenshot folder]
// A family build of Guard whose RaiseSteady is a test server on loopback. Luka (13–15) has online hints allowed, a
// trial pass and one practice round, so every line on this computer is done and the card suggests asking RaiseSteady.
// The parent opens the card and asks with the keyboard alone; the answer must show its time and say online hints are
// ready. Ana (6–8) keeps learning on this computer: her card has no price and no button. Checked at phone width,
// desktop, the owner's text size (Chrome font size 20, fixed 17, about 110% zoom) and 200% zoom, with no sideways
// scrolling, and in Georgian and Russian.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const puppeteer = loadPuppeteer();
const BASE = process.env.KG_URL || 'http://127.0.0.1:47615';
const PIN = '2468';
const SHOTS = process.argv[2] || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const check = (ok, what) => { if (!ok) fails.push(what); };

const sizes = [
  { name: 'phone', width: 390, height: 844, font: null },
  { name: 'desktop', width: 1280, height: 900, font: null },
  { name: 'desktop-light', width: 1280, height: 900, font: null, light: true },
  { name: 'owner-text', width: 1164, height: 820, font: { standard: 20, fixed: 17 } }, // 1280 at about 110%
  { name: 'zoom-200', width: 640, height: 450, font: null }, // a 1280 window at 200%
];

const browser = await puppeteer.launch({ headless: true, pipe: true, args: ['--disable-background-networking'] });
try {
  const page = await browser.newPage();
  const cdp = await page.createCDPSession();
  const card = () => page.$eval('#ready', (s) => s.innerText.replace(/\s+/g, ' '));
  const submit = (selector) => Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click(selector)]);
  const shoot = async (state) => {
    for (const s of sizes) {
      await page.setViewport({ width: s.width, height: s.height });
      await cdp.send('Page.setFontSizes', { fontSizes: s.font || { standard: 16, fixed: 13 } });
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: s.light ? 'light' : 'dark' }]);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(wide <= 0, `${state} at ${s.name}: the page scrolls sideways by ${wide}px`);
      if (SHOTS) await (await page.$('#ready')).screenshot({ path: join(SHOTS, `${state}-${s.name}.png`) });
    }
    await page.setViewport({ width: 1280, height: 900 });
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: 16, fixed: 13 } });
  };
  // Tab until the element is focused, as a parent without a mouse would; false if it is never reached.
  const tabTo = async (selector) => {
    for (let i = 0; i < 250; i++) {
      await page.keyboard.press('Tab');
      if (await page.evaluate((sel) => document.activeElement === document.querySelector(sel), selector)) return true;
    }
    return false;
  };
  const ring = (selector) => page.$eval(selector, (e) => e.matches(':focus-visible') && getComputedStyle(e).outlineStyle !== 'none');

  for (let i = 0; ; i++) { // the fixture server may still be starting
    try { await page.goto(BASE + '/parent?lang=en', { waitUntil: 'load' }); break; } catch (e) { if (i > 120) throw e; await sleep(500); }
  }
  await page.type('#pin', PIN);
  await submit('form[action="/parent/login"] button[type=submit]');

  // 1. Luka's page: the card is closed until the parent opens it, and everything on this computer is done.
  await page.goto(BASE + '/parent?lang=en&a=1', { waitUntil: 'load' });
  check(await page.$eval('#ready', (d) => !d.open), '1: the card is open before the parent asks for it');
  check(await tabTo('#ready > summary'), '1: the card heading cannot be reached with Tab');
  check(await ring('#ready > summary'), '1: the card heading shows no focus ring');
  await page.keyboard.press('Enter');
  check(await page.$eval('#ready', (d) => d.open), '1: Enter on the heading did not open the card');
  let text = await card();
  check(text.includes('Everything on this computer is ready for Luka') && text.includes('Not asked yet'), '1: ' + text.slice(0, 240));
  check(text.includes('USD 7 a month') && text.includes('What is sent') && text.includes('To cancel'), '1: cost, what is sent or how to cancel missing');
  await shoot('1-before');

  // 2. Ask RaiseSteady now, from the keyboard: the page lands on the open card with the answer and its time.
  check(await tabTo('#ready form button'), '2: Ask RaiseSteady now cannot be reached with Tab');
  check(await ring('#ready form button'), '2: Ask RaiseSteady now shows no focus ring');
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.keyboard.press('Enter')]);
  check(page.url().endsWith('&sec=ready#ready'), '2: did not land on the card: ' + page.url());
  check(await page.$eval('#ready', (d) => d.open), '2: the answer did not open the card');
  text = await card();
  check(/Confirmed this computer at \d\d:\d\d/.test(text) && text.includes('Online hints are ready for Luka on this computer.'), '2: ' + text.slice(0, 240));
  await shoot('2-confirmed');

  // 3. Ana, 6–8, practises on this computer only: no price, no button.
  await page.goto(BASE + '/parent?lang=en&a=0&sec=ready', { waitUntil: 'load' });
  text = await card();
  check(text.includes('Ana practises on this computer only') && !text.includes('USD') && !(await page.$('#ready form')), '3: ' + text.slice(0, 240));
  if (SHOTS) await (await page.$('#ready')).screenshot({ path: join(SHOTS, '3-younger-desktop.png') });

  // 4. Georgian and Russian read without template errors or missing words, with the same one button.
  for (const lang of ['ka', 'ru']) {
    await page.goto(BASE + '/parent?a=1&sec=ready&lang=' + lang, { waitUntil: 'load' });
    text = await card();
    check(!text.includes('%!') && !text.includes('ready_') && (await page.$$('#ready form button')).length === 1, lang + ': ' + text.slice(0, 160));
    if (SHOTS) await (await page.$('#ready')).screenshot({ path: join(SHOTS, `4-${lang}-desktop.png`) });
    await page.setViewport({ width: 390, height: 844 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(wide <= 0, `${lang} at phone width: the page scrolls sideways by ${wide}px`);
    if (SHOTS) await (await page.$('#ready')).screenshot({ path: join(SHOTS, `4-${lang}-phone.png`) });
    await page.setViewport({ width: 1280, height: 900 });
  }
  console.log('parent-ready', await browser.version(), SHOTS ? '· screenshots in ' + SHOTS : '');
} finally {
  await browser.close();
  try { await fetch(BASE + '/__stop'); } catch { /* already stopped */ }
}
if (fails.length) {
  console.log('FAIL\n' + fails.join('\n'));
  process.exit(1);
}
console.log('PASS parent-ready: keyboard, before and after asking, younger child, ka, ru at 5 sizes');
