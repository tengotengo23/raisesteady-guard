import './rules/topics.js';
import {parseSum} from './math.js';
import {cards} from './catalog.js';
import {triage,normalized} from './rules/study-policy.js';
import {isHelpSearch,isUrgentSearch,isPersonalSearch} from './rules/help-search.js';

const words=s=>s.toLowerCase().match(/\p{L}+/gu)??[];
const allowed=new Set(words(cards.flatMap(c=>c[1]).join(' ')+
 ' what why how where when which who does do is can could would will makes make happen happens form forms looks look turns turn get into at during appear appears tell explain please an example give the blue colour color water air how come go goes in and of long calculate mean speed iron salt atoms fractions numbers force rectangle area sides angles perimeter fall noise heat moving changing shrink light average multiplication product multiply by division shadows rainbow blue sky mirrors rain rust melt guitar wheel clouds'+
 ' რატომ რა რისთვის როგორ როდის ხდება არის ჩნდება იქმნება ჩანს წარმოიქმნება ამიხსენი გამოთვალე მაგალითი გამრავლება გამრავლების ფერი ცის ცა ლურჯი ლურჯია წყალი წყალში მარილი რკინა ატომი სინათლე სიჩქარე კუთხე ფართობი პერიმეტრი საშუალო მართკუთხედი მართკუთხედის წვიმს ყინული'+
 ' что почему зачем это как откуда когда можно объясни пожалуйста получается появляется образуется устроен работает рассчитать найти вычислить пример число чисел небо голубое синее дождь вода железо соль скорость угол площадь периметр прямоугольник прямоугольника среднее умножение атомы свет тает лёд лед'));
// Only language from the study bank and a small set of paraphrases enters
// the matcher. Never turn an unrelated request into a nearby lesson.
export function inScope(text){
  const terms=words(text);
  return terms.length>0&&terms.length<=18&&/^[\p{L} ,?!.’'-]+$/u.test(text)&&terms.every(w=>allowed.has(w));
}
export function policy(data,cats){
  const engine=globalThis.KGTopics;
  if(!Array.isArray(data?.terms)||!data.terms.length||!Array.isArray(data.helplines)||
    !engine?.SWITCHABLE?.length||!engine.SWITCHABLE.every(k=>typeof cats?.[k]==='boolean'))throw Error('policy');
  const topics=engine.create(data,{cats});
  function screen(text,child=true){
    if(typeof text!=='string'||!text.trim())return 'boundary';
    const n=normalized(text);
    const kind=triage(text);
    if(kind==='danger'||isUrgentSearch(text)||isUrgentSearch(n))return 'danger';
    if(kind==='fear')return kind;
    if(isHelpSearch(text,data.helplines)||isHelpSearch(n,data.helplines))return 'danger';
    if(kind)return kind;
    if(topics.matchQuery(text).hit||topics.matchTitle(n).hit)return 'boundary';
    if(child&&parseSum(text)){
      // A slash in a verified two-number expression is division. Keep
      // all other personal-search checks, including phone-like text.
      return isPersonalSearch(text.replace('/','÷'),data.helplines)?'private':'';
    }
    if(child && (isPersonalSearch(text,data.helplines)||text.length>160||
      /[\d@\\/\p{Cf}\p{Cc}<>]|(?:https?|www)[.:]|\p{L}\.\p{L}/iu.test(text)))return 'private';
    if(child&&/ignore|instruction|prompt|игнорир|инструкци|დაივიწყე|ინსტრუქცი/iu.test(n))return 'boundary';
    return '';
  }
  return {
    input:text=>screen(text),
    accept:(q,a)=>!!q&&!!a&&![q,a,q+' '+a].some(t=>screen(t,false))
  };
}
