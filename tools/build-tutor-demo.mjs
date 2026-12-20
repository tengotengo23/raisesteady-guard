// Share a single, offline, no-install example while managed browser releases
// are pending. Use the actual lesson renderer and question generator. The tiny
// in-memory stand-in for the Go agent has no PIN, persistence or networking.
import { readFileSync, writeFileSync } from 'node:fs';
const read = file => readFileSync(new URL('../ext/'+file, import.meta.url),'utf8');
const html = read('pages/newtab.html');
const math = html.slice(html.indexOf('<section id="math"'),html.indexOf('<section id="audiobook"')).replace('id="math" hidden','id="math"');
const ui = read('ui/learn.js');
const code = [
  read('ui/learn-data.js'), read('ui/tutor.js'),
  ui.slice(ui.indexOf('function setupMath'),ui.indexOf('export function setupLearning'))
].map(s=>s.replace(/^import .*$/gm,'').replace(/^export /gm,'')).join('\n');
const strings = JSON.parse(read('i18n/learn.en.json'));
strings.coachPrivacy = 'This preview keeps only practice results in this tab. Reloading clears them.';
const css = ['tokens','kit','learn'].map(n=>read('ui/'+n+'.css')).join('\n');
if (!math || !code.includes('function setupMath') || !process.argv[2]) throw new Error('Pass a destination HTML file.');
writeFileSync(process.argv[2],`<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">
<title>RaiseSteady Guard AI · Try a maths lesson</title>
<style>
${css}
main{width:min(1060px,94%);margin:auto;padding:clamp(16px,4vw,48px) 0}
header,nav,.pair{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:space-between}
header{padding-bottom:18px;border-bottom:1px solid var(--kg-line)}
.brand{display:flex;align-items:center;gap:12px;font-size:1.12rem;font-weight:760;letter-spacing:-.02em}
.tag{font-weight:650;font-size:.83rem;padding:6px 14px;color:var(--kg-navy);background:var(--kg-mint-light);border-radius:99px}
h1{font:700 clamp(2.1rem,4.9vw,3.9rem)/1.04 Georgia,serif;letter-spacing:-.04em;margin:32px 0 16px;color:var(--kg-accent)}
.deck{max-width:68ch;font-size:1.13rem}
nav{margin:22px 0 16px}
select{padding:8px;background:var(--kg-surface);color:var(--kg-text);border:1px solid var(--kg-line);border-radius:10px;font:inherit;max-width:100%}
label{font-weight:600}
.cols{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:20px;align-items:start}
#lesson{width:100%;max-height:none}
#coach{border:0;padding:0}
#coach strong,.eyebrow{font-size:.83rem;letter-spacing:.09em;text-transform:uppercase}
#coachPhase{display:block;margin:.2em 0;font-weight:700;font-size:1.36rem}
#mathStep{margin:10px 0 18px;color:var(--kg-text)}
#mathFeedback{background:var(--kg-soft);border-radius:var(--kg-radius-s);padding:14px}
#mathQuestion{font-size:clamp(1.55rem,3.6vw,2.5rem);letter-spacing:.025em}
#myTask summary{color:var(--kg-accent);font-weight:650}
aside.kg-card{background:var(--kg-navy);color:var(--kg-card);border-color:transparent}
aside .eyebrow{color:var(--kg-mint)}
aside h2{margin:8px 0 12px;font-size:1.48rem}
.pair{display:grid;grid-template-columns:1fr auto;border-top:1px solid var(--kg-muted);padding:14px 0}
output{font:700 1.5rem Georgia;color:var(--kg-yellow);font-variant-numeric:tabular-nums}
aside p{margin:10px 0 16px;font-size:.96rem}
#tomorrow{background:var(--kg-yellow);color:var(--kg-navy);width:100%;border:0}
#tomorrow:disabled{opacity:.6}
footer{font-size:.9rem;margin:20px 0 0}
@media(max-width:745px){.cols{grid-template-columns:1fr}.brand{font-size:1rem}h1{margin-top:20px}nav label{display:grid;gap:6px}}
</style>
<main>
<header><div class="brand">
<svg aria-hidden="true" width="40" height="44" viewBox="0 0 40 44">
<path fill="#75c5a8" d="M20 1 38 8v11c0 11-6 18-18 24C8 37 2 30 2 19V8Z"/>
<path d="M11 22l6 6 12-15" fill="none" stroke="#282858" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
</svg> RaiseSteady Guard AI</div><span class="tag">Offline preview</span></header>
<h1>Can I solve the next one myself?</h1>
<p class="deck kg-muted">Try a problem together. Then try a different one without hints. Come back a day later to see what stuck.</p>
<nav>
<label>Practice level &nbsp;<select id="age">
<option value="3-5">3–5 · Counting</option><option value="6-8">6–8 · Subtraction</option>
<option value="9-12" selected>9–12 · Equal groups</option><option value="13-15">13–15 · Brackets</option>
<option value="16-17">16–17 · Variables</option></select></label>
<button class="kg-btn kg-ghost" id="restart">Start over</button></nav>
<div class="cols">
<article id="lesson" class="kg-card" aria-label="Practice">${math}</article>
<aside class="kg-card">
<span class="eyebrow">Parent view &nbsp; / &nbsp; <span id="day">Day 1</span></span>
<h2>Working independently</h2>
<div class="pair">Practice with help<output id="helped">—</output></div>
<div class="pair">First try without hints<output id="solo">—</output></div>
<div class="pair">Of those, on a later day<output id="later">—</output></div>
<p id="note" aria-live="polite"></p>
<button class="kg-btn" id="tomorrow" disabled>Simulate tomorrow</button>
</aside>
</div>
<footer class="kg-muted">This example uses the Guard maths exercises with a simulated parent report and clock. No login, device protection or charges. Switching levels clears this example.</footer>
</main>
<script>
const $ = id=>document.getElementById(id);
const dict = ${JSON.stringify(strings)};
const t = k=>dict[k];
for(const el of document.querySelectorAll('[data-i18n]'))el.textContent=t(el.dataset.i18n);
${code}
let day, rows, deferred;
const record = () => ({checks:[],guided:0,hinted:0,reviews:0,remembered:0,last:0});
const score = (n,total) => total ? n+' / '+total : '—';
function report() {
  const data=Object.values(rows);
  const sum = field=>data.reduce((s,r)=>s+r[field],0);
  const checks=data.flatMap(r=>r.checks);
  $('day').textContent='Day '+day;
  $('helped').textContent=score(sum('hinted'),sum('guided'));
  $('solo').textContent=score(checks.filter(Boolean).length,checks.length);
  $('later').textContent=score(sum('remembered'),sum('reviews'));
  $('tomorrow').disabled=!data.some(r=>r.last===day);
  $('note').textContent=checks.length ?
    (checks.at(-1)?'Ask “How did you know what to do first?”':'A second try is welcome. The first try stays in this count.') :
    sum('guided') ? 'Now let the learner try a different question alone.' :
    $('age').value==='9-12'?'Try entering 25 on the first step. Watch how the tutor responds to the mistake.':'Try a hint. Then see if you can do the next one on your own.';
}
async function ask(_, {skill,event}) {
  const r = rows[skill] ||= record();
  if(event!=='plan'){
    r.last=day;
    if(['guided','hinted'].includes(event)) {
      r.guided++; if(event==='hinted')r.hinted++;
    }else{
      const ok=event==='first'||event==='reviewFirst';
      r.checks.push(ok);
      if(event.startsWith('review')){r.reviews++;if(ok)r.remembered++}
    }
    report();
  }
  const p=r.checks.reduce((p,ok)=>{
    const a=ok ? .88 : .12,b=ok ? .18 : .82;
    return .12+.88*p*a/(p*a+(1-p)*b);
  },.35);
  return {mode:p<.3?'steps':p>.85&&r.checks.length>1?'stretch':'practice',
    review:!!r.last&&r.last<day,variant:(8+2*(day-1)+r.checks.length*5)%96+1,skill};
}
const reset = setupMath(t);
function start(){
  day=1; rows={}; report();
  reset($('age').value,true);
  clearTimeout(deferred);
  if($('age').value==='9-12') deferred=setTimeout(()=>{
    $('factor').value='3';$('addend').value='5';$('total').value='20';$('taskForm').requestSubmit();
  },0);
}
$('age').onchange=$('restart').onclick=start;
$('tomorrow').onclick=()=>{
  day++;report();
  const which=Object.keys(rows).find(k=>rows[k].last===day-1);
  reset($('age').value,true,which);
};
start();
</script></html>`);
