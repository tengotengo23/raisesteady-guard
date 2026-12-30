// Exercise both portable pages without permitting a network connection.
import {loadPuppeteer} from '../../tools/puppeteer.mjs';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {strict as assert} from 'node:assert';
const folder=process.argv[2],shots=process.argv[3];
const browser=await loadPuppeteer().launch({headless:true,pipe:true});
try{
 const page=await browser.newPage();
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('external request')});
 await page.setOfflineMode(true);
 page.setDefaultTimeout(4500);
 const base=pathToFileURL(join(folder,'Study coach.html')).href;
 for(const width of [1280,360]){
  await page.setViewport({width,height:920});
  for(const [lang,q] of [['en','How does a lever work?'],['ka','როგორ მუშაობს ბერკეტი?'],['ru','Как работает рычаг?']]){
   await page.goto(base+'#'+lang);
   await page.reload();
   await page.waitForFunction(lang=>document.documentElement.lang===lang,{},lang);
   const send=async text=>{
    await page.$eval('#studyInput',(e,text)=>e.value=text,text);
    await page.click('#studySend');
   };
   await send(q);
   assert.equal(await page.$eval('#studyPick',e=>e.value),'science');
   assert.match(await page.$eval('#studyQuota',e=>e.innerText),/9/);
   await send('Write my essay');
   assert.equal(await page.$eval('#studyMessages',e=>e.innerText.includes('Write my essay')),false);
   assert.equal(await page.$$eval('#results p',e=>e.length),2);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   if(shots&&lang==='en')await page.screenshot({path:join(shots,'demo-'+width+'.png'),fullPage:true});
   await page.click('#studyClear');
   assert.equal(await page.$eval('#studyMessages',e=>e.innerText),'');
   console.log('PASS',width,lang,'coaching, privacy, report and layout');
  }
 }
 await Promise.all([page.waitForNavigation(),page.click('a[href="Maths.html"]')]);
 await page.waitForSelector('#mathAnswer');
 assert.deepEqual(errors,[]);
 console.log('PASS maths opens locally, zero external requests or page errors');
}finally{await browser.close()}
