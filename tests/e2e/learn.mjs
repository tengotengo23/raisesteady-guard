#!/usr/bin/env node
// Offline browser checks for the real new tab page. No build, profile or connection required.
// The extension runtime is the fixture. Serve every script, style and translation from ext/.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const browser = await loadPuppeteer().launch({ headless: true, pipe: true, args: ['--disable-background-networking'] });
const base = 'https://guard.test';
const types = { html: 'text/html', css: 'text/css', json: 'application/json', js: 'application/javascript' };
const errors = [];
try {
  for (const [lang, width, motion, scheme] of [
    ['en', 1200, 'no-preference', 'light'], ['ka', 320, 'reduce', 'dark'], ['ru', 390, 'reduce', 'light'],
  ]) {
    const p = await browser.newPage();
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
      errors.push(req.url());
      return req.abort();
    });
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
      await fits();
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
    await change({ bedtimeActive: true });
    await p.waitForSelector('#learn[hidden]');
    assert.equal(await p.$eval('#marks', el => el.hidden), true);
    await p.close();
    console.log(lang, width, 'learning shelf, five lever positions, hints, transfer, local audio PIN, resume, removal, Bible, pause and revocation passed');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
