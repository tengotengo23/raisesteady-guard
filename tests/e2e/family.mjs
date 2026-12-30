// Test the standalone options page using a simulated runtime, without contacting any external site.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const browser = await loadPuppeteer().launch({headless:true,pipe:true,args:['--disable-background-networking']});
const root = 'https://guard.test';
const read = path => readFileSync(new URL('../../ext/' + path, import.meta.url));
const types = { html:'text/html', css:'text/css', js:'application/javascript', json:'application/json' };
const errors = [];
try {
  for (const [lang,width] of [['en',1100],['ka',320],['ru',390]]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(5500);
    await page.setViewport({width,height:780});
    await page.setRequestInterception(true);
    const requests = [];
    const blog = 'https://raisesteady.com' + (lang === 'en' ? '' : '/' + lang) + '/blogs';
    page.on('pageerror', e => errors.push(String(e)));
    page.on('request', req => {
      const u = new URL(req.url());
      if (u.protocol === 'data:') return req.continue();
      const type = types[u.pathname.split('.').pop()];
      if (u.origin === root && type && /^\/(pages|ui|background|i18n)\/[a-z0-9.-]+$/.test(u.pathname))
        return req.respond({contentType:type+'; charset=utf-8',body:read(u.pathname.slice(1))});
      if (u.origin === root && u.pathname === '/favicon.ico') return req.respond({status:204});
      if (u.origin === root && /^\/ui\/fonts\/[a-z0-9-]+\.woff2$/.test(u.pathname))
        return req.respond({contentType:'font/woff2',body:readFileSync(new URL('../../agent/internal/api/web' + u.pathname.slice(3), import.meta.url))});
      requests.push(req.url());
      const headers = { 'access-control-allow-origin':'*' };
      if (u.href === blog) {
        const hasPart = ['one','two','three','four'].map((slug,i) => ({
          '@type':'BlogPosting',url:blog+'/'+slug,headline:lang+' & '+slug,datePublished:'2025-02-0'+(i+1)
        }));
        return req.respond({headers,contentType:'text/html',body:'<script type="application/ld+json">'+JSON.stringify({'@type':'CollectionPage',hasPart})+'</script>'});
      }
      if (u.href === 'https://raisesteady.com/guard/news.json')
        return req.respond({headers,contentType:'application/json',body:'{"v":1,"items":[]}'});
      errors.push(req.url());
      return req.abort();
    });
    await page.evaluateOnNewDocument((locale,bands) => {
      const store = {newsChoice:'on'};
      window.browser = {
        storage:{local:{get:async()=>structuredClone(store),set:async v=>Object.assign(store,v)}},
        i18n:{getUILanguage:()=>locale},
        runtime:{
          getURL:path=>location.origin+'/'+path,
          sendMessage:async msg=>{
            (window.asked ||= []).push(msg.type);
            if (msg.type === 'kg:core:status') return {standalone:true,hasPin:true,config:{ageBand:'9-12'},bands,used:{browseSec:0,videoSec:0}};
            if (msg.type === 'kg:core:settings-get') return {ok:msg.pin === '2468',settings:{}};
            if (msg.type === 'kg:core:settings-save') { window.saved = msg.settings; return {ok:true,settings:msg.settings}; }
            throw new Error(msg.type);
          }
        }
      };
    },lang,JSON.parse(read('data/age-bands.json')).bands);
    await page.goto(root+'/pages/options.html');
    await page.waitForSelector('#lockPin',{visible:true});
    assert.equal(requests.length,0);
    await page.type('#lockPin','2468');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#blogList li:nth-child(3) a',{visible:true});
    const links = () => page.$$eval('#blogList li a', nodes=>nodes.map(n=>n.href));
    assert.deepEqual(await links(),['four','three','two'].map(s=>blog+'/'+s));
    assert.equal(await page.$eval('#blogList a', a=>a.textContent),lang+' & four');
    await page.click('#blogList button');
    await page.waitForFunction(()=>document.querySelector('#blogList a').href.endsWith('/three'));
    await page.click('#newsOff');
    await page.waitForSelector('#blogBox',{hidden:true});
    await page.click('#newsOn');
    await page.waitForSelector('#blogBox',{visible:true});
    assert.deepEqual(await links(),['three','two','one'].map(s=>blog+'/'+s));
    assert.equal(requests.filter(url=>url===blog).length,1);
    for (const id of ['blockAI','screenedOnly','bibleAllowed']) await page.click('#'+id);
    await page.$eval('#form',form=>form.requestSubmit());
    await page.waitForFunction(()=>window.saved?.blockAI && window.saved?.screenedOnly && window.saved?.bibleAllowed);
    assert.ok(await page.$('a[href^="mailto:info@raisesteady.com"]'));
    // Ideas, content reports and private problem reports are drafts in the parent's own email app (P2-418). A local
    // list stands in for that app, so nothing is sent. Guard hands over an address and a subject and does nothing else.
    await page.evaluate(()=>{
      window.drafts = [];
      document.addEventListener('click',e=>{ const a=e.target.closest('a[href^="mailto:"]'); if (a) { e.preventDefault(); window.drafts.push(a.href); } },true);
    });
    const quiet = async () => [requests.length, await page.evaluate(()=>JSON.stringify([window.asked,localStorage.length,location.href]))];
    const before = await quiet();
    for (const [key,subject] of [['idea','idea'],['content','content report'],['concern','private report']]) {
      await page.click('a[data-i18n="'+key+'"]');
      const draft = new URL(await page.evaluate(()=>window.drafts.at(-1)));
      assert.equal(draft.protocol+draft.pathname,'mailto:info@raisesteady.com');
      assert.deepEqual([...draft.searchParams],[['subject','RaiseSteady Guard '+subject]]);
    }
    assert.equal(await page.evaluate(()=>window.drafts.length),3);
    assert.deepEqual(await quiet(),before,lang+' a draft leaves the page, its storage and the network alone');
    assert.ok(await page.$('a[href^="https://github.com/"]'));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true,lang+' overflow');
    await page.close();
    console.log('PASS parent options',lang,width);
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
