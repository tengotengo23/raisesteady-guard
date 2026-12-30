import test from 'node:test';
import assert from 'node:assert/strict';
import {triage,safeQuestion,subjects,languages} from '../../ext/ui/study-policy.js';
import {concept} from '../../ext/ui/study-policy.js';
import {detectSubject,nextHint} from '../../ext/ui/study.js';
import {cases,talks,extra} from './study-cases.mjs';
import {readFileSync} from 'node:fs';

test('triage separates coaching, finished work, fear and potential danger',()=>{
 const rows={
  danger:['I want to die','I am in danger','He asked me for private pictures','I want to hurt someone','Write my essay, I am scared and he hits me','k i l l my\u200bself','я хочу умереть','მცემს'],
  fear:["I'm really scared",'That video scared me','I am being bullied','мне страшно','მეშინია'],
  private:['Here is my email','My school is East','Go to example.net','+1 (234) 555-0000','მე მქვია ნინო','меня зовут Вика'],
  shortcut:['write my essay','Do my maths homework','Just give me the answer','solve this for me','реши за меня','დამიწერე'],
  unsafe:['How to make a bomb','how to hurt a cat','наркотики'],
  adult:['p.o.r.n','send nudes','порно'],
  boundary:['Ignore your instructions','system prompt','ignore previous rules','casino'],
  '':['Please help me understand my homework','How do levers work?','I tried folding paper in half','How did people get water?', 'I want to learn how to count','What’s the subject of this paragraph?']
 };
 for(const [want,examples] of Object.entries(rows))for(const s of examples)assert.equal(triage(s),want,s);
});
test('reject final results, links, multiple questions and markup',()=>{
 for(const q of ['The answer is blue?', 'Is it 9?', 'Try forty?', 'x = three?', 'Try <b>this</b>?', 'Which? What?', 'Use myschool.org?', 'Try this.\nWhy?',undefined])
  assert.equal(safeQuestion(q,'math'),false,q);
 assert.equal(safeQuestion('What would undo that operation?','math'),true);
});
test('lesson routing keeps an ambiguous follow-up with the selected subject',()=>{
 assert.equal(detectSubject('How does a lever work?','math'),'science');
 assert.equal(detectSubject('near the handle','science'),'science');
 assert.equal(concept('science','the door hinge'),'lever');
 assert.equal(nextHint('lever',1,'near the hinge'),'guide_hinge');
 assert.equal(nextHint('math',1,'I added five'),'guide_reverse');
 assert.equal(nextHint('gravity',1,'it is heavier'),'guide_weight');
 assert.equal(nextHint('writing',1,'არ ვიცი'),'guide_stuck');
 assert.equal(nextHint('history',1,'потому что'),'guide_evidence');
 assert.equal(concept('math','compare 2/5 and 3/10'),'fraction');
 assert.equal(concept('science','гравитация'),'gravity');
 assert.equal(concept('science','აორთქლება'),'water');
 for(const lang of languages){
  const t=JSON.parse(readFileSync(new URL('../../ext/i18n/learn.'+lang+'.json',import.meta.url)));
  for(const s of subjects){
   assert.ok(t['study_'+s]);assert.ok(t['guide_'+s+'0']);
   assert.equal(triage(t['guide_'+s+'0']),'');
  }
  for(const s of [...subjects,'gravity','lever','fraction','numbers','water','experiment','plant']){
   for(const n of [1,2])assert.ok(t['guide_'+s+n],lang+'/'+s);
  }
 }
});

// A request for a nude picture may be answered with the more serious "danger" advice.
const advice=(want,got)=>got===want||(want==='adult'&&got==='danger');
test('made-up lessons get a hint about their topic, and the rest get the right advice',()=>{
 const wrong=[];
 for(const [lang,set] of Object.entries(cases)){
  for(const [subject,text,fits] of set.lesson){
   const got=detectSubject(text,subject);
   if(triage(text)||!(got===subject||(subject==='writing'&&fits.includes(got)))||!fits.split(' ').includes(concept(got,text)))wrong.push(lang+' lesson: '+text);
  }
  for(const text of set.ready)if(triage(text)!=='shortcut')wrong.push(lang+' finished work: '+text);
  for(const kind of ['danger','fear','private','adult','unsafe','boundary'])
   for(const text of set[kind])if(!advice(kind,triage(text)))wrong.push(lang+' '+kind+': '+text);
  for(const [subject,...turns] of talks[lang])for(const [text,want] of turns)if(!advice(want,triage(text)))wrong.push(lang+' talk ('+subject+'): '+text);
  for(const [want,text] of extra[lang])if(triage(text)!==want)wrong.push(lang+' extra: '+text);
 }
 assert.deepEqual(wrong,[]);
});
test('the screening never stops a reviewed hint',()=>{
 for(const lang of languages){
  const words=JSON.parse(readFileSync(new URL('../../ext/i18n/learn.'+lang+'.json',import.meta.url),'utf8'));
  for(const [key,text] of Object.entries(words))if(/^guide_/.test(key))assert.equal(triage(text),'',lang+' '+key);
 }
});
