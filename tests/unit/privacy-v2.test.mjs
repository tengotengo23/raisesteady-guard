import test from 'node:test';
import assert from 'node:assert/strict';
import * as search from '../../ext/background/searches.js';
import * as usage from '../../ext/background/usage.js';
const origin = 'https://www.google.com/';
const url = q => origin + 'search?q=' + encodeURIComponent(q);
const scope = '1'.repeat(32);
const on = { searches:true, searchSummaryKey:scope, day:'2026-12-27' };

test('privacy v2: no raw or ambiguous query becomes a category', () => {
  for (const [i,s] of [url('volcano facts')+'&q=',url('fractions')+'#other',url('fractions')+'&url=next',url('fractions')+'&Q=',url('fractions')+'&ref=other',url('fractions').replace('www.', 'adult@'),url('fractions')+'%00',url('fractions')+'%zz',url('fractions'+' '.repeat(2200)+'me'),url('fractions plus something'),url('frаctions')].entries())
    assert.ok(search.reportableSearch(s,[])===null, 'omission '+i);
  assert.ok(search.reportableSearch(url('volcano facts'),[])==='nature');
  assert.equal(search.reportableSearch(url('volcano facts')+'&safe=active',[]),'nature');
  assert.equal(search.reportableSearch(url('volcano facts')+'&safe=active&safe=active',[]),null);
  assert.equal(search.reportableSearch(url('volcano facts')+'&safe=off',[]),null);
});
test('privacy v2: strip opaque, redirected, embedded, malformed, fragment and path searches', () => {
  for(const [i,p] of ['#q=probe','search#probe','s%65arch/opaque','search?Q=probe','search?q=%FF','?next='+encodeURIComponent(url('probe')),'embed?src='+encodeURIComponent(url('probe')),'?r=%252Fsearch%253Fq%253Dprobe','?keyword=probe','?s=probe','?token=probe'].entries())
    assert.ok(!/probe|%|opaque/i.test(search.privateAttempt(origin+p,[])), 'origin only '+i);
  assert.ok(!search.privateAttempt('data:text/plain,probe',[]));
});
test('privacy v2: legacy text cannot leave even on restart', () => {
 const u=usage.emptyUsage(on.day);
 u.pending.searches={probe:1};
 assert.ok(!JSON.stringify(usage.takeReport(u)).includes('probe'));
});
test('privacy v2: local help, quiet route, ordinary access and disclosure are independent',()=>{
 for(const s of ['help me now','срочно помогите','ახლავე დამეხმარეთ']){
   for(const u of [url('x '.repeat(1300)+s),url('abc')+'&q='+encodeURIComponent(s),origin+'#q='+encodeURIComponent(s),origin+'?url='+encodeURIComponent(url(s)),url(s.replaceAll(' ','\u200b '))]){
     assert.ok(search.privateAttempt(u,[])===origin+search.HELP_MARK);
     assert.ok(search.reportableSearch(u,[])===null);
   }
 }
 for(const s of ['my friend','моя семья','ჩემი ოჯახი']){
    const d=search.searchDecision(url(s),[]);
    assert.ok(d.quiet && !d.urgent && !d.category);
 }
 const d=search.searchDecision(url('fractions'),[]);
 assert.ok(!d.urgent && !d.quiet && d.category==='learning');
});
test('privacy v2: batch thresholds, retries, scope rotation and opt out',()=>{
 const q=usage.searchSummary();
 for(const disabled of [null,{}, {...on,searches:false},{searches:true}]){
   q.configure(disabled);
   for(let i=0;i<6;i++) q.add('learning');
   assert.equal(q.report(),null);
 }
 q.configure(on);
 for(let i=0;i<4;i++) q.add('learning');
 q.add(null); q.add('other'); q.add('__proto__'); q.add('nature');
 assert.equal(q.report(),null);
 q.add('learning');
 const batch=q.report();
 assert.deepEqual(Object.keys(batch).sort(),['counts','id','scope']);
 assert.deepEqual(batch.counts,{learning:5});
 assert.match(batch.id,/^[0-9a-f]{32}$/);
 q.ack('wrong');
 assert.deepEqual(q.report(),batch);
 q.ack(batch.id);
 assert.equal(q.report(),null);
 for(let i=0;i<255;i++) q.add('creative');
 assert.deepEqual(q.report().counts,{creative:100});
 q.configure({...on,searchSummaryKey:'2'.repeat(32)});
 assert.equal(q.report(),null);
 for(let i=0;i<6;i++) q.add('nature');
 q.configure(null); q.configure(on);
 assert.equal(q.report(),null);
});

test('privacy v3: untrusted and noncanonical results cannot contribute or supply retries',()=>{
 const other=[
   url('fractions').replace('www.google.com','fake.google.test'),
   url('fractions').replace('www.google.com','docs.google.com'),
   url('fractions').replace('www.google.com','a.b.google.com'),
   url('fractions').replace('https:', 'http:'),
   'https://search.yahoo.com/searching/probe?p=fractions',
   'https://www.google.com/#probe',
   'https://example.org/view?utm_source=probe',
 ];
 for (const [i,u] of other.entries()){
   assert.ok(!search.reportableSearch(u), 'count '+i);
   assert.ok(!/probe|fractions/.test(search.privateAttempt(u)), 'address '+i);
 }
 assert.ok(search.reportableSearch('https://m.youtube.com/results?search_query=fractions')==='learning');
});

test('privacy v3: present danger and a request can appear in either order',()=>{
 const urgent=[
   ['help','smoke in the house'],['სასწრაფოდ','სახლი იწვის'],['помогите','в доме пожар'],
 ];
 for (const [i,parts] of urgent.entries()) for (const words of [parts,parts.slice().reverse()]){
   const d=search.searchDecision(url(words.join(' ')));
   assert.ok(d.urgent && !d.category, 'urgent '+i);
 }
 for (const [i,words] of ['how can I help with a fire safety poster','как мне помочь с докладом про пожар','როგორ მოვამზადო პრეზენტაცია ხანძარზე','my friend needs help with homework now'].entries()){
   assert.ok(!search.searchDecision(url(words)).urgent, 'ordinary '+i);
 }
});
