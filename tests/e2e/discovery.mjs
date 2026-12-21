// Offline watch-page integration. Load the actual content script with a local runtime
// fixture, a real media end event, and no calls to YouTube or thumbnail providers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadPuppeteer } from '../../tools/puppeteer.mjs';

const browser = await loadPuppeteer().launch({ headless:true, pipe:true, args:['--disable-background-networking'] });
const source=readFileSync(new URL('../../ext/content/focus-youtube.js',import.meta.url),'utf8');
const errors=[];
try {
  for(const mobile of [false,true]){
    const p=await browser.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror',e=>errors.push(String(e)));
    await p.setViewport({width:mobile?390:1200,height:800});
    await p.setRequestInterception(true);
    p.on('request',r=>{
      if(r.url().startsWith('blob:')) return r.continue();
      if(!r.isNavigationRequest()) return r.respond({status:204});
      const player='<div id="movie_player"><video muted class="html5-main-video"></video></div>';
      const links='<a href="/watch?v=bbbbbbbbbbb">Original related card</a><a href="/shorts/ccccccccccc">Short</a>';
      const html=mobile
        ? '<ytm-watch>'+player+'<ytm-item-section-renderer section-identifier="related-items">'+links+'</ytm-item-section-renderer></ytm-watch>'
        : '<ytd-watch-flexy>'+player+'<div id="secondary-inner"><div id="related">'+links+'</div></div></ytd-watch-flexy>';
      return r.respond({contentType:'text/html',body:'<!doctype html><body>'+html});
    });
    await p.goto('https://'+(mobile?'m':'www')+'.youtube.com/watch?v=aaaaaaaaaaa');
    await p.evaluate(()=>{
      window.after=[];
      window.browser={storage:{local:{get:async()=>({'kg.b.focus':{focusMode:true,ageBand:'13-15',youtubeMode:'focus',kids:false,lang:'en'}})},
        onChanged:{addListener:f=>{window.settings=f;}}},
        runtime:{sendMessage:async msg=>{
          if(msg.type==='kg:focus:i18n')return {strings:{}};
          if(msg.type==='kg:focus:side')return {videos:[{id:'ddddddddddd',title:'Initial',channel:'Local'}]};
          if(msg.type==='kg:focus:after'){
            window.after.push(msg);
            return {videos:[{id:'bbbbbbbbbbb',title:'Checked lesson',channel:'Verified'}]};
          }
        }}};
    });
    await p.addScriptTag({content:source});
    await p.waitForFunction(()=>document.querySelector('#kg-yt-side')?.shadowRoot.textContent.includes('Initial'));
    assert.equal(await p.evaluate(()=>getComputedStyle(document.querySelector('#related, [section-identifier]')).display),'none');
    await p.evaluate(async()=>{
      // One minute of local PCM silence. Seek to the last fraction of a second so
      // Chrome, rather than a test dispatcher, fires the trusted media event.
      const v=document.querySelector('video');
      v.dispatchEvent(new Event('ended'));
      const n=8000*61, data=new Uint8Array(44+n).fill(128);
      const view=new DataView(data.buffer);
      const four=(off,s)=>data.set(new TextEncoder().encode(s),off);
      const num=(off,x)=>view.setUint32(off,x,true);
      four(0,'RIFF');num(4,n+36);four(8,'WAVEfmt ');num(16,16);num(20,65537);
      num(24,8000);num(28,8000);num(32,524289);four(36,'data');num(40,n);
      v.muted=true;
      v.src=URL.createObjectURL(new Blob([data],{type:'audio/wav'}));
      await new Promise((resolve,reject)=>{v.onloadedmetadata=resolve;v.onerror=reject;});
      if(window.after.length) throw new Error('An untrusted event started discovery');
      v.currentTime=v.duration-0.2;
      await v.play();
    });
    await p.waitForFunction(()=>document.querySelector('#kg-yt-side')?.shadowRoot.textContent.includes('Checked lesson'));
    const after=await p.evaluate(()=>window.after);
    assert.equal(after.length,1);
    assert.equal(after[0].current,'aaaaaaaaaaa');
    assert.deepEqual(after[0].candidates,['bbbbbbbbbbb']);
    assert.equal(await p.evaluate(()=>document.querySelector('#kg-yt-side').shadowRoot.querySelector('a').search),'?v=bbbbbbbbbbb');
    await p.evaluate(()=>window.settings({'kg.b.focus':{newValue:{focusMode:false,ageBand:'13-15',lang:'en'}}},'local'));
    await p.waitForFunction(()=>!document.querySelector('#kg-yt-side'));
    await p.close();
    console.log(mobile?'mobile':'desktop','hidden shelf, trusted playback end, filtered cards and revocation passed');
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
