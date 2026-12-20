import test from 'node:test';
import assert from 'node:assert/strict';
import { finishAt,withFinish } from '../../ext/background/finish.js';
import { fixedClock } from '../../ext/background/schedule.js';
import { reasonFor } from '../../ext/background/guard.js';

const clock=fixedClock(240), now=Date.parse('2026-12-20T19:57:38+04:00');
const day=clock.day(now);
const limits={browseMin:30,videoMin:10};
const state={limits,timeOver:true,videoOver:true,browseLeftSec:0,videoLeftSec:-10,allow:[],block:['blocked.test'],content:[],learning:[],blockAI:true};
const offer=(record={},args={},s=state)=>finishAt(s,{day,now,clock,self:true,record,...args});

test('one daily chain, without stacking or banking seconds',()=>{
  for(const [used,next] of [5,3,1].entries()){
    const step=offer({used});
    assert.equal(step.next,next);
    const until=step.proposed;
    assert.equal(until,now+next*60000);
    const active={used:used+1,until};
    assert.equal(offer(active).next,undefined);
    assert.equal(offer(active,{now:until}).next,[3,1,undefined][used]);
    const current=withFinish(state,offer(active),now);
    assert.equal(current.timeOver,false);
    assert.equal(current.videoLeftSec,next*60);
    assert.equal(reasonFor('blocked.test',current,'https://blocked.test/'),'parent');
    assert.equal(reasonFor('chatgpt.com',current,'https://chatgpt.com/'),'ai');
    assert.equal(withFinish(state,offer(active),until).timeOver,true);
  }
  assert.equal(offer({used:3}).done,true);
  assert.equal(offer({used:4}),null);
  assert.equal(offer({used:1,until:now+999999999}),null);
  assert.equal(offer({used:1,until:now+1000,byChild:true},{self:false}),null);
});
test('clip precisely to bedtime, homework or midnight and never override restrictions',()=>{
  const bed={start:'20:00',end:'07:00'};
  const step=offer({},{bed});
  assert.equal(step.short,true);
  assert.equal(step.time,'20:00:00');
  assert.equal(step.proposed-now,142000);
  assert.equal(offer({used:1,until:step.proposed},{now:step.proposed,bed}),null);
  assert.equal(offer({},{homeworkStart:'19:58'}).proposed-now,22000);
  for(const k of ['paused','bedtime','homework'])assert.equal(offer({},{},{...state,[k]:true}),null);
  const late=Date.parse('2026-12-20T23:59:48+04:00');
  assert.equal(offer({},{now:late}).proposed-late,12000);
  assert.equal(offer({used:1},{now:late+12000}),null);
  const noVideo={...state,limits:{...limits,videoMin:0}};
  assert.equal(withFinish(noVideo,offer({used:1,until:now+1000}),now).videoOver,true);
  assert.equal(offer({},{},{...noVideo,timeOver:false}),null);
});
