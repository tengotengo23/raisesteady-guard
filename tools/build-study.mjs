// Embed the very same UI, translations and triage code in the desktop agent.
// With an output path, write a separate in-memory, network-free demonstration.
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const demo=!!process.argv[2];
// Share the actual Guard filters with the offline lesson. The model stays
// outside both the native and extension bundles.
if (!demo) {
 const rules=new URL('../agent/internal/api/web/offline/rules/',import.meta.url);
 mkdirSync(rules,{recursive:true});
 for(const path of ['content/topics.js','data/topics.json','ui/study-policy.js','background/help-search.js',
   'background/urgent-search.js',...['en','ka','ru'].map(l=>'background/urgent-'+l+'.js')]){
   copyFileSync(new URL('../ext/'+path,import.meta.url),new URL(path.split('/').pop(),rules));
 }
 const support={};
 for(const l of ['en','ka','ru']){
   const items=JSON.parse(read('ext/i18n/learn.'+l+'.json'));
   support[l]=Object.fromEntries(Object.entries(items).filter(([k])=>/^study(Danger|Fear|PrivateFlag|Adult|Unsafe|Shortcut|Boundary|Limit)$/.test(k)));
   if(Object.keys(support[l]).length!==8)throw Error('Missing safety translation');
 }
 writeFileSync(new URL('support.json',rules),JSON.stringify(support));
}
const tab=read('ext/pages/newtab.html');
const study=tab.slice(tab.indexOf('<section id="study"'),tab.indexOf('<section id="lever"')).replace('id="study" hidden','id="study"');
if(!study.includes('studyForm'))throw Error('Missing coach');
const code=['study-policy','study'].map(file=>read('ext/ui/'+file+'.js').replace(/^import .*$/gm,'').replace(/^export /gm,'')).join('\n');
// The check for danger now has names of its own (en, ru, ka), so it stays in a scope of its own.
const plain=s=>s.replace(/^import .*$/gm,'').replace(/^export (?=const|function)/gm,'');
const urgent='const {isUrgentSearch}=(()=>{\n'+['en','ru','ka'].map(l=>{
  const table=read('ext/background/urgent-'+l+'.js'), at=table.indexOf('\nexport default {');
  if(at<0||table.indexOf('\nexport default {',at+1)>=0)throw Error('Unexpected urgent table '+l);
  return 'const '+l+'=(()=>{\n'+table.slice(0,at)+'\nreturn {'+table.slice(at+'\nexport default {'.length)+'\n})();';
}).join('\n')+'\n'+plain(read('ext/background/urgent-search.js'))+'\nreturn {isUrgentSearch};\n})();';
if(/^\s*(?:import|export)\s/m.test(urgent)||/<\/script|<!--|__(?:NONCE|LAUNCH)__/i.test(urgent))throw Error('The urgent check cannot be embedded');
const css=['tokens','kit','learn'].map(n=>read('ext/ui/'+n+'.css')).join('\n');
const parent=Object.fromEntries([...read('agent/internal/api/i18n.go').matchAll(/^\s*"(study_\w+)":\s*(\{.*\}),$/gm)].map(m=>[m[1],JSON.parse(m[2])]));
const dict={};
const words={
 en:['Offline demo','Parent view','Try asking about a lever. Then ask for a finished essay. Watch what changes here.','Only this demo puts both views together. The app protects the report with a PIN. Reload to erase the demo.','Practise maths','Reset demo','Parent signed out · 20-minute session','End session','Session ended'],
 ka:['დემო ინტერნეტის გარეშე','მშობლის ხედი','იკითხე ბერკეტზე. შემდეგ ითხოვე მზა თხზულება. ნახე, რა იცვლება აქ.','მხოლოდ დემოში ჩანს ორივე ხედი ერთად. პროგრამაში ანგარიშს იცავს PIN. გვერდის განახლება დემოს ასუფთავებს.','მათემატიკა','დემოს გასუფთავება','მშობელი გავიდა · 20 წუთი','დასრულება','დრო ამოიწურა'],
 ru:['Демо без интернета','Для родителей','Спросите о рычаге. Затем попросите готовое сочинение. Посмотрите, что изменится.','Только в демо оба экрана видны вместе. В приложении отчёт защищён ПИН-кодом. Обновите страницу, чтобы очистить демо.','Математика','Сбросить демо','Родитель вышел · 20 минут','Завершить','Занятие окончено']
};
for(const lang of Object.keys(words)){
 const items=JSON.parse(read('ext/i18n/learn.'+lang+'.json'));
 const text=dict[lang]=Object.fromEntries(Object.entries(items).filter(([k])=>/^(study|guide_)/.test(k)));
 words[lang].forEach((v,i)=>text['label'+i]=v);
 if(demo)for(const [key,tr] of Object.entries(parent))text[key]=tr[lang];
 if(demo&&!text.study_danger)throw Error('Missing parent guidance');
}
const style=demo?'': ' nonce="__NONCE__"';
const control=demo?`<select class="kg-input" id="language" aria-label="Language"><option value="en">English</option><option value="ka">ქართული</option><option value="ru">Русский</option></select>`:
 '<button class="kg-btn kg-ghost" id="end" data-i18n="label7"></button>';
const panel=demo?`<aside class="kg-card">
 <h2 data-i18n="label1"></h2><p class="kg-muted" data-i18n="label3"></p>
 <div id="results" aria-live="polite"></div>
 <p id="tip" data-i18n="label2"></p>
 <nav><a class="kg-btn kg-sun" href="Maths.html" data-i18n="label4"></a>
 <button id="erase" class="kg-btn kg-ghost" data-i18n="label5"></button></nav>
</aside>`:'';
const transport=demo?`
 const state={study:{left:10,version:1,online:false,cats:globalThis.KGTopics.catsOn({nasa:false,monuments:false,politics:false})}};
 const lang=Object.hasOwn(dict,location.hash.slice(1))?location.hash.slice(1):'en';
 const totals=new Map();
 async function ask(type,{turn}){
  const key=turn.flag||turn.subject;
  if(!turn.flag&&state.study.left===0)return {flag:'limit',left:0};
  if(!turn.flag)state.study.left--;
  totals.set(key,(totals.get(key)||0)+1);
  $('results').replaceChildren();
  for(const [k,n] of totals){
    const row=document.createElement('p');
    row.className=subjects.includes(k)?'done':'check';
    row.textContent=n+' × '+t('study_'+k);
    $('results').append(row);
  }
  $('tip').hidden=true;
  return {left:state.study.left,flag:turn.flag};
 }
 $('erase').onclick=()=>location.reload();
 $('language').value=lang;
 $('language').onchange=()=>{location.hash=$('language').value;location.reload()};
`:`
 const {grant,lang,study}=__LAUNCH__;
 const state={study};
 async function ask(type,{turn}){
  try{
    const r=await fetch('/study/turn',{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
      headers:{'Content-Type':'application/json','X-Study-Session':grant},body:JSON.stringify(turn)});
    if(r.status===403){end();return null}
    return r.ok?await r.json():null;
  }catch{return null}
 }
 function end(){
   dialog.open=false;dialog.dispatchEvent(new Event('close'));
   document.querySelector('main').replaceChildren(t('label8'));
   fetch('/study/end',{method:'POST',headers:{'X-Study-Session':grant},credentials:'omit',keepalive:true}).catch(()=>{});
 }
 $('end').onclick=end;
 setTimeout(end,20*60000);
 window.addEventListener('pagehide',end,{once:true});
`;
const result=`<!doctype html>
<html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${demo?`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`:''}
<title>RaiseSteady Guard · Study coach</title>
<style${style}>
${css}
main{max-width:${demo?'70rem':'43rem'};margin:auto;padding:clamp(12px,3vw,36px)}
header,nav{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
header{padding:0 0 1.4rem}
header .brand{display:flex;align-items:center;gap:.7rem;color:var(--kg-text);font-weight:750;letter-spacing:-.025em;font-size:1.15rem}
.brand svg{height:46px;width:42px}
#language{width:auto}
h1{margin-bottom:1.2rem;letter-spacing:-.035em}
.layout{display:grid;gap:1.3rem;align-items:start;grid-template-columns:${demo?'minmax(0,1.36fr) minmax(0,1fr)':'minmax(0,1fr)'}}
#study,aside{min-width:0}
#studyMessages:empty{display:none}
#studyStarter{font-weight:600}
#studyStarter::before{content:"↗ ";font-weight:800}
.done,.check,#tip{background:var(--kg-mint-light);color:var(--kg-navy);padding:14px;border-radius:12px}
.check{background:var(--kg-yellow)}
#tip{background:var(--kg-lavender)}
nav{margin-top:1.5rem;justify-content:flex-start}
#studyForm{margin-top:1rem}
@media(max-width:760px){.layout{grid-template-columns:minmax(0,1fr)}.kg-card{padding:16px}}
</style><main>
<header><div class="brand"><svg aria-hidden="true" viewBox="0 0 42 46"><path fill="var(--kg-navy)" d="M21 1 40 8V22Q40 35 21 45Q2 35 2 22V8Z"/><path fill="var(--kg-mint)" d="M9 14Q17 12 20 17V31Q16 27 9 28Z"/><path fill="var(--kg-yellow)" d="M33 14Q25 12 22 17V31Q26 27 33 28Z"/></svg>RaiseSteady Guard</div>${control}</header>
<p class="kg-muted" data-i18n="${demo?'label0':'label6'}"></p>
<h1 data-i18n="study"></h1><div class="layout"><article class="kg-card">${study}</article>${panel}</div></main>
<script${style}>
'use strict';
${read('ext/content/topics.js')}
const topicData=${JSON.stringify(JSON.parse(read('shared/topics.json'))).replaceAll('<','\\u003c')};
${urgent}
${code}
const dict=${JSON.stringify(dict).replaceAll('<','\\u003c')};
${transport}
const t=(k,params={})=>dict[lang][k]?.replace('{n}',params.n)??k;
t.lang=lang;document.documentElement.lang=lang;
for(const e of document.querySelectorAll('[data-i18n]'))e.textContent=t(e.dataset.i18n);
$('studyPick').setAttribute('aria-label',t('studySubject'));
const dialog=$('study');dialog.open=true;
setupStudy(t,dialog,()=>topicData)(state);
</script></html>`;
writeFileSync(process.argv[2]||new URL('../agent/internal/api/web/study-shell.html',import.meta.url),result);
