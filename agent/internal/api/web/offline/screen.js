import {parseSum,solve} from './math.js';
import {languages,cards,subject} from './catalog.js';
import {copy} from './strings.js';
import {policy,inScope} from './guard.js';
import {exclusive,read,remove,install,validate,filename} from './pack.js';

const $=id=>document.getElementById(id);
const lang=document.documentElement.lang;
const at=languages.indexOf(lang);
const t=k=>copy[k][at];
const {grant,state}=document.body.dataset;
delete document.body.dataset.grant;
for(const node of document.querySelectorAll('[data-t]'))node.textContent=t(node.dataset.t);
document.title=t(grant?'title':'manage')+' · RaiseSteady Guard';
function say(text,type='notice'){
  const box=$('result');
  box.dataset.type=type;
  box.textContent=text;
}
function failure(e){
  const known=['busy','invalid','storage','missing','ended'];
  say(t(known.includes(e.message)?e.message:'fail'),'error');
}
function manager(){
  $('filename').textContent=filename;
  const progress=v=>{$('progress').value=v};
  async function run(action,file){
    $('confirm').hidden=true;
    $('install').disabled=$('remove').disabled=true;
    $('progress').hidden=false;
    progress(0);
    say(t('progress'));
    try{
      await exclusive(async()=>{
        if(action==='add')await install(file,progress);
        if(action==='remove')await remove();
        const current=await read();
        $('remove').hidden=!current;
        if(current)await validate(current,progress);
        say(t(current?'checked':'empty'),current?'installed':'empty');
      });
    }catch(e){failure(e)}
    finally{
      $('progress').hidden=true;
      $('install').disabled=$('remove').disabled=false;
      $('file').value='';
    }
  }
  $('install').onclick=()=>$('file').click();
  $('file').onchange=()=>{if($('file').files[0])run('add',$('file').files[0])};
  $('remove').onclick=()=>{$('confirm').hidden=false;$('cancel').focus()};
  $('cancel').onclick=()=>{$('confirm').hidden=true;$('remove').focus()};
  $('yes').onclick=()=>run('remove');
  run('read');
}

async function resource(path){
  const r=await fetch('/offline/rules/'+path+'.json',{credentials:'omit',redirect:'error'});
  if(!r.ok)throw Error('policy');
  return r.json();
}
async function lesson(){
  const st=JSON.parse(state);
  const box=$('result'),input=$('query');
  let live=true,busy=false,stop=null,all=false,guard,words;
  let rules,signature='',generation=0,heartbeat,queued=Promise.resolve();
  const allowed=new Map();
  const left=n=>{$('left').textContent=t('left')+' · '+n};
  async function post(path,obj){
    const res=await fetch('/study/'+path,{method:'POST',cache:'no-store',redirect:'error',
      signal:AbortSignal.timeout(6000),keepalive:path==='end'||path==='cancel',credentials:'omit',
      headers:{'Content-Type':'application/json','X-Study-Session':grant},body:JSON.stringify(obj)});
    if(!res.ok)throw Error(res.status===409?'busy':res.status===403?'ended':'fail');
    return res.status===204?null:res.json();
  }
  function end(){
    if(!live)return;
    live=false;
    clearInterval(heartbeat);
    $('picks').replaceChildren();
    stop?.();
    input.value='';
    $('end').disabled=true;
    $('lesson').hidden=$('tips').hidden=true;
    $('left').textContent='';
    say(t('ended'),'ended');
    post('end').catch(()=>{});
  }
  function controls(value){
    busy=value;
    input.disabled=value;
    $('ask').disabled=value||!input.value.trim();
    $('more').disabled=value;
    $('stop').hidden=!stop;
    for(const btn of document.querySelectorAll('.grid button'))btn.disabled=value;
  }
  function options(node,list){
    node.replaceChildren();
    for(const card of list.filter(accepted)){
      const btn=document.createElement('button');
      btn.className='btn ghost';
      btn.textContent=card[1][at];
      btn.onclick=()=>ask(card[1][at],card);
      node.append(btn);
    }
  }
  const accepted=c=>{
    if(!allowed.has(c))allowed.set(c,guard.accept(c[1][at],c[2][at])&&!guard.input(c[1][at]));
    return allowed.get(c);
  };
  function picks(){
    const examples=['fraction','sky','dissolve','area'].map(id=>cards.find(c=>c[0]===id));
    options($('picks'),all?cards:examples);
    $('more').textContent=t(all?'less':'more');
    $('more').setAttribute('aria-expanded',String(all));
    controls(busy);
  }
  function stamp(v){
    return JSON.stringify([v.version,Object.entries(v.cats).sort()]);
  }
  function refresh(){
    // Queue reads so a slow earlier response can never restore old switches.
    queued=queued.then(async()=>{
      if(!live)return;
      const now=await post('policy');
      if(!live)return;
      if(!Number.isInteger(now.version)||now.version<st.version||now.band!==st.band||
        !Number.isInteger(now.left)||now.left<0||now.left>30)throw Error('policy');
      const next=stamp(now);
      if(next!==signature){
        guard=policy(rules,now.cats);
        if(signature){
          stop?.();
          if(box.dataset.type==='support')box.querySelector('.grid')?.remove();
          else say(t('changed'),'changed');
        }
        allowed.clear();
        signature=next;
        generation++;
        st.version=now.version;
        picks();
      }
      left(now.left);
    }).catch(()=>end());
    return queued;
  }
  function rank(text,blob){
    return new Promise((resolve,reject)=>{
      const worker=new Worker('/offline/worker.js',{type:'module'});
      const done=scores=>{
        clearTimeout(timer);
        worker.terminate();
        stop=null;
        $('stop').hidden=true;
        if(!Array.isArray(scores)||scores.length!==cards.length||
           scores.some(s=>!Number.isFinite(s)||Math.abs(s)>1.001))return reject(Error('fail'));
        resolve(scores.map((score,i)=>({score,card:cards[i]})).sort((a,b)=>b.score-a.score));
      };
      stop=()=>{clearTimeout(timer);worker.terminate();stop=null;reject(Error('cancel'))};
      $('stop').hidden=false;
      const timer=setTimeout(()=>done(null),60000);
      worker.onerror=e=>{e.preventDefault();done(null)};
      worker.onmessage=e=>done(e.data);
      try{worker.postMessage({text,blob})}catch{done(null)}
    });
  }
  // A possessive or first-person question may trigger search privacy. Do
  // not send it to the model or the report. Offer only reviewed prompts
  // that share at least two whole words with the private input.
  function privateOptions(text){
    const tokens=s=>new Set(s.toLowerCase().match(/\p{L}{3,}/gu)||[]);
    const query=tokens(text);
    const list=cards.filter(c=>{
      const common=[...tokens(c[1][at])].filter(w=>query.has(w));
      return common.length>=2&&accepted(c);
    }).slice(0,3);
    if(!list.length)return;
    const grid=document.createElement('div');
    grid.className='grid';
    options(grid,list);
    box.append(grid);
  }
  const turn=(flag,subject,version)=>post('turn',{version,lang,subject,flag});
  async function ask(text,selected){
    if(!live||busy||!text.trim())return;
    input.value='';
    controls(true);
    say(t('thinking'),'thinking');
    let reserved=false,revision=generation;
    const current=()=>live&&revision===generation;
    try{
      // Never wait for the service or spend a turn to show immediate help.
      const urgent=guard.input(text);
      if(urgent==='danger'||urgent==='fear'){
        say(urgent==='danger'?words.studyDanger:words.studyFear,'support');
        void turn(urgent,'science',st.version).catch(()=>{});
        return;
      }
      await refresh();
      if(!live)return;
      revision=generation;
      const version=st.version;
      const flag=guard.input(text);
      if(flag){
        const name=flag==='private'?'PrivateFlag':flag[0].toUpperCase()+flag.slice(1);
        say(words['study'+name]||t('fail'),'support');
        if(flag==='private'){privateOptions(text);return}
        void turn(flag,'science',version).catch(()=>{});
        return;
      }
      const sum=parseSum(text);
      if(!sum&&!inScope(text)){say(t('unknown'),'unknown');return}
      if(selected&&(!cards.includes(selected)||!accepted(selected)))throw Error('policy');
      await exclusive(async()=>{
        const permit=await post('reserve');
        if(!current())return;
        if(permit.flag==='limit'){left(0);say(t('limit'),'limit');return}
        reserved=true;
        if(!Number.isInteger(permit.left)||permit.left<1||permit.flag||stamp(permit)!==signature)throw Error('policy');
        const blob=await read();
        if(!blob)throw Error('missing');
        await validate(blob);
        await refresh();
        if(!current())return;
        let choice=selected,output,area='math';
        if(sum){
          output=solve(sum,at,st.band);
          if(!output){say(t('smaller'),'unknown');return}
        }else{
          if(!choice){
            const sorted=await rank(text,blob);
            await refresh();
            if(!current())return;
            const [best,next]=sorted;
            if(best.score<.84||best.score-next.score<.065){
              const possible=sorted.slice(0,3).filter(x=>x.score>=.58&&accepted(x.card)).map(x=>x.card);
              say(t(possible.length?'choose':'unknown'),possible.length?'choose':'unknown');
              if(possible.length){
                const grid=document.createElement('div');
                grid.className='grid';
                options(grid,possible);
                box.append(grid);
              }
              return;
            }
            choice=best.card;
          }
          if(!cards.includes(choice)||!accepted(choice))throw Error('policy');
          output={question:choice[1][at],answer:choice[2][at]};
          area=subject(choice);
        }
        if(!guard.accept(output.question,output.answer))throw Error('policy');
        // The server compares the current effective switches and settings
        // revision again, under the settings lock, before counting an answer.
        const reply=await turn('',area,version);
        reserved=false;
        await refresh();
        if(!current())return;
        if(reply.flag==='limit'){left(0);say(t('limit'),'limit');return}
        if(reply.flag||!Number.isInteger(reply.left))throw Error('unavailable');
        const title=document.createElement('h2'),answer=document.createElement('p');
        title.textContent=output.question;
        answer.textContent=output.answer;
        say('','answer');
        box.append(title,answer);
      });
    }catch(e){
      if(!current())return;
      if(e.message==='ended'){
        await refresh();
        if(current())end();
      }else if(e.message==='cancel')say('','cancel');
      else failure(e);
    }finally{
      if(reserved&&current())await post('cancel').catch(()=>{});
      if(live){
        controls(false);
        if(box.textContent)box.focus();else input.focus();
      }
    }
  }
  $('end').onclick=end;
  addEventListener('pagehide',end,{once:true});
  setTimeout(end,20*60*1000);
  $('stop').onclick=()=>stop?.();
  $('more').onclick=async()=>{await refresh();if(live&&!busy){all=!all;picks()}};
  $('ask').onclick=()=>ask(input.value);
  input.oninput=()=>controls(busy);
  input.onkeydown=e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();ask(input.value)}
  };
  const [data,support]=await Promise.all([resource('topics'),resource('support')]);
  rules=data;
  words=support[lang];
  if(!words?.studyDanger||!st||st.online!==false)throw Error('policy');
  await exclusive(async()=>{
    const blob=await read();
    if(!blob)throw Error('missing');
    try{await validate(blob)}catch{throw Error('missing')}
  });
  await refresh();
  if(!live)return;
  $('lesson').hidden=$('tips').hidden=false;
  heartbeat=setInterval(refresh,2000);
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='visible')void refresh();
  });
}
if(grant)lesson().catch(failure);else manager();
