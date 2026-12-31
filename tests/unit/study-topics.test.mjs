import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const calls=[];
globalThis.browser={runtime:{sendMessage:async msg=>{
  calls.push(msg.turn);
  return {left:4,question:'What is a NASA rocket?'};
}}};
const {setupStudy}=await import('../../ext/ui/study.js');
const rules=JSON.parse(readFileSync(new URL('../../shared/topics.json',import.meta.url)));
const settings=nasa=>({nasa,identity:true,violence:true,origins:true,occult:true,bait:true,monuments:false,politics:false});

function session(load=()=>rules) {
 const el=()=>({textContent:'',value:'',hidden:false,disabled:false,children:[],focus(){},
   replaceChildren(){this.children=[]},append(o){this.children.push(o)}});
 const ids=new Map();
 const get=id=>{if(!ids.has(id))ids.set(id,el());return ids.get(id)};
 globalThis.document={createElement:el,getElementById:get};
 globalThis.window={addEventListener(){}};
 const dialog={open:true,addEventListener(){}};
 const t=Object.assign(k=>k,{lang:'en'});
 const start=setupStudy(t,dialog,load);
 return {open(online,cats,version=1){get('studyPick').value='science';start({study:{left:5,band:'13-15',online,cats,version}})},
   async send(text){
     calls.length=0;
     get('studyInput').value=text;
     await get('studyForm').onsubmit({preventDefault(){}});
     return {turn:calls.at(-1),shown:get('studyMessages').children.map(n=>n.textContent)};
   },clear(){get('studyClear').onclick()}};
}

for (const online of [false,true]) test('profile topics apply before '+(online?'Family':'local')+' study processing',async()=>{
 const ui=session();
 ui.open(online,settings(true));
 for(const q of ['What is a NASA rocket?','Что такое НАСА?','NASA რა არის?']){
   const {turn,shown}=await ui.send(q);
   assert.equal(turn.flag,'boundary');
   assert.ok(!('text' in turn)&&!('previous' in turn));
   assert.ok(!shown.includes(q));
 }
 const ok=await ui.send('How does a lever work?');
 assert.equal(ok.turn.flag,'');
 assert.equal(ok.turn.text,online?'How does a lever work?':undefined);
 assert.ok(!ok.shown.includes('What is a NASA rocket?'));
 ui.open(online,settings(false),2);
 const open=await ui.send('What is a NASA rocket?');
 assert.equal(open.turn.flag,'');
 assert.equal(open.turn.version,2);
 assert.equal(open.turn.text,online?'What is a NASA rocket?':undefined);
});
for (const online of [false,true]) test('every optional topic switch affects '+(online?'Family':'local')+' questions independently', async()=>{
 const samples={identity:'Pride Month',violence:'gore',origins:'human evolution',
   occult:'witchcraft',bait:'clickbait',nasa:'NASA missions',
   monuments:'Megalith construction theories',politics:'election campaign'};
 assert.deepEqual(Object.keys(samples).sort(),[...globalThis.KGTopics.SWITCHABLE].sort());
 const off=Object.fromEntries(Object.keys(samples).map(k=>[k,false]));
 const ui=session();
 for(const [key,q] of Object.entries(samples)){
   ui.open(online,{...off,[key]:true});
   const denied=await ui.send(q);
   assert.equal(denied.turn.flag,'boundary',key);
   assert.equal(denied.turn.text,undefined,key);
   assert.equal(denied.turn.previous,undefined,key);
   assert.ok(!denied.shown.includes(q),key);
   ui.open(online,off,2);
   const allowed=await ui.send(q);
   assert.equal(allowed.turn.flag,'',key);
   assert.equal(allowed.turn.text,online?q:undefined,key);
 }
});
test('missing or incomplete profile never permits a regular question, local safety guidance remains available',async()=>{
 for (const ui of [session(),session(()=>{throw new Error('rules unavailable')})]){
   ui.open(true,{});
   const result=await ui.send('How does a lever work?');
   assert.equal(result.turn,undefined);
   assert.ok(result.shown.includes('studyOffline'));
   const fear=await ui.send('I am scared');
   assert.equal(fear.turn.flag,'fear');
   assert.ok(!('text' in fear.turn));
   assert.ok(fear.shown.includes('studyFear'));
 }
});
test('a reset during rule loading cannot submit a stale question',async()=>{
 let finish;
 const settled=new Promise(resolve=>{finish=resolve});
 const ui=session(()=>settled);
 ui.open(true,settings(false));
 const old=ui.send('How does a lever work?');
 ui.clear();
 finish(rules);
 assert.equal((await old).turn,undefined);
});
