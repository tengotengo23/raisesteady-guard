import { ask } from './page.js';
import '../content/topics.js';
import { isUrgentSearch } from '../background/urgent-search.js';
import { subjects, normalized, triage, safeQuestion, concept, topics, subjectWords } from './study-policy.js';
const $ = id => document.getElementById(id);
const flags={private:'PrivateFlag',danger:'Danger',fear:'Fear',shortcut:'Shortcut',unsafe:'Unsafe',adult:'Adult',boundary:'Boundary',limit:'Limit'};

// Years, centuries and page, chapter or question numbers do not make a message about sums.
const notSums=/\b1[5-9]\d\d(?:\s*[-–]\s*\d{2,4})?\b|\b20\d\d\b|\d+(?:st|nd|rd|th|-?м|-?ე)? ?(?:century|век\p{L}*|საუკუნ\p{L}*)|(?:chapter|page|question|exercise|глав\p{L}*|страниц\p{L}*|вопрос\p{L}*|упражнени\p{L}*|თავი|გვერდი|კითხვა|სავარჯიშო) ?№?\d+/gu;
const sum=/\d\s*[+÷×*/=−-]\s*[\d?]/u;
export function detectSubject(text,selected){
 const s=normalized(text), bare=s.replace(notSums,' ');
 const own=id=>subjectWords.wide[id].test(s) || subjectWords.clear[id].test(s) ||
   (id==='math' && /\d/.test(bare)) || (id==='science' && Object.values(topics).slice(1).some(re=>re.test(s)));
 // Writing and reading come first: an essay about a river is writing.
 const found=sum.test(bare) ? 'math' : ['math','writing','reading','science','history','geography'].find(id=>subjectWords.clear[id].test(s));
 // "I am writing a story" uses the Georgian and Russian word for history.
 const topic=found==='history' && subjectWords.wide.writing.test(s) ? 'writing' : found;
 if (topic) return topic===selected || own(selected) ? selected : topic;
 if (selected!=='math' || own('math')) return selected;
 return ['writing','reading','history','geography','science'].find(own) ?? selected;
}

// Recognise a small set of misconceptions and offer a way to test them.
// Never claim that the student's work was graded.
export function nextHint(topic,step,msg) {
 const s=normalized(msg);
 if(/i (?:don't|dont|do not) (?:know|understand|get it)|\bidk\b|no idea|\bstuck\b|not sure|confused|не знаю|не понимаю|не понял|запутал|არ ვიცი|ვერ გავიგე|ვერ ვხვდები|არ მესმის|დავიბენი/u.test(s))return 'guide_stuck';
 if(/i give up|too hard|this is impossible|so frustrating|не могу больше|слишком сложно|надоело|я сдаюсь|ვერ ვაკეთებ|ძალიან რთულია|აღარ შემიძლია|ვნებდები/u.test(s))return 'guide_frustrated';
 if(!step)return 'guide_'+topic+'1';
 if(topic==='lever' && /near (?:the )?hinge|closer to (?:the )?hinge|у петли|ანჯამასთან/u.test(s))return 'guide_hinge';
 if(topic==='gravity' && /heav|weight|тяжел|вес|მძიმე|წონა/u.test(s))return 'guide_weight';
 if(topic==='math' && /(?:add|plus|\+|прибав|плюс|მიმატ|დავუმატ)/u.test(s))return 'guide_reverse';
 if(topic==='fraction' && /denominator|bottoms?|add(?:ed|ing) (?:the )?(?:bottom|denominators?)|знаменател|нижн|მნიშვნელ|ქვედა/u.test(s))return 'guide_denom';
 if(['history','geography','reading'].includes(topic)&&/because|потому что|იმიტომ/u.test(s))return 'guide_evidence';
 if(topic==='writing'&&s.length<16)return 'guide_detail';
 return step===1?'guide_'+topic+'2':'studyTry';
}

// Keep topic matching on the device for both local and online hints.
// The server independently verifies the settings version before each turn.
function studyTopics(data,cats) {
 const engine=globalThis.KGTopics;
 if(!data?.terms?.length || !engine?.SWITCHABLE?.length ||
    !engine.SWITCHABLE.every(k=>typeof cats?.[k]==='boolean'))return null;
 const matcher=engine.create(data,{cats});
 return text=>matcher.matchQuery(text).hit||matcher.matchTitle(normalized(text)).hit;
}

export function setupStudy(t, dialog, loadTopics) {
 const form=$('studyForm'), box=$('studyInput'), list=$('studyMessages'), send=$('studySend'), pick=$('studyPick');
 const starters=$('studyStarter'), note=$('studyMode'), quota=$('studyQuota');
 let config, policy, seq=0, step=0, topic, previous='', left=0;
 const count=()=>{quota.textContent=t('studyLeft',{n:left})};
 function append(text,child=false){
   const p=document.createElement('p');
   p.className=child?'from-child':'from-coach'; p.textContent=text;list.append(p);
   while(list.childElementCount>8)list.firstElementChild.remove();
   list.scrollTop=list.scrollHeight;
 }
 function reset(){
   seq++;step=0;topic='';previous='';box.value='';list.replaceChildren();
   send.disabled=false;box.disabled=false;send.textContent=t('studySubmit');
   starters.hidden=false;starters.textContent=t('guide_'+pick.value+'0');
   note.textContent=t(config?.online?'studyOnline':'studyLocal');
 }
 for(const id of subjects){
   const opt=document.createElement('option');
   opt.value=id;opt.textContent=t('study_'+id);pick.append(opt);
 }
 dialog.addEventListener('close',()=>{config=null;policy=null;reset()});
 window.addEventListener('pagehide',()=>{config=null;policy=null;reset()});
 pick.onchange=()=>{const draft=box.value;reset();box.value=draft};
 $('studyClear').onclick=()=>{reset();box.focus()};
 starters.onclick=()=>{box.value=starters.textContent;box.focus()};
 form.onsubmit=async e=>{
   e.preventDefault();
   const msg=box.value.trim();
   if(!config || !msg || send.disabled)return;
   const request=++seq;
   let flag=triage(msg);
   if(flag!=='danger'&&typeof isUrgentSearch==='function'&&(isUrgentSearch(msg)||isUrgentSearch(normalized(msg))))flag='danger';
   // Give immediate help even if the optional topic file failed to load.
   const blocked=flag?null:await policy;
   if(request!==seq || !dialog.open || !config)return;
   if(!flag && !blocked){append(t('studyOffline'));return}
   if(!flag && blocked(msg))flag='boundary';
   const subject=flag ? pick.value : detectSubject(msg,pick.value);
   if(subject!==pick.value){pick.value=subject;step=0;previous='';}
   const turn={subject,flag,lang:t.lang,version:config.version};
   if(config.online && !flag){turn.text=msg;turn.previous=previous}
   box.value='';starters.hidden=true;
   if(!flag)append(msg,true);
   else {
     // No child text in alerts or in an online request. Give immediate guidance
     // even if the desktop is offline or today's normal allowance is exhausted.
     append(t('study'+flags[flag]));previous='';step=0;
   }
   send.disabled=box.disabled=true;send.textContent=t('studyBusy');
   const result=await ask('study',{turn});
   if(request!==seq || !dialog.open || !config)return;
   send.disabled=box.disabled=false;send.textContent=t('studySubmit');
   box.focus();
   if(!result){
     if(!flag){
       if(list.lastElementChild?.classList.contains('from-child') && list.lastElementChild.textContent===msg) list.lastElementChild.remove();
       box.value=msg;
       append(t('studyOffline'));
     }
     return;
   }
   if(typeof result.left==='number'){left=result.left;count();}
   if(flag)return;
   if(result.flag){
     if(list.lastElementChild?.classList.contains('from-child'))list.lastElementChild.remove();
     append(t('study'+(flags[result.flag]||'Boundary')));step=0;previous='';return}
   const fresh=concept(subject,msg);
   if(!step||(/\?$/.test(msg)&&fresh!==topic&&!['numbers','experiment'].includes(fresh))){topic=fresh;step=0}
   const online=!!config.online && safeQuestion(result.question,subject) && !blocked(result.question);
   let local=nextHint(topic,step,msg);
   if(step===2 && local==='studyTry'){
     if(config.band==='6-8')local='guide_young';
     if(config.band==='9-12')local='guide_junior';
   }
   const prompt=online?result.question:t(local);
   if(blocked(prompt)){
     append(t('studyBoundary'));previous='';step=0;return;
   }
   previous=online?prompt:'';step++;
   if(step>=3){
     append((config.online&&!online?t('studyFallback')+' ':'')+prompt);
     append(t('studyFinish'));
     previous='';step=0;
     starters.textContent=t('guide_'+pick.value+'0');starters.hidden=false;return;
   }
   append((config.online&&!online?t('studyFallback')+' ':'')+prompt);
 };
 return state=>{
   if(!state?.study){config=null;policy=null;reset();return}
   config=state.study;left=config.left;count();reset();
   const cats=config.cats;
   policy=Promise.resolve().then(loadTopics).then(data=>studyTopics(data,cats)).catch(()=>null);
 };
}
