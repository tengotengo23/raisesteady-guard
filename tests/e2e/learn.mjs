#!/usr/bin/env node
// Offline browser checks for the real new tab page. No build, profile or connection required.
// The extension runtime is the fixture. Serve every script, style and translation from ext/.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';
import { coolPair, transferPair } from '../../ext/ui/cooling.js';
import { lessonCase } from '../../ext/ui/think.js';

const browser = await loadPuppeteer().launch({ headless: true, pipe: true, args: ['--disable-background-networking'] });
const base = 'https://guard.test';
const dicts = Object.fromEntries(['en', 'ka', 'ru'].map(l => [l, JSON.parse(readFileSync(new URL('../../ext/i18n/learn.' + l + '.json', import.meta.url), 'utf8'))]));
const types = { html: 'text/html', css: 'text/css', json: 'application/json', js: 'application/javascript' };
const errors = [];
try {
  for (const [lang, width, motion, scheme] of [
    ['en', 1200, 'no-preference', 'light'], ['ka', 320, 'reduce', 'dark'], ['ru', 390, 'reduce', 'light'],
  ]) {
    const context = await browser.createBrowserContext(); // one clean profile per language: solved examples are remembered
    const p = await context.newPage();
    p.setDefaultTimeout(5000);
    await p.setViewport({ width, height: 750 });
    await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: motion }, { name: 'prefers-color-scheme', value: scheme }]);
    p.on('pageerror', error => errors.push(String(error)));
    await p.setRequestInterception(true);
    p.on('request', req => {
      const url = new URL(req.url());
      if (url.protocol === 'blob:' || req.url().startsWith('data:image/svg+xml;')) return req.continue();
      const type = types[url.pathname.split('.').pop()];
      if (url.origin === 'https://i.ytimg.com' && url.pathname === '/vi/aaaaaaaaaaa/mqdefault.jpg') {
        return req.respond({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=', 'base64') });
      }
      if (url.origin === base && url.pathname === '/favicon.ico') return req.respond({ status: 204 });
      if (url.origin === base && /^\/(pages|ui|background|i18n|data)\/[a-z.0-9-]+$/.test(url.pathname) && type) {
        const file = new URL('../../ext' + url.pathname, import.meta.url);
        return req.respond({ contentType: type + '; charset=utf-8', body: readFileSync(file) });
      }
      if (url.origin === base && /^\/ui\/fonts\/[a-z0-9-]+\.woff2$/.test(url.pathname)) {
        return req.respond({ contentType: 'font/woff2', body: readFileSync(new URL('../../agent/internal/api/web' + url.pathname.slice(3), import.meta.url)) });
      }
      errors.push(req.url());
      return req.abort();
    });
    await p.evaluateOnNewDocument(locale => { // one local voice, recorded instead of played
      window.spoken = [];
      window.voices = [{ lang: locale, localService: true }];
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
      Object.defineProperty(window, 'speechSynthesis', { value: {
        getVoices: () => window.voices,
        speak: u => window.spoken.push(u.text), cancel() { window.silenced = window.spoken.length; }, addEventListener() {},
      } });
    }, lang);
    await p.evaluateOnNewDocument(locale => {
      window.gridLoads = 0;
      window.settings = { config: { ageBand: '9-12', focusMode: false }, limits: {}, bibleAllowed: true };
      window.browser = {
        i18n: { getUILanguage: () => locale },
        runtime: {
          getURL: path => location.origin + '/' + path,
          onMessage: { addListener: fn => { window.onChange = fn; } },
          sendMessage: async ({ type, pin }) => {
            if (type === 'kg:core:pin') return { ok:pin === '2468' };
            if (type === 'kg:core:status') return window.settings;
            if (type === 'kg:focus:videos') return { videos: [{ id: 'aaaaaaaaaaa', title: 'Sample ' + (++window.gridLoads), channel: 'Example' }] };
            return null;
          },
        },
      };
    }, lang);
    await p.goto(base + '/pages/newtab.html');
    await p.waitForSelector('[data-activity="lever"]');
    await p.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
    async function fits() {
      const overflow = await p.evaluate(() => [...document.querySelectorAll('html,#lesson,#lesson button,.learn-card')]
        .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.outerHTML.slice(0, 110)));
      assert.deepEqual(overflow, [], lang + ' ' + overflow.join(', '));
    }
    // No word of a table is cut in the middle, however narrow the window. A line may end at a hyphen.
    async function wholeWords(selector) {
      const cut = await p.$eval(selector, table => [...table.querySelectorAll('th,td,caption')].filter(c => c.checkVisibility()).flatMap((cell) => {
        const node = cell.firstChild, range = document.createRange(), out = [];
        for (const word of (node?.data || '').matchAll(/[^\s-]+-?/g)) {
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (new Set([...range.getClientRects()].map(r => Math.round(r.top))).size > 1) out.push(word[0]);
        }
        return out;
      }));
      assert.deepEqual(cut, [], lang + ' cut words: ' + cut.join(', '));
    }
    await fits();
    assert.equal(await p.evaluate(() => document.documentElement.lang), lang);
    assert.equal(await p.$$eval('#learnCards a', links => links.length), 3);
    await p.click('[data-activity="lever"]');
    await p.click('#leverHint summary');
    for (const [distance, side] of ['left', 'left', 'left', 'balance', 'right'].entries()) {
      await p.$eval('#leverDistance', (slider, n) => { slider.value = n; slider.dispatchEvent(new Event('input')); }, distance + 1);
      await p.click('[data-predict="1"]');
      assert.equal(await p.$eval('#leverBeam', el => el.getAttribute('class')), side);
      assert.ok(await p.$eval('#leverResult', el => el.textContent.includes('2 × 2')));
      assert.equal(await p.$eval('#leverReal', el => el.hidden), side !== 'balance');
      if (side === 'balance') {
        await p.focus('#leverReal summary');
        await p.keyboard.press('Enter');
        assert.ok(await p.$eval('#leverReal', el => el.open && /2/.test(el.innerText) && /4/.test(el.innerText)));
      }
      await fits();
      await wholeWords('#leverTable');
    }
    await p.keyboard.press('Escape');
    await p.click('[data-activity="math"]');
    await p.type('#mathAnswer', '2');
    await p.click('#mathForm button[type="submit"]');
    assert.equal(await p.$eval('#mathNext', el => el.hidden), true);
    await p.click('#mathHint');
    const first = await p.$eval('#mathFeedback', el => el.textContent);
    await p.click('#mathHint');
    assert.notEqual(await p.$eval('#mathFeedback', el => el.textContent), first);
    await fits();
    await p.$eval('#mathAnswer', el => { el.value = '5'; });
    await p.click('#mathForm button[type="submit"]');
    await p.click('#mathNext');
    assert.equal(await p.$eval('#mathHint', el => el.hidden), true);
    await p.type('#mathAnswer', '6');
    await p.keyboard.press('Enter');
    await p.waitForSelector('#mathForm[hidden]');
    await p.click('#lesson form[method="dialog"] button');
    await p.click('[data-activity="math"]');
    await p.click('#myTask summary');
    await p.type('#factor','5');
    await p.type('#addend','8');
    await p.type('#total','43');
    await fits();
    await p.click('#taskForm button');
    for (const [input,visible] of [['7',true],['35',true],['7',false]]) {
      await p.$eval('#mathAnswer',(field,value)=>{field.value=value;},input);
      await p.click('#mathForm button[type="submit"]');
      assert.equal(await p.$eval('#mathForm',f=>!f.hidden),visible);
    }
    await p.click('#mathNext');
    assert.equal(await p.$eval('#mathHint', el=>el.hidden),true);
    assert.equal(await p.$eval('#mathQuestion', el=>el.textContent),'5 × ? + 8 = 48');
    await p.click('#lesson form[method="dialog"] button');
    // Managed next-day review. Only the skill and outcome leave the lesson.
    await p.evaluate(() => {
      window.settings.tutor=true;
      const previous=window.browser.runtime.sendMessage;
      window.events=[];
      window.browser.runtime.sendMessage=async m=>{
        if(m.type!=='kg:core:tutor')return previous(m);
        window.events.push(m);
        return {mode:'steps',review:true,skill:'groups',variant:10};
      };
      window.onChange({type:'kg:core:config-changed'});
    });
    await p.click('[data-activity="math"]');
    await p.waitForSelector('#coach:not([hidden])');
    assert.ok(await p.$eval('#mathHint',el=>el.hidden));
    await p.type('#mathAnswer','0');
    await p.keyboard.press('Enter');
    await p.waitForSelector('#mathSupport:not([hidden])');
    await p.keyboard.press('Enter');
    await fits();
    assert.deepEqual(await p.evaluate(()=>window.events), ['plan','reviewRetry'].map(event=>({type:'kg:core:tutor',event,skill:'groups'})));
    await p.evaluate(()=>{window.settings.tutor=false;window.onChange({type:'kg:core:config-changed'})});
    await p.waitForSelector('#lesson:not([open])');
    // "Which cup cools faster?" (P2-416): offline with no coach, then with the learning coach on.
    const d = dicts[lang];
    const fill = (key, vars = {}) => d[key].replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
    const text = sel => p.$eval(sel, el => el.textContent);
    const hidden = sel => p.$eval(sel, el => el.hidden);
    const focused = () => p.evaluate(() => document.activeElement.id);

    // Lever: the table follows the prediction, a wrong prediction opens the hint, and a new problem is done alone.
    await p.click('[data-activity="lever"]');
    assert.ok(await hidden('#leverTable') && await hidden('#leverAlone'));
    await p.click('[data-predict="-1"]'); // at three spaces the left side still drops
    assert.equal(await p.$eval('#leverHint', el => el.open), false);
    assert.equal(await hidden('#leverTable'), false);
    assert.deepEqual([await text('#leverRightSpaces'), await text('#leverRightEffect')], ['3', '3']);
    await p.click('#lesson form[method="dialog"] button');
    await p.click('[data-activity="lever"]');
    await p.click('[data-predict="1"]');
    assert.equal(await p.$eval('#leverHint', el => el.open), true);
    assert.equal(await text('#leverAsk'), fill('leverAsk', { blocks: 3, space: 2 }));
    await p.type('#leverAnswer', '5'); // the two numbers added together
    await p.keyboard.press('Enter');
    assert.equal(await text('#leverFeedback'), fill('leverWrong', { blocks: 3, space: 2 }));
    await p.$eval('#leverAnswer', el => { el.value = '6'; });
    await p.keyboard.press('Enter');
    assert.equal(await text('#leverFeedback'), d.th_later + ' ' + d.leverNext);
    await fits();
    await p.reload(); // A solved problem is not offered as new after a reload.
    await p.waitForSelector('[data-activity="lever"]');
    await p.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
    await p.click('[data-activity="lever"]');
    await p.click('[data-predict="1"]');
    assert.equal(await text('#leverAsk'), fill('leverAsk', { blocks: 2, space: 4 }));
    for (const [answer, next] of [['8', { blocks: 5, space: 2 }], ['10', { blocks: 3, space: 3 }]]) { // two digits fit
      await p.type('#leverAnswer', answer);
      await p.keyboard.press('Enter');
      assert.equal(await text('#leverFeedback'), d.th_first + ' ' + d.leverNext);
      await p.keyboard.press('Enter');
      assert.equal(await text('#leverAsk'), fill('leverAsk', next));
    }
    await fits();
    await p.click('#lesson form[method="dialog"] button');

    // Read aloud is offered in a lesson, reads the visible panel and can be stopped.
    await p.click('[data-activity="lever"]');
    await p.click('#readAloud');
    assert.equal(await text('#readAloud'), d.stopReading);
    assert.ok((await p.evaluate(() => window.spoken.at(-1))).length > 20);
    await p.click('#readAloud');
    assert.equal(await text('#readAloud'), d.readAloud);
    // It also stops when the lesson changes under it: another button, or the block moved to another place.
    const lessonChanges = [
      () => p.click('[data-predict="1"]'),
      () => p.$eval('#leverDistance', slider => { slider.value = 2; slider.dispatchEvent(new Event('input', { bubbles: true })); }),
    ];
    for (const [i, change] of lessonChanges.entries()) {
      await p.click('#readAloud');
      assert.equal(await text('#readAloud'), d.stopReading);
      await change();
      assert.equal(await text('#readAloud'), d.readAloud);
      assert.deepEqual(await p.evaluate(() => [window.spoken.length, window.silenced]), [i + 2, i + 2]);
    }
    await fits();
    await p.click('#lesson form[method="dialog"] button');
    // A voice that works over the network, or one for another language, is never used: the button is not there.
    for (const voices of [[{ lang, localService: false }], [{ lang: 'fr-FR', localService: true }], []]) {
      await p.evaluate(v => { window.voices = v; }, voices);
      await p.click('[data-activity="lever"]');
      assert.equal(await p.$eval('#readAloud', el => el.checkVisibility()), false, JSON.stringify(voices));
      await p.click('#lesson form[method="dialog"] button');
    }
    assert.equal(await p.evaluate(() => window.spoken.length), 3);
    await p.evaluate(l => { window.voices = [{ lang: l, localService: true }]; }, lang);

    // Shop and subject lessons: a mistake gets its own hint, then a new case alone without hints.
    const right = () => p.click('#thinkOptions button[data-right="1"]');
    const wrong = () => p.click('#thinkOptions button:not([data-right="1"])');
    for (const [card, count] of [['shop', 4], ['think', 2]]) {
      await p.click(`[data-activity="${card}"]`);
      await p.waitForSelector('#lesson[open] #think:not([hidden])');
      assert.equal(await hidden('#thinkPhase'), true);
      assert.equal(await hidden('#lessonPrivacy'), true); // the coach is off: nothing reaches the family
      await wrong();
      assert.notEqual(await text('#thinkFeedback'), '');
      assert.equal(await hidden('#thinkNext'), true);
      await fits();
      for (let i = 0; i < count; i++) {
        await right();
        await p.click('#thinkNext');
      }
      assert.equal(await text('#thinkPhase'), d.th_phase);
      const story = await text('#thinkStory');
      for (let i = 0; i < (card === 'shop' ? 2 : 1); i++) {
        await right();
        if (card === 'shop' && i === 0) await p.click('#thinkNext');
      }
      assert.equal(await text('#thinkFeedback'), d.th_first + ' ' + d.th_say);
      assert.equal(await text('#thinkNext'), d.th_another);
      await fits();
      await p.click('#thinkNext');
      assert.notEqual(await text('#thinkStory'), story);
      await p.click('#lesson form[method="dialog"] button');
    }
    async function answer(value) {
      await p.$eval('#coolAnswer', (field, v) => { field.value = v; }, String(value));
      await p.click('#coolForm button[type="submit"]');
    }
    async function rows(q) {
      await wholeWords('#coolData table');
      assert.deepEqual(await p.$$eval('#coolRows tr', trs => trs.map(tr => [...tr.children].map(c => c.textContent))),
        q.mins.map((m, i) => [String(m), q.changed[i] + ' °C', q.plain[i] + ' °C']));
      assert.equal(await p.$eval('#coolChart [data-line="plain"]', el => el.getAttribute('points').split(' ').length), q.mins.length);
    }
    await p.click('[data-activity="cool"]');
    await p.waitForSelector('#lesson[open] #cool:not([hidden])');
    assert.equal(await text('#lessonTitle'), d.cool);
    let q = coolPair('9-12', 'lid', 0);
    assert.equal(await text('#coolSetup'), fill('coolSetup_lid', { start: 60 }));
    assert.ok(await hidden('#coolData') && await hidden('#coolForm') && await hidden('#coolPhase'));
    await p.click('#coolPredChanged'); // A wrong guess still leads to the measurements.
    await p.waitForSelector('#coolData:not([hidden])');
    await rows(q);
    assert.equal(await focused(), 'coolAnswer');
    assert.equal(await text('#coolQuestion'), fill('coolAsk', { cup: d.cool_lid_plain, from: q.from, to: q.to }));
    await fits();
    await answer(q.end); // Where the cup ended up is not how much it cooled: a specific hint.
    assert.equal(await text('#coolFeedback'), fill('coolEnd', { end: q.end, begin: q.begin }));
    assert.equal(await hidden('#coolForm'), false);
    await answer(q.answer);
    assert.ok((await text('#coolFeedback')).startsWith(fill('coolRight', { n: q.answer }) + ' '));
    assert.ok((await text('#coolFeedback')).endsWith(d.coolPredNo));
    assert.equal(await hidden('#coolClaims'), false);
    await fits();
    await p.click('[data-claim="all"]');
    assert.equal(await text('#coolFeedback'), fill('coolWhy_all', { to: 20 }));
    assert.equal(await hidden('#coolNext'), true);
    await p.click('[data-claim="right"]');
    await p.waitForSelector('#coolNext:not([hidden])');
    assert.equal(await focused(), 'coolNext');
    await p.keyboard.press('Enter');
    q = coolPair('9-12', transferPair(0), 0); // A different pair, alone: no hint button.
    assert.equal(await text('#coolPhase'), d.coolAlone);
    assert.equal(await hidden('#coolHint'), true);
    assert.equal(await text('#coolSetup'), fill('coolSetup_scarf', { start: 60 }));
    await p.click('#coolPredPlain');
    await rows(q);
    await answer(q.answer);
    await p.waitForSelector('#coolAgain:not([hidden])');
    assert.ok((await text('#coolFeedback')).endsWith(d.coolPredYes + ' ' + d.coolAloneFirst));
    assert.equal(await focused(), 'coolAgain');
    await p.keyboard.press('Enter');
    assert.equal(await text('#coolSetup'), fill('coolSetup_' + transferPair(1), { start: 60 }));
    await p.keyboard.press('Escape');
    await p.waitForSelector('#lesson:not([open])');
    // With the coach on, the agent's plan picks today's numbers; only the skill and the outcome are sent.
    await p.evaluate(() => {
      window.settings.tutor = true;
      const previous = window.browser.runtime.sendMessage;
      window.events = [];
      window.coolPlan = { skill: 'cooling', mode: 'steps', review: false, variant: 7 };
      window.browser.runtime.sendMessage = async m => {
        if (m.type !== 'kg:core:tutor') return previous(m);
        window.events.push(m);
        return window.coolPlan;
      };
      document.querySelector('[data-activity="cool"]').dataset.old = '1';
      window.onChange({ type: 'kg:core:config-changed' });
    });
    async function openCool(count) {
      await p.waitForSelector('[data-activity="cool"]:not([data-old])');
      await p.click('[data-activity="cool"]');
      await p.waitForFunction(n => window.events.length === n, {}, count);
      await p.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    }
    await openCool(1);
    assert.equal(await text('#lessonPrivacy'), d.lessonPrivacy); // the child reads what the family can see
    assert.equal(await p.$eval('#lessonPrivacy', el => el.checkVisibility()), true);
    q = coolPair('9-12', 'lid', 7);
    await p.click('#coolPredPlain');
    await rows(q);
    await p.click('#coolHint');
    assert.equal(await text('#coolFeedback'), fill('coolHint', { cup: d.cool_lid_plain, from: q.from, to: q.to }));
    await answer(q.answer);
    await p.click('[data-claim="right"]');
    await p.click('#coolNext');
    q = coolPair('9-12', transferPair(7), 7);
    await p.click('#coolPredChanged');
    await rows(q);
    await answer(q.answer);
    await p.waitForFunction(() => window.events.length === 3);
    // Each "Another" brings a new table: the pair steps with the variant and the rate steps every third one.
    for (const v of [8, 9, 10]) {
      await p.click('#coolAgain');
      q = coolPair('9-12', transferPair(v), v);
      await p.click('#coolPredChanged');
      await rows(q);
      await answer(q.answer);
      await p.waitForSelector('#coolAgain:not([hidden])');
      assert.ok((await text('#coolFeedback')).endsWith(d.coolAloneFirst), `variant ${v}`);
    }
    await p.waitForFunction(() => window.events.length === 6);
    // The next day starts alone ("Back to an earlier idea"); a second try never counts as solved alone.
    await p.click('#lesson form[method="dialog"] button');
    await p.evaluate(() => { window.coolPlan = { skill: 'cooling', mode: 'practice', review: true, variant: 8 }; });
    await openCool(7);
    q = coolPair('9-12', transferPair(8), 8);
    assert.equal(await text('#coolPhase'), d.coachReview);
    assert.equal(await hidden('#coolHint'), true);
    await p.click('[data-cool-predict="same"]');
    await rows(q);
    await answer(q.end);
    assert.equal(await text('#coolFeedback'), d.coolRetry);
    await answer(q.answer);
    assert.ok((await text('#coolFeedback')).endsWith(d.coolAloneLater));
    await fits();
    // Variant 23 is the same table as variant 8, met again in a later lesson: a right first answer is memory.
    await p.click('#lesson form[method="dialog"] button');
    await p.evaluate(() => { window.coolPlan = { skill: 'cooling', mode: 'practice', review: true, variant: 23 }; });
    await openCool(9);
    assert.deepEqual(coolPair('9-12', transferPair(23), 23), q);
    await p.click('[data-cool-predict="same"]');
    await rows(q);
    await answer(q.answer);
    await p.waitForSelector('#coolAgain:not([hidden])');
    assert.ok(!(await text('#coolFeedback')).includes(d.coolAloneFirst) && !(await text('#coolFeedback')).includes(d.coolAloneLater));
    await p.waitForFunction(() => window.events.length === 10);
    assert.deepEqual(await p.evaluate(() => window.events), ['plan', 'hinted', 'first', 'first', 'first', 'first', 'plan', 'reviewRetry', 'plan', 'reviewRetry']
      .map(event => ({ type: 'kg:core:tutor', event, skill: 'cooling' })));
    await p.click('#lesson form[method="dialog"] button');
    // The shop with the coach on. Case 0 was solved above, before the coach was on; 2, 1 and 3 are still new. A
    // case solved before counts as practice, however right the first answer is, today and on the next day.
    const sent = count => p.waitForFunction(n => window.events.length === n, {}, count);
    const openShop = async (review, variant) => {
      await p.evaluate(plan => { window.events = []; window.coolPlan = plan; }, { skill: 'shop', mode: 'practice', review, variant });
      await p.click('[data-activity="shop"]');
      await sent(1);
      await p.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    };
    const bag = i => fill('th_shop_s', lessonCase('shop', true, i, '9-12').questions[0].vars);
    const solve = async () => { await right(); await p.click('#thinkNext'); await right(); };
    await openShop(false, 2);
    assert.equal(await p.$eval('#lessonPrivacy', el => el.checkVisibility()), true);
    await wrong();
    for (let i = 0; i < 4; i++) { await right(); await p.click('#thinkNext'); }
    assert.equal(await text('#thinkStory'), bag(2));
    await solve();
    await sent(3);
    await p.click('#thinkNext');
    assert.equal(await text('#thinkStory'), bag(3));
    await wrong();
    await solve();
    assert.equal(await text('#thinkFeedback'), d.th_later + ' ' + d.th_say);
    await p.click('#thinkNext');
    assert.equal(await text('#thinkStory'), bag(1)); // case 0 comes next in the list, but it is not new
    await solve();
    assert.equal(await text('#thinkFeedback'), d.th_first + ' ' + d.th_say);
    await p.click('#thinkNext'); // all four are solved now
    await solve();
    assert.equal(await text('#thinkFeedback'), d.th_seen + ' ' + d.th_say);
    await sent(6);
    const shopEvents = () => p.evaluate(() => window.events.map(m => m.type + ' ' + m.skill + ' ' + m.event + ' ' + Object.keys(m).length));
    assert.deepEqual(await shopEvents(), ['plan', 'hinted', 'first', 'retry', 'first', 'retry'].map(event => `kg:core:tutor shop ${event} 3`));
    await fits();
    await p.click('#lesson form[method="dialog"] button');
    await openShop(true, 4);
    assert.equal(await text('#thinkPhase'), d.coachReview);
    await solve();
    await sent(2);
    assert.deepEqual(await shopEvents(), ['plan', 'reviewRetry'].map(event => `kg:core:tutor shop ${event} 3`));
    await p.evaluate(() => { window.settings.tutor = false; window.onChange({ type: 'kg:core:config-changed' }); });
    await p.waitForSelector('#lesson:not([open])');
    await p.click('[data-activity="audiobook"]');
    await p.waitForSelector('#bookAdmin[open]');
    await p.evaluate(() => {
      // Two seconds of mono PCM for real local playback without network media.
      const wav = new Uint8Array(16044), d = new DataView(wav.buffer);
      const word = (i,s) => wav.set(new TextEncoder().encode(s),i);
      word(0,'RIFF'); word(8,'WAVEfmt '); word(36,'data');
      d.setUint32(4,16036,true); d.setUint32(16,16,true); d.setUint16(20,1,true);
      d.setUint16(22,1,true); d.setUint32(24,8000,true); d.setUint32(28,8000,true);
      d.setUint16(32,1,true); d.setUint16(34,8,true); d.setUint32(40,16000,true);
      const transfer = new DataTransfer();
      transfer.items.add(new File([wav],'chapter.wav',{type:'audio/wav'}));
      document.querySelector('#bookFile').files = transfer.files;
    });
    await p.type('#bookPin','0000');
    await p.click('#bookForm button');
    await p.waitForFunction(()=>!!document.querySelector('#bookStatus').textContent);
    assert.equal(await p.$eval('#bookPlayer', a=>a.hidden),true);
    await p.type('#bookPin','2468');
    await p.click('#bookForm button');
    await p.waitForFunction(()=>document.querySelector('#bookPlayer').duration === 2);
    await p.$eval('#bookPlayer', a=>{ a.currentTime=1; });
    await p.waitForFunction(()=>!document.querySelector('#bookPlayer').seeking);
    await fits();
    await p.click('#lesson form[method="dialog"] button');
    await p.waitForFunction(()=>!document.querySelector('#bookPlayer').getAttribute('src'));
    await p.click('[data-activity="audiobook"]');
    await p.waitForFunction(()=>document.querySelector('#bookPlayer').currentTime > 0.9);
    assert.equal(await p.$eval('#bookPlayer', a=>a.paused),true); // resumes the place, never starts by itself
    await p.click('#bookStart');
    assert.equal(await p.$eval('#bookPlayer', a=>a.currentTime),0);
    assert.equal(await p.$eval('#bookStart', el=>el.hidden),true);
    // Closed and opened again in the same moment: the browser reports "closed" a little later, and that must not
    // clear the lesson that has just opened (found with the keyboard, 25 Dec 2026).
    const reopen = kind => p.evaluate(async k => {
      document.querySelector('#lesson').close();
      document.querySelector(`[data-activity="${k}"]`).click();
      await new Promise(done => setTimeout(done, 100));
    }, kind);
    await reopen('shop');
    await p.click('#thinkOptions button[data-right="1"]');
    assert.equal(await text('#thinkFeedback'), d.th_yes, 'the reopened lesson answers');
    // A pause that arrives in that same moment wins: nothing opens.
    await p.evaluate(async () => {
      document.querySelector('#lesson').close();
      document.querySelector('[data-activity="shop"]').click();
      window.settings.paused = true;
      window.onChange({ type: 'kg:page:rules' });
      await new Promise(done => setTimeout(done, 100));
    });
    assert.equal(await p.$eval('#learn', el => el.hidden), true);
    assert.equal(await p.$eval('#lesson', el => el.open), false);
    await p.evaluate(() => { window.settings.paused = false; window.onChange({ type: 'kg:page:rules' }); });
    await p.waitForSelector('#learn:not([hidden]) [data-activity="audiobook"]');
    await p.click('[data-activity="audiobook"]');
    await p.waitForFunction(()=>document.querySelector('#bookPlayer').readyState > 0);
    await reopen('audiobook');
    await p.waitForFunction(()=>document.querySelector('#bookPlayer').readyState > 0);
    assert.equal(await p.$eval('#bookPlayer', a=>a.hidden),false);
    await p.click('#bookAdmin summary');
    await p.type('#bookPin','2468');
    await p.click('#bookRemove');
    await p.waitForFunction(()=>document.querySelector('#bookPlayer').hidden);
    await p.click('#lesson form[method="dialog"] button');
    await p.click('[data-activity="bible"]');
    assert.ok(await p.$eval('#bible', el => el.textContent.includes('10:25')));
    await fits();
    await p.evaluate(() => { window.settings.paused = true; window.onChange({ type: 'kg:page:rules' }); });
    await p.waitForSelector('#learn[hidden]');
    assert.equal(await p.$eval('#lesson', el => el.open), false);
    async function change(settings) {
      await p.evaluate(next => {
        Object.assign(window.settings, next);
        window.onChange({ type: 'kg:core:config-changed' });
      }, settings);
    }
    await change({ paused: false, bibleAllowed: false, libraryBlocked: true, config: { ageBand: '9-12', focusMode: true } });
    await p.waitForSelector('[data-activity="math"]');
    assert.equal(await p.$$eval('#learnCards a, [data-activity="bible"]', links => links.length), 0);
    await p.waitForSelector('#videoGrid .kgv-card');
    await p.click('#rotateVideos');
    await p.waitForFunction(()=>document.querySelector('#videoGrid .kgv-title')?.textContent==='Sample 2');
    await fits();
    assert.equal(await p.$$eval('#tiles a[href^="https://raisesteady.com/"]', links => links.length), 0);
    await change({ youtubeBlocked: true });
    await p.waitForSelector('#vids[hidden]');
    assert.equal(await p.$$eval('#videoGrid a', links => links.length), 0);
    await change({ homework: true, youtubeBlocked: false, libraryBlocked: false });
    await p.waitForSelector('#learnCards a');
    await p.waitForSelector('#marks:not([hidden])');
    assert.equal(await p.$eval('#vids', el => el.hidden), true);
    // The shelf follows the child's age: no multiplying alone at 3 to 5, and no subject cases from 13.
    const shelf = async (ageBand, more = {}) => {
      await change({ config: { ageBand, focusMode: true }, ...more });
      await p.waitForFunction(b => window.settings.config.ageBand === b, {}, ageBand);
      await p.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
      return p.$$eval('button[data-activity]', cards => cards.map(card => card.dataset.activity)); // links go to the Library
    };
    assert.deepEqual(await shelf('3-5'), ['lever', 'math', 'audiobook']);
    await p.click('[data-activity="lever"]');
    await p.click('[data-predict="1"]');
    assert.deepEqual([await hidden('#leverTable'), await hidden('#leverAlone')], [false, true]);
    await p.click('#lesson form[method="dialog"] button');
    assert.deepEqual(await shelf('13-15'), ['lever', 'cool', 'math', 'shop', 'audiobook']);
    await p.click('[data-activity="shop"]');
    for (let i = 0; i < 4; i++) { await right(); await p.click('#thinkNext'); }
    const teen = [0, 1, 2, 3].map(i => fill('th_shop_s', lessonCase('shop', true, i, '13-15').questions[0].vars));
    assert.ok(teen.includes(await text('#thinkStory')), 'the numbers grow with age');
    await fits();
    await p.click('#lesson form[method="dialog"] button');
    // The browser keeps names of examples only. The parent's erase clears them once: a solved problem is new again.
    const names = () => p.evaluate(() => JSON.parse(localStorage.getItem('kg.learn.seen')));
    const kept = await names();
    assert.ok(kept.length >= 10, String(kept));
    for (const name of kept) assert.match(name, /^(lever:\d+x\d+|shop:\d+(\/\d+){4}|(reading|writing|history|geography):\d|cool,(lid|scarf|fan|tray),\d+,\d+,\d)$/);
    await shelf('9-12', { lessonsErased: 1766620800 });
    assert.equal(await names(), null);
    await p.reload();
    await p.waitForSelector('[data-activity="lever"]');
    await p.click('[data-activity="lever"]');
    await p.click('[data-predict="1"]');
    assert.equal(await text('#leverAsk'), fill('leverAsk', { blocks: 3, space: 2 }));
    await p.type('#leverAnswer', '6');
    await p.keyboard.press('Enter');
    assert.equal(await text('#leverFeedback'), d.th_first + ' ' + d.leverNext);
    await p.click('#lesson form[method="dialog"] button');
    await shelf('6-8', { lessonsErased: 1766620800 }); // the same moment comes with every refresh
    assert.deepEqual(await names(), ['lever:3x2']);
    await change({ bedtimeActive: true });
    await p.waitForSelector('#learn[hidden]');
    assert.equal(await p.$eval('#marks', el => el.hidden), true);
    await p.close();
    console.log(lang, width, 'learning shelf by age, five lever positions, hints, transfer, cooling and shop lessons offline and with the coach, solved examples and their erasure, local audio PIN, resume, removal, Bible, pause and revocation passed');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
