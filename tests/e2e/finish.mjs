// Local Chrome fixture. Advance only the standalone test worker's clock.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const port=47619, agent='http://127.0.0.1:'+port;
const token='a1'.repeat(32), pin='2468';
const origin='chrome-extension://'+JSON.parse(readFileSync('shared/ext-ids.json')).chromium.devId;
const proc=spawn('go',['test','-count=1','-run','^TestServeForE2E$','./internal/api'],{
  cwd:'agent',stdio:'inherit',env:{...process.env,KG_E2E_SECONDS:'110',KG_E2E_FINISH:'1',KG_E2E_PORT:String(port)},
});
let browser,up=false;
try {
  for(let n=0;n<150&&!up;n++){
    try{up=(await fetch(agent+'/parent')).ok}catch{await wait(250)}
  }
  assert.ok(up,'local agent did not start');
  browser=await loadPuppeteer().launch({headless:true,pipe:true,enableExtensions:[resolve('dist/chromium-dev')],
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--lang=en-GB']});
  const sw=await browser.waitForTarget(t=>t.type()==='service_worker'&&t.url().startsWith(origin));
  const worker=await sw.worker();
  const panel=await browser.newPage();
  await panel.goto(origin+'/pages/options.html');
  const send=(type,data={})=>panel.evaluate(m=>chrome.runtime.sendMessage(m),{type:'kg:core:'+type,...data});
  const status=()=>send('status');
  const issue=async reason=>{
    const p=await browser.newPage();
    p.setDefaultTimeout(5000);
    await p.setViewport({width:340,height:850});
    await p.goto(origin+'/pages/blocked.html?reason='+reason);
    await p.waitForSelector('#askBtn',{visible:true});
    return p;
  };
  const settings={ageBand:'9-12',bedtime:null,limits:{browseMin:5,videoMin:5},finishSelf:true};
  assert.ok((await send('settings-save',{newPin:pin,settings})).ok);
  // Avoid an accidental midnight while advancing the fixture clock.
  await worker.evaluate(()=>{
    const d=new Date();d.setDate(d.getDate()+1);d.setHours(12,0,0,0);
    globalThis.originalNow=Date.now;globalThis.fixtureNow=+d; Date.now=()=>globalThis.fixtureNow;
  });
  await send('test',{op:'set-usage',browseSec:360,videoSec:360});
  for(const [i,n] of [5,3,1].entries()){
    const p=await issue(i===1?'video':'time');
    await p.waitForSelector('#finishBtn',{visible:true});
    const label=await p.$eval('#finishBtn',el=>el.textContent);
    assert.ok(n===1?label.includes('last minute'):label.includes(String(n)),label);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    if(process.env.GUARD_FINISH_SHOTS) await p.screenshot({path:process.env.GUARD_FINISH_SHOTS+'/step-'+n+'.png',fullPage:true});
    await p.click('#finishBtn');
    await p.waitForFunction(()=>location.pathname.endsWith('newtab.html'));
    const s=await status();
    assert.equal(s.timeOver,false);
    assert.equal(s.videoOver,false);
    assert.equal(s.finish.used,i+1);
    assert.equal(s.browseLeftSec,n*60);
    assert.equal(s.extraMin,0);
    await p.close();
    await worker.evaluate(ms=>{globalThis.fixtureNow+=ms},n*60000);
    assert.ok((await send('test',{op:'sync'})).timeOver);
  }
  const last=await issue('time');
  await last.waitForSelector('#finishBox:not([hidden])');
  assert.ok(await last.$eval('#finishBtn',e=>e.hidden));
  assert.match(await last.$eval('#finishHint',e=>e.textContent),/all three/);
  await last.close();
  console.log('PASS standalone 5, 3, 1, exact expiry, one shared chain, no fourth button');
  await worker.evaluate(()=>{Date.now=globalThis.originalNow});
  await send('test',{op:'set-usage',browseSec:0,videoSec:0});
  await send('test',{op:'set-managed',managed:{agentToken:token,agentPort:port}});
  await send('test',{op:'sync'});
  const before=await issue('time');
  assert.ok(await before.$eval('#finishBox',el=>el.hidden));
  await before.click('#askBtn');
  await before.type('#pin',pin);
  await before.click('#pinForm button');
  await before.waitForSelector('#finishPin',{visible:true});
  await before.close();
  const parent=await browser.newPage();
  await parent.goto(agent+'/parent?lang=en');
  await parent.type('#pin',pin);
  const submit=async sel=>Promise.all([parent.waitForNavigation(),parent.click(sel)]);
  await submit('form[action="/parent/login"] button[type=submit]');
  await parent.click('input[name="finishSelf"]');
  await submit('form[action="/parent/save"] button[type=submit]');
  assert.ok(parent.url().includes('ok=saved'));
  await send('test',{op:'sync'});
  const p=await issue('time');
  await p.waitForSelector('#finishBtn',{visible:true});
  await p.click('#finishBtn');
  await p.waitForFunction(()=>location.pathname.endsWith('newtab.html'));
  const s=await status();
  assert.ok(s.finish.until && s.finish.used===1 && !s.timeOver);
  await parent.reload();
  assert.match(await parent.$eval('.overview',e=>e.textContent),/1 \/ 3/);
  console.log('PASS managed default PIN, opt-in, time page, local countdown and parent overview');
}finally{
  if(browser)await browser.close();
  if(up)await fetch(agent+'/__stop').catch(()=>{});
  else proc.kill();
}
