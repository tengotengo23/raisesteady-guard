import { loadPuppeteer } from '../../tools/puppeteer.mjs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const browser = await loadPuppeteer().launch({headless:true,pipe:true,args:['--disable-background-networking']});
try {
  for(const width of [1200,320]){
    const p=await browser.newPage();
    const errors=[];
    p.on('pageerror',e=>{errors.push(String(e));console.error(e)});
    p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
    p.setDefaultTimeout(4000);
    await p.setViewport({width,height:900});
    await p.goto(pathToFileURL(process.argv[2]).href);
    const text=sel=>p.$eval(sel,el=>el.textContent);
    const wait=sel=>p.waitForSelector(sel,{visible:true});
    const check=async value=>{
      await p.$eval('#mathAnswer',(el,v)=>{el.value=v},String(value));
      await p.click('#mathForm button[type=submit]');
    };
    const fits=async()=>assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await p.waitForFunction(()=>document.getElementById('mathQuestion').textContent==='3 × ? + 5 = 20');
    await fits();
    if(process.argv[3])await p.screenshot({path:join(process.argv[3],'lesson-'+width+'.png'),fullPage:true});
    await check(25);
    assert.match(await text('#mathFeedback'),/undoes adding/);
    await fits();
    await check(15);
    await check(5);
    await wait('#mathNext');
    await p.click('#mathNext');
    const problem=await text('#mathQuestion');
    const [f,b,c]=problem.match(/\d+/g).map(Number);
    await check((c-b)/f);
    await wait('#mathAgain');
    assert.equal(await text('#solo'),'1 / 1');
    await p.click('#tomorrow');
    await wait('#mathForm');
    assert.notEqual(await text('#mathQuestion'),problem);
    assert.ok(await p.$eval('#mathHint',el=>el.hidden));
    await check(0);
    await check(0);
    assert.equal(await text('#later'),'0 / 1');
    assert.equal(await text('#solo'),'1 / 2');
    await p.click('#mathSupport');
    await wait('#mathForm');
    await fits();
    for (const age of ['3-5','6-8','9-12','13-15','16-17']) {
      await p.select('#age',age);
      await wait('#mathHint');
      await p.click('#mathHint');
      assert.ok((await text('#mathFeedback')).length>15);
      await fits();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS demo',width,'all ages, hints, transfer, review, no outbound requests');
    await p.close();
  }
}finally {await browser.close()}
