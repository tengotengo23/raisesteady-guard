import test from 'node:test';
import assert from 'node:assert/strict';
import {temporaryAccess,currentMode,accessRules,adultBadge} from '../../ext/background/access.js';
import {sweepTabs} from '../../ext/background/guard.js';
import {readFileSync} from 'node:fs';
test('an expired or malformed grant restores child rules',()=>{
 for(const value of [null,{mode:'admin',seconds:4},{mode:'parent',seconds:0},{mode:'parent',seconds:99999}])assert.equal(temporaryAccess(value,0),null);
 const token=temporaryAccess({mode:'parent',seconds:60},1000);
 assert.equal(currentMode(token,900),'child');
 assert.equal(currentMode(token,3000),'parent');
 assert.equal(currentMode(token,12000),'child');
 assert.equal(currentMode(temporaryAccess({mode:'together',seconds:1},400),1400),'child');
});
test('a supervised request cannot add browsing or video time',()=>{
 const state={timeOver:true,videoOver:true,blockAI:true,block:['test.invalid']};
 const lease=temporaryAccess({mode:'together',seconds:300,supervised:true},1000);
 assert.equal(accessRules(state,currentMode(lease,3000),lease.supervised),state);
 assert.equal(currentMode(lease,12000),'child');
});
test('Together lifts ordinary time limits, adult mode lifts app and study limits, both keep hard site blocks',()=>{
 const cfg={timeOver:true,videoOver:true,block:['test.invalid'],topicDomains:['adult.invalid'],blockAI:true};
 const both=accessRules(cfg,'together');
 assert.ok(!both.timeOver&&!both.videoOver&&both.blockAI);
 for(const key of ['bedtime','homework','paused'])assert.ok(accessRules({...cfg,[key]:true},'together').timeOver);
 const parent=accessRules({...cfg,homework:true,bedtime:true},'parent');
 assert.ok(!parent.timeOver&&!parent.homework&&!parent.bedtime&&!parent.blockAI);
 for(const s of [both,parent]){assert.deepEqual(s.block,cfg.block);assert.deepEqual(s.topicDomains,cfg.topicDomains)}
 assert.equal(accessRules(cfg,'child'),cfg);
});
test('every window shows adult access and its minutes; Child mode shows nothing (P2-416)',()=>{
 const t=(k,v)=>k+(v?JSON.stringify(v):'');
 const parent=temporaryAccess({mode:'parent',seconds:590},1000);
 const b=adultBadge(parent,2000,t);
 assert.equal(b.text,'pcLetterParent10');
 assert.equal(b.title,'pcBadgeParent{"n":10}');
 assert.ok(b.color);
 assert.equal(adultBadge(temporaryAccess({mode:'together',seconds:61},0),0,t).text,'pcLetterTogether2');
 assert.match(adultBadge(temporaryAccess({mode:'together',seconds:300,supervised:true},0),0,t).title,/^pcBadgeVideo/);
 for(const lease of [null,temporaryAccess({mode:'parent',seconds:60},0)])assert.deepEqual(adultBadge(lease,lease?20000:0,t),{text:'',title:'',color:''});
 assert.equal(adultBadge(temporaryAccess({mode:'parent',seconds:20},0),5000,t).text,'pcLetterParent1');
});
test('after Parent mode, a page left open names no site and is nobody\'s attempt (P2-416)',async()=>{
 const tabs=[{id:1,url:'https://private-clinic.example/visit'},{id:2,url:'https://learn.example/'},{id:3,url:'about:blank'}];
 const moved=[],remembered=[];
 const api={tabs:{query:async()=>tabs,update:async(id,{url})=>{moved.push([id,url])}},runtime:{getURL:(p)=>'ext://kg/'+p}};
 const hostOf=(u)=>u.startsWith('http')?new URL(u).hostname:null;
 const s={block:['private-clinic.example'],allow:[]};
 await sweepTabs(api,s,hostOf,(id)=>remembered.push(id),'handoff');
 assert.deepEqual(moved,[[1,'ext://kg/pages/blocked.html?reason=handoff']]);
 assert.deepEqual(remembered,[]);
 moved.length=0;
 await sweepTabs(api,s,hostOf,(id)=>remembered.push(id));
 assert.deepEqual(moved,[[1,'ext://kg/pages/blocked.html?reason=parent&site=private-clinic.example']]);
 assert.deepEqual(remembered,[1]);
 for(const l of ['en','ka','ru']){
  const t=JSON.parse(readFileSync(new URL(`../../ext/i18n/core.${l}.json`,import.meta.url),'utf8'));
  assert.ok(t.r_handoff_t&&t.r_handoff_b,l);
 }
});
