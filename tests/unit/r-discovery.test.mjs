import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../../ext/content/topics.js';
import '../../ext/content/focus-youtube.js';
import { initVideos, channelsFor, reviewCurrent, REVIEW_MAX_DAYS } from '../../ext/background/videos.js';
import { checkRelated, learningRank, specialist, optional, storyDay, suitable } from '../../ext/background/discovery.js';

const read = file => JSON.parse(readFileSync(new URL('../../shared/'+file+'.json', import.meta.url)));
const channels = read('channels').channels, library = read('videos'), stories = read('values-videos');
const byId = new Map(channels.map(c => [c.id,c]));
const dropped = new Set([...library.screened.drop,...stories.screened.drop]);
const topics = globalThis.KGTopics.create(read('topics'),{feed:true});
const steve = channels.find(c=>c.handle==='@stevemould');
const fresh = 'newVIDEO123';
const page = { id:fresh, title:'A pump with no moving parts', channelId:steve.id, channel:steve.name,
  keywords:[], desc:'Can you solve the challenge? A water pump.', lengthSec:702, live:false,
  ageGate:false, familySafe:true, playable:true, category:'Science & Technology' };
function response(id, channelId=steve.id) {
  const p = { playabilityStatus:{status:'OK'}, videoDetails:{videoId:id, title:page.title, shortDescription:page.desc,
    channelId, author:'untrusted name', lengthSeconds:702}, microformat:{playerMicroformatRenderer:{isFamilySafe:true,category:page.category}} };
  return new Response('ytInitialPlayerResponse = '+JSON.stringify(p),{headers:{'content-type':'text/html'}});
}
const ids = list => list.map(v=>v.id);
function fixture(t,ageBand='13-15',mode='focus') {
  const storage = {local:{},session:{}}, calls = [];
  const area = name => ({ get:async k=>({[k]:structuredClone(storage[name][k])}),
    set:async o=>Object.assign(storage[name],structuredClone(o)), remove:async()=>{} });
  const cfg = {ageBand,lang:'en',focusMode:true,band:{youtubeMode:mode},bibleAllowed:false};
  const state = {cfg,calls,storage,allow:true,respond:response};
  let listener;
  function start(){
    const api = { runtime:{id:'me', getURL:p=>'ext://guard/'+p,onMessage:{addListener:f=>{listener=f;}}},
      storage:{session:area('session'),local:area('local')}, alarms:{clear:async()=>true} };
    initVideos({api, ready:Promise.resolve(),getConfig:()=>structuredClone(cfg),
      onConfig:()=>{},feedTopics:()=>topics,canSuggest:()=>state.allow});
  }
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(url.startsWith('ext://guard/data/')) {const f=url.split('/').pop().slice(0,-5); return {json:async()=>state.files?.[f] ?? read(f)};}
    calls.push({url,options});
    return state.respond(new URL(url).searchParams.get('v'));
  });
  start();
  state.restart=start;
  state.ask=(type,args={},sender={})=>new Promise(resolve=>listener({type:'kg:focus:'+type,...args},{id:'me',...sender},resolve));
  state.grid=async (limit=12)=> (await state.ask('videos',{lang:cfg.lang,limit})).videos;
  state.after=(current,candidates,hints={},overrides={})=>{
    const url='https://www.youtube.com/watch?v='+current;
    return state.ask('after',{current,candidates,hints},{frameId:0,url,tab:{url},...overrides});
  };
  return state;
}

test('All age bands and languages lead with practical learning. Picks rotate across tabs and worker restarts.',async t=>{
  const x=fixture(t);
  for(const {id, youtubeMode} of read('age-bands').bands) for(const lang of ['en','ka','ru','es','zh']){
    Object.assign(x.cfg,{ageBand:id,lang,band:{youtubeMode}});
    const [a,b]=await Promise.all([x.grid(),x.grid()]);
    for (const list of [a,b]){
      assert.equal(list.length,12,id+' '+lang);
      assert.equal(new Set(ids(list)).size,12);
      assert.ok(learningRank(byId.get(list[0].channelId),id)>0);
      assert.ok(list.filter(v=>byId.get(v.channelId)?.kind!=='learn').length<=1);
      for(const v of list){
        const c=byId.get(v.channelId);
        assert.ok(c ? c.bands.includes(id)&&!specialist(c) : stories.videos.some(w=>w.id===v.id&&w.bands.includes(id)));
        assert.ok(!dropped.has(v.id)&&suitable(v,id,lang),v.title);
      }
    }
    assert.ok(!ids(b).some(k=>ids(a).includes(k)),id+' '+lang);
  }
  x.restart();
  assert.equal((await x.grid(24)).length,24);
  assert.equal(x.calls.length,0);
  assert.equal(x.storage.session['kg.discovery.offered'].ids.length,144);
});

test('Named explainers lead a fresh age-matched grid. Commercial stunts stay out.',async t=>{
  const x=fixture(t,'9-12');
  const first=await x.grid(24);
  assert.deepEqual(new Set([first[0].channel,first[2].channel]),new Set(['Steve Mould','Tom Scott']));
  assert.ok(!first.some(v=>['Mark Rober','Veritasium'].includes(v.channel)));
  x.cfg.ageBand='13-15';
  const next=await x.grid(24);
  for (const name of ['Steve Mould','Veritasium','Tom Scott','Mark Rober']) assert.ok(next.some(v=>v.channel===name),name);
  for (const title of ['Last Cheater Standing Wins $10,000','My worst fears','Prank challenge','Marathon','Coffin as a BBQ','Cast a Sword','This is Not A Nuke']) assert.ok(!suitable({title}));
});

test('Check individual lessons for difficulty, language and promotion even on an approved channel',()=>{
  const advanced={title:'Joint relative frequency | AP Statistics | Khan Academy'};
  for (const band of ['3-5','6-8','9-12']) assert.equal(suitable(advanced,band),false);
  assert.ok(suitable(advanced,'16-17'));
  assert.ok(suitable({title:'What Are Fractions? - Math Antics'},'6-8'));
  assert.ok(!suitable({title:'LCM: Prime Factorization Method'},'6-8'));
  assert.ok(!suitable({title:'COMMISSIONS UPDATE + My Latest Etsy Art'},'9-12'));
  const spanish={title:'Camp Khan Kids | Semana 4 | De la Semilla al Plato'};
  assert.ok(!suitable(spanish,'3-5','en') && suitable(spanish,'3-5','es'));
  assert.equal(checkRelated({...page,title:'How nuclear power works'},fresh,[steve],topics,'9-12','en'),null);
});

test('Optional stories require parent selection and age. One offer on each of two weekdays even after a restart.',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-21T12:00:00')});
  const x=fixture(t,'9-12');
  const extra=l=>l.filter(v=>byId.has(v.channelId)&&specialist(byId.get(v.channelId)));
  let count=0;
  for (let i=0;i<7;i++){
    x.cfg.bibleAllowed=false;
    assert.equal(extra(await x.grid()).length,0);
    x.cfg.bibleAllowed=true; x.cfg.ageBand='6-8';
    assert.equal(extra(await x.grid()).length,0);
    x.cfg.ageBand='9-12';
    const grids=await Promise.all([x.grid(),x.grid()]);
    const picks=extra(grids.flat());
    assert.equal(picks.length,[2,5].includes(i)?1:0);
    assert.equal(storyDay('2026-12-'+(21+i)),picks.length===1);
    count+=picks.length;
    for(const v of picks) assert.ok(optional(byId.get(v.channelId),v));
    x.restart();
    assert.equal(extra(await x.grid()).length,0);
    assert.ok(!(await x.ask('side')).videos.some(v=>/BibleProject|Trisagion/.test(v.channel)));
    t.mock.timers.tick(86400000);
  }
  assert.equal(count,2);
  assert.equal(x.storage.local['kg.discovery.storyDay'],'2026-12-26');
});

test('Only an educational subject with complete, age-matched metadata is eligible',()=>{
  const sources=channelsFor(channels,'9-12','en');
  assert.equal(checkRelated(page,fresh,sources,topics).channel,steve.name);
  for(const patch of [{familySafe:false},{familySafe:null},{ageGate:true},{playable:false},{id:'mismatch'},
    {lengthSec:180},{lengthSec:2701},{live:true},{category:'Gaming'},{desc:''},{title:'A gun experiment'},
    {keywords:['dangerous']},{desc:'An experiment about horror'},{title:'News!',desc:'Nothing to see here.'},
    {channelId:channels.find(c=>c.handle==='@veritasium').id},{channelId:'UCunknown'}]){
    assert.equal(checkRelated({...page,...patch},fresh,sources,topics),null,JSON.stringify(patch));
  }
  assert.equal(checkRelated(page,fresh,sources,null),null);
});

test('After playback only verified suggestions enter. A forged channel hint cannot confer eligibility.',async t=>{
  const x=fixture(t);
  const id=(await x.grid())[0].id;
  const fake='fakeVIDEO12';
  x.respond=k=>response(k,k===fake?'UC'+'a'.repeat(22):steve.id);
  const pool=[id,'bad link',fake,fresh,library.screened.drop[0],'newVIDEO456','newVIDEO789'];
  const result=await x.after(id,pool,{[fresh]:steve.id,[fake]:steve.id});
  assert.equal(result.found,2);
  assert.equal(result.videos[0].id,fresh);
  assert.equal(result.videos[0].channel,steve.name);
  assert.ok(!result.videos.some(v=>v.id===id||v.id===fake||dropped.has(v.id)));
  assert.equal(x.calls.length,3);
  for (const {url,options} of x.calls) {
    assert.match(url,/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}&hl=en$/);
    assert.equal(options.credentials,'omit'); assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.redirect,'error'); assert.equal(options.cache,'no-store');
  }
});

test('Screened mode and younger children stay local. A recently offered video is required for discovery.',async t=>{
  const x=fixture(t,'9-12','curated');
  const id=(await x.grid())[0].id;
  const known=library.channels[steve.id].find(v=>!x.storage.session['kg.discovery.offered'].ids.includes(v.id));
  const a=await x.after(id,[fresh,known.id]);
  assert.equal(a.videos[0].id,known.id);
  assert.ok(!ids(a.videos).includes(fresh));
  x.cfg.ageBand='6-8'; x.cfg.band.youtubeMode='focus';
  await x.after((await x.grid())[0].id,[fresh]);
  x.cfg.ageBand='9-12';
  await x.after('notanoffer1',[fresh]);
  for(const bad of [{frameId:1},{url:'https://example.com'},{tab:{url:'https://youtube.com/watch?v='+fresh}}]){
    assert.deepEqual((await x.after(id,[fresh],{},bad)).videos,[]);
  }
  x.allow=false;
  assert.deepEqual((await x.after(id,[fresh])).videos,[]);
  assert.deepEqual(await x.grid(),[]);
  assert.equal(x.calls.length,0);
});

test('Offline responses and changing the parent setting mid-request both discard fresh choices',async t=>{
  const x=fixture(t);
  const id=(await x.grid())[0].id;
  x.respond=()=>{throw new Error('offline');};
  assert.equal((await x.after(id,[fresh])).found,0);
  x.respond=k=>{x.cfg.band.youtubeMode='curated'; return response(k);};
  const a=await x.after(id,[fresh]);
  assert.ok(!ids(a.videos).includes(fresh));
  assert.equal(x.calls.length,2);
});

test('Read watch links and only the current related shelf. Ignore Shorts, foreign sites, playlists and doubles.',()=>{
  const {relatedCards}=globalThis.__kgFocusYt;
  const id='current1234';
  const links=['/watch?v='+id,'/shorts/'+fresh,'/watch?v='+fresh+'&list=abc','https://other.example/watch?v='+fresh,
    '/watch?v='+fresh,'/watch?v='+fresh].map(href=>({getAttribute:()=>href}));
  const other='other123456';
  const rows=[{lockupViewModel:{contentId:other,browseId:steve.id}},{adSlotRenderer:{compactVideoRenderer:{videoId:'aaaaaaaaaaa'}}}];
  const data={currentVideoEndpoint:{watchEndpoint:{videoId:id}},contents:{twoColumnWatchNextResults:{
    secondaryResults:{secondaryResults:{results:rows}}}}};
  const scripts=[{textContent:'var ytInitialData = '+JSON.stringify(data)+';'}];
  assert.deepEqual(relatedCards(links,scripts,id),{candidates:[fresh,other],hints:{[other]:steve.id}});
  assert.deepEqual(relatedCards([],scripts,fresh).candidates,[]);
});

test('A changed, missing, expired or withdrawn review empties or shrinks the shelf, also after a restart (P2-418, G13)',async t=>{
  const reviewed=Date.parse(library.screened.at);
  t.mock.timers.enable({apis:['Date'],now:reviewed+86400000});
  const x=fixture(t,'9-12');
  const load=(file,change)=>{const f=structuredClone(read(file)); change(f); return f;};
  const first=await x.grid(24);
  assert.equal(first.length,24);

  // Withdrawn: named as failed, or gone from the list. Neither comes back, from a grid, the column or YouTube's own row.
  const [dropId,goneId]=ids(first.filter(v=>library.channels[v.channelId]?.some(y=>y.id===v.id)));
  x.files={videos:load('videos',f=>{
    f.screened.drop.push(dropId);
    for(const c of Object.keys(f.channels)) f.channels[c]=f.channels[c].filter(v=>v.id!==goneId);
  })};
  for(let run=0;run<3;run++){
    x.restart(); x.storage.session={};
    for(let i=0;i<8;i++) for(const v of await x.grid(48)) assert.ok(v.id!==dropId&&v.id!==goneId);
    assert.ok(!ids((await x.ask('side')).videos).some(id=>id===dropId||id===goneId));
    const list=await x.ask('channels');
    assert.ok(!list.videos.includes(dropId)&&!list.videos.includes(goneId)&&list.blocked.includes(dropId));
  }
  const at=(await x.grid())[0].id;
  assert.ok(!ids((await x.after(at,[dropId])).videos).includes(dropId));

  // A channel suspended by the newer review leaves whole.
  const lost=first.find(v=>library.channels[v.channelId]).channelId;
  x.files={videos:load('videos',f=>f.screened.suspended.push(lost))};
  x.restart();
  for(let i=0;i<8;i++) assert.ok(!(await x.grid(48)).some(v=>v.channelId===lost));

  // Missing: no header, no date, no file. Nothing is offered or played from it.
  for(const files of [{videos:load('videos',f=>delete f.screened)},{videos:load('videos',f=>delete f.screened.at)},
    {'values-videos':load('values-videos',f=>{f.screened.at='soon';})},{videos:{}}]){
    x.files=files; x.restart();
    assert.deepEqual(await x.grid(),[]);
    assert.deepEqual((await x.ask('side')).videos,[]);
    assert.deepEqual((await x.ask('channels')).videos,[]);
  }

  // Expired: the same worker stops on the day, and a restart does not bring the list back.
  x.files=null; x.restart();
  t.mock.timers.setTime(reviewed+REVIEW_MAX_DAYS*86400000);
  const last=(await x.grid())[0].id;
  assert.ok(last);
  t.mock.timers.tick(1);
  const calls=x.calls.length;
  for(let run=0;run<2;run++){
    assert.deepEqual(await x.grid(),[]);
    assert.deepEqual((await x.after(last,[fresh])).videos,[]);
    const list=await x.ask('channels');
    assert.deepEqual(list.videos,[]);
    assert.equal(list.checksReady,true); // a parent can still allow one video
    assert.ok(list.blocked.length>0);
    x.restart();
  }
  assert.equal(x.calls.length,calls);
  assert.equal(reviewCurrent(library,reviewed-86400000*30),true); // a clock set back
});

test('The shipped shelf keeps rejected and suspended entries out (P2-418, G14)',()=>{
  const review=read('values-review');
  const shelf=new Set([...Object.values(library.channels).flat(),...stories.videos].map(v=>v.id));
  const listed=new Set([...Object.keys(library.channels),...stories.videos.map(v=>v.channelId)]);
  const name=x=>typeof x==='string'?x:x.id;
  for(const id of [...review.reject.map(name),...dropped]) assert.ok(!shelf.has(id),id);
  for(const id of [...review.rejectChannels.map(name),...library.screened.suspended,...stories.screened.suspended]) assert.ok(!listed.has(id),id);
  for(const c of review.rejectChannels.map(name)) assert.ok(!byId.has(c),c);
});
