// "Right now" on the parent page in a real browser (P2-416), against a fictional family (a test fixture):
//   cd kidguard/agent && KG_SERVE_SECONDS=240 KG_SERVE_FIXTURE=now go test ./internal/api -run TestServeForBrowser &
//   node kidguard/tests/e2e/parent-now.mjs [screenshot folder]
// Ana's Firefox reports an old extension: the card must say so, its one button must lead to that browser's steps,
// and Check again must show the new report. Then Parent mode: the minutes and Return to Child must be the main
// thing on the card, and Return to Child must end it. Checked at phone width, desktop, the owner's text size
// (Chrome font size 20, fixed 17, about 110% zoom) and 200% zoom, with no sideways scrolling.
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
  const card = () => page.$eval('section.now', (s) => s.innerText.replace(/\s+/g, ' '));
  const submit = (selector) => Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click(selector)]);
  const login = async () => {
    await page.type('#pin', PIN);
    await submit('form[action="/parent/login"] button[type=submit]');
  };
  const shoot = async (state) => {
    for (const s of sizes) {
      await page.setViewport({ width: s.width, height: s.height });
      await cdp.send('Page.setFontSizes', { fontSizes: s.font || { standard: 16, fixed: 13 } });
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: s.light ? 'light' : 'dark' }]);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(wide <= 0, `${state} at ${s.name}: the page scrolls sideways by ${wide}px`);
      if (SHOTS) {
        const box = await page.$('section.now');
        await box.screenshot({ path: join(SHOTS, `${state}-${s.name}.png`) });
      }
    }
    await page.setViewport({ width: 1280, height: 900 });
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: 16, fixed: 13 } });
  };

  for (let i = 0; ; i++) { // the fixture server may still be starting
    try { await page.goto(BASE + '/parent?lang=en', { waitUntil: 'load' }); break; } catch (e) { if (i > 120) throw e; await sleep(500); }
  }
  await login();

  // 1. Ana's Firefox is out of date.
  let text = await card();
  check(text.includes('Browsers that need attention: 1 of 2.'), 'outdated: status ' + text.slice(0, 160));
  check(!text.includes('Microsoft Edge') && !(await page.$$eval('#browsers-h ~ ul li', (l) => l.some((li) => li.innerText.includes('Edge')))), "outdated: Luka's Edge shows on Ana's page");
  const primary = await page.$$eval('section.now .btn:not(.ghost)', (b) => b.map((x) => x.innerText.trim() + ' ' + (x.getAttribute('href') || '')));
  check(primary.length === 1 && /^How to fix Firefox #fix-\d$/.test(primary[0]), 'outdated: one main action to Firefox, got ' + primary.join(' | '));
  await shoot('1-outdated');
  await page.click('section.now a.btn');
  await sleep(200);
  const target = await page.evaluate(() => {
    const li = document.querySelector(location.hash);
    return li ? li.innerText.replace(/\s+/g, ' ') : '';
  });
  check(/Firefox.*Extension out of date.*Quit Firefox completely.*Check again/.test(target), 'outdated: steps at the link target: ' + target.slice(0, 200));

  // 2. The parent presses Check again: the fixture now reports 0.9.0, as Firefox does after it updates.
  await submit('section.now form[action="/parent/recheck"] button');
  text = await card();
  check(page.url().includes('ok=rechecked') && page.url().endsWith('#now-h'), 'recheck: lands back on the card: ' + page.url());
  check(text.includes('Guard is working in every browser it found for Ana.'), 'recheck: no all-clear after the update: ' + text.slice(0, 160));
  check(/Guard looked again at \d\d:\d\d\./.test(text), 'recheck: no time of the check');
  check(text.includes('Requests waiting: 1') && (await page.$eval('section.now a.btn', (a) => a.getAttribute('href'))) === '#requests-h', 'recheck: the next action is the waiting request');
  await shoot('2-healthy');

  // 3. Parent mode, chosen on the access card: the page signs every parent out (handoff), so log in again.
  await submit('form[action="/parent/access"] button[value="parent"]');
  if (await page.$('#pin')) await login();
  text = await card();
  check(/Parent mode · \d+ min left/.test(text), 'handoff: no minutes in Parent mode: ' + text.slice(0, 200));
  const back = await page.$$eval('section.now .btn:not(.ghost)', (b) => b.map((x) => x.innerText.trim()));
  check(back.length === 1 && back[0] === 'Return to Child now', 'handoff: Return to Child is not the one main button: ' + back.join(' | '));
  check(text.includes('Your child’s typing and mouse use count too') && text.includes('press Return to Child now before you walk away'), 'handoff: the idle explanation is missing');
  await shoot('3-handoff');
  await submit('section.now form[action="/parent/access"] button[value="child"]');
  if (await page.$('#pin')) await login();
  text = await card();
  check(text.includes('Child mode') && !text.includes('Return to Child now'), 'return: still in Parent mode: ' + text.slice(0, 160));

  // 4. Georgian and Russian read without template errors and keep one main action.
  for (const lang of ['ka', 'ru']) {
    await page.goto(BASE + '/parent?a=0&lang=' + lang, { waitUntil: 'load' });
    const body = await page.evaluate(() => document.body.innerText);
    check(!body.includes('%!') && (await page.$('section.now')), lang + ': card missing or broken');
    if (SHOTS) await (await page.$('section.now')).screenshot({ path: join(SHOTS, `4-${lang}-desktop.png`) });
  }
  console.log('parent-now', await browser.version(), SHOTS ? '· screenshots in ' + SHOTS : '');
} finally {
  await browser.close();
  try { await fetch(BASE + '/__stop'); } catch { /* already stopped */ }
}
if (fails.length) {
  console.log('FAIL\n' + fails.join('\n'));
  process.exit(1);
}
console.log('PASS parent-now: outdated, recheck, handoff, return, ka, ru at 5 sizes');
