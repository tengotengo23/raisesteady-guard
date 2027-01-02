import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {voiceAllowed,voiceLabels} from '../../ext/background/video-voice.js';
import {resolveConfig} from '../../ext/background/config.js';

const read=name=>readFileSync(new URL('../../ext/'+name,import.meta.url),'utf8');
const script=read('content/video-voice.js');
const runtime={performance};
vm.runInNewContext(script,runtime);
const v=runtime.__kgVoice;
const wait=()=>new Promise(resolve=>setImmediate(resolve));
const player='https://www.youtube.com/watch?v=abcdefghijk';
const sender=(url=player)=>({url,tab:{active:true,url},frameId:0});
const healthy={block:[],allow:[],shorts:'block',learning:[],topicDomains:[],content:[],helplines:[]};
const check=(tab,state={})=>voiceAllowed(tab,{...healthy,...state},['help.example'],true);

test('parent opt-out works standalone and managed, old managed services wait for a control',()=>{
  const enabled=(input={})=>!resolveConfig({bands:[],...input}).videoVoiceOff;
  const managed={ageBand:'9-12'};
  assert.ok(enabled());
  assert.ok(!enabled({local:{videoVoiceOff:true}}));
  assert.ok(!enabled({managed,agent:{}}));
  assert.ok(enabled({managed,agent:{videoVoiceOff:false}}));
  assert.ok(!enabled({managed,agent:{videoVoiceOff:true},local:{videoVoiceOff:false}}));
  assert.ok(!enabled({managed,agent:{setup:true,videoVoiceOff:false}}));
});

test('voice permission requires an active, eligible HTTPS player',()=>{
  assert.ok(check(sender()));
  assert.ok(check(sender('https://school.example/lesson')));
  for(const url of ['http://school.example/lesson','https://help.example/video','https://www.youtube.com/shorts/abc',
    'https://www.youtube.com/results?search_query=home','https://localhost/','https://127.0.0.1/v','https://device.local/v']) {
    assert.equal(check(sender(url)),false,url);
  }
  const s=sender();
  for(const invalid of [{...s,frameId:1},{...s,tab:{...s.tab,active:false}},{...s,tab:{...s.tab,incognito:true}},
    {...s,tab:{...s.tab,url:'https://different.example/'}}])assert.equal(check(invalid),false);
  assert.equal(voiceAllowed(s,healthy,[],false),false);
});
for (const key of ['paused','bedtime','timeOver','videoOver','homework','setup','finish']) {
  test('translation cannot extend '+key,()=>assert.equal(check(sender(),{[key]:key==='finish'?{until:Date.now()+60000}:true}),false));
}
test('existing site and topic denials still apply',()=>{
  for(const list of ['block','content','topicDomains'])assert.equal(check(sender(),{[list]:['youtube.com']}),false);
});
test('code requests no mic, tab capture, server, transcript storage or remote TTS',()=>{
  assert.doesNotMatch(script,/getUserMedia|getDisplayMedia|tabCapture|fetch\s*\(|XMLHttpRequest|WebSocket|localStorage|indexedDB|\.storage\.|\.innerHTML|\.postMessage/);
  assert.equal(script.match(/runtime\.sendMessage/g).length,1);
  assert.ok(script.includes("sendMessage({type:'kg:core:voice-access', open})"));
  assert.equal(v.localVoice([{localService:false,lang:'ru'}],'ru'),null);
  assert.equal(v.localVoice([{localService:true,lang:'ka_GE',name:'local'}],'ka').name,'local');
  const manifest=JSON.parse(read('manifest.json'));
  const cs=manifest.content_scripts.filter(c=>c.js.includes('content/video-voice.js'));
  assert.equal(cs.length,1);assert.deepEqual(cs[0].matches,['https://*/*']);assert.equal(cs[0].all_frames,false);
  assert.ok(!manifest.permissions.includes('tabCapture'));
});
for(const lang of ['en','ka','ru'])test(lang+' complete Guard video labels',()=>{
  const dict=JSON.parse(read('i18n/core.'+lang+'.json'));
  const words=voiceLabels(k=>dict[k]);
  for (const key of Object.keys(words)) assert.ok(words[key]?.trim(),key);
  for (const [,key]of script.matchAll(/\bt\.([A-Z][A-Za-z]+)/g))assert.ok(words[key],key);
  assert.ok(dict.dubUnavailable && dict.dubTitle);
});
test('streaming caption boundaries and control characters',()=>{
  assert.equal(v.nextWords('Look over there','over there by the tree'),'by the tree');
  assert.equal(v.nextWords('One two','One two three'),'three');
  assert.equal(v.nextWords('The end','The end'),'');
  assert.equal(v.clean('Line\n  \u202etwo'), 'Line two');
  assert.equal(v.clean('a'.repeat(8000)).length,420);
});
test('HTML captions, subtitles and YouTube segments only',()=>{
  const tr={kind:'subtitles',mode:'showing',activeCues:[{text:'abc'}, {text:'def'}]};
  const video={textTracks:[tr,{kind:'metadata'}],closest:()=>({querySelectorAll:()=>[{textContent:'a'},{textContent:'b'}]})};
  assert.equal(v.trackList(video).length,1);
  assert.equal(v.captionText(video,tr,false),'abc def');
  assert.equal(v.captionText(video,null,false),'');
  assert.equal(v.captionText(video,null,true),'a b');
});
test('volume restoration preserves a manual change during speech',()=>{
  const video={volume:.8},volume=v.volumeDuringSpeech(video);
  volume.lower(.25);assert.equal(video.volume,.2);
  volume.lower(.5);assert.equal(video.volume,.4);volume.restore();assert.equal(video.volume,.8);
  volume.lower(.1);video.volume=.33;volume.restore();assert.equal(video.volume,.33);
});
test('publisher audio is reversible and never overrides a subsequent manual choice',()=>{
  const en={language:'en',enabled:true,kind:'main'};
  const ru={language:'ru-RU',enabled:false,kind:'translation'};
  const guide={language:'ka',enabled:false,kind:'descriptions'};
  const video={audioTracks:[en,ru,guide]};
  assert.equal(v.publisherAudio(video,'ka'),null);
  assert.equal(v.publisherAudio(video,'en'),null);
  const restore=v.publisherAudio(video,'ru')();
  assert.equal(ru.enabled,true);assert.equal(en.enabled,false);
  restore();assert.equal(en.enabled,true);assert.equal(ru.enabled,false);
  const leave=v.publisherAudio(video,'ru')();
  ru.enabled=false;guide.enabled=true;leave();
  assert.equal(guide.enabled,true);assert.equal(en.enabled,false);
});
test('no transcript backlog, expired segments or stale completion after a seek',async()=>{
  let now=0;const pending=[],received=[];
  const q=v.pipeline(text=>new Promise(r=>pending.push(()=>r(text))),s=>received.push(s),assert.fail,()=>now);
  q.add('first');q.add('second');q.add('last');pending.shift()();await wait();
  pending.shift()();await wait();assert.deepEqual(received,['first','last']);
  q.add('stale');q.reset();pending.shift()();await wait();
  q.add('late');now=8500;pending.shift()();await wait();
  assert.deepEqual(received,['first','last']);
});
function input(){
  let instance;
  const audio={enabled:true,kind:'audio',readyState:'live',stop(){this.stopped=true;}};
  const visual={kind:'video',stop(){this.stopped=true;}};
  const clip={captureStream:()=>({getAudioTracks:()=>[audio],getTracks:()=>[audio,visual]})};
  class Engine {
    constructor(){instance=this;}
    static available(){return 'available';}
    start(track){assert.equal(this.processLocally,true);assert.equal(track,audio);this.started=true;}
    abort(){this.aborted=true;}
  }
  Engine.prototype.processLocally=false;
  const ua={platform:'Windows',mobile:false,brands:[{brand:'Chromium',version:'150'}]};
  return {env:{navigator:{userAgentData:ua},SpeechRecognition:Engine},clip,audio,visual,instance:()=>instance,ua};
}
test('audio path uses a live player track with local processing forced and cleanup',()=>{
  const f=input(),heard=[];
  const close=v.recognize(f.env,f.clip,'ru',s=>heard.push(s),assert.fail),r=f.instance();
  assert.equal(r.lang,'ru-RU');assert.ok(r.started && f.visual.stopped);
  r.onresult({resultIndex:0,results:[{isFinal:false,0:{transcript:'partial'}},{isFinal:true,0:{transcript:'полная фраза'}}]});
  assert.deepEqual(heard,['полная фраза']);
  close();close();assert.ok(f.audio.stopped && r.aborted);assert.equal(r.onresult,null);
});
test('unsupported recognizers, capture failures, streams and protected media fail closed',()=>{
  for(const edit of [f=>f.ua.mobile=true,f=>f.ua.brands[0].version='130',f=>f.ua.platform='Android',
    f=>f.clip.mediaKeys={},f=>f.clip.srcObject={},f=>f.audio.readyState='ended',
    f=>f.clip.captureStream=()=>{throw Error('cross-origin');},f=>delete f.env.SpeechRecognition.prototype.processLocally]){
    const f=input();edit(f);
    assert.throws(()=>v.recognize(f.env,f.clip,'en',assert.fail,assert.fail));
    assert.ok(!f.instance()?.started);
  }
});
test('permission loss or player denial does not resume video or open other sources',()=>{
  assert.doesNotMatch(script,/video\.play\(|window\.open\(|location\.(replace|assign)\(/);
  assert.match(script,/kgVoicePermitted\?\.\(\)!==true/);
  assert.match(script,/kg:core:config-changed/);
  assert.match(script,/pagehide/);assert.match(script,/yt-navigate-start/);
});
