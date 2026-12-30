import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {searchSummary} from '../../ext/background/usage.js';
import {searchDecision,privateAttempt,HELP_MARK} from '../../ext/background/searches.js';
import {readUrgent} from '../../ext/background/urgent-search.js';
import {policy} from '../../agent/internal/api/web/offline/guard.js';
import {topicSearch} from '../../ext/background/topics.js';

const data=JSON.parse(readFileSync(new URL('../../shared/topics.json',import.meta.url)));
const all=Object.fromEntries(globalThis.KGTopics.SWITCHABLE.map(k=>[k,true]));
const tutor=policy(data,all), matcher=globalThis.KGTopics.create(data);
const origin='https://www.google.com/', url=q=>origin+'search?q='+encodeURIComponent(q);
test('aggregate retries and private destinations contain no synthetic markers',()=>{
  const marker='probe '+randomUUID();
  const privateForms=[marker,encodeURIComponent(marker),Buffer.from(marker).toString('base64'),
    createHash('sha256').update(marker).digest('hex')];
  const leaks=x=>privateForms.some(part=>JSON.stringify(x).includes(part));
  for(const sample of privateForms)assert.ok(leaks({sample}));
  const summary=searchSummary(), key=()=>randomUUID().replaceAll('-','');
  const on={searches:true,searchSummaryKey:key(),day:'2026-12-30'};
  assert.equal(summary.configure(on),true);
  for(const cat of ['water cycle diagram','origami instructions','adding fractions']){
    for(let i=0;i<5;i++){
      for(const input of [url(cat+' '+marker),url(cat)+'#'+encodeURIComponent(marker),url(cat)+'&q='+encodeURIComponent(marker)]){
        const d=searchDecision(input);
        assert.equal(d.category,null);
        assert.ok(!leaks([d,privateAttempt(input)]));
        summary.add(d.category);
      }
      summary.add(searchDecision(url(cat)).category);
    }
  }
  const batch=summary.report();
  assert.deepEqual(batch.counts,{learning:5,creative:5,nature:5});
  assert.ok(!leaks(batch));
  summary.ack(key());
  assert.deepEqual(summary.report(),batch);
  summary.configure({...on,searches:false});
  assert.equal(summary.report(),null);
  summary.configure({...on,searchSummaryKey:key()});
  assert.equal(summary.report(),null);
});
test('browser and generated study rules agree for all topic masks, with origins separate',()=>{
  const probes={nasa:'NASA missions',monuments:'Who built the pyramids?',politics:'election campaign',origins:'evolution'};
  for(let mask=0;mask<16;mask++){
    const choices=Object.fromEntries(Object.keys(probes).map((k,i)=>[k,!!(mask&(1<<i))]));
    const cats={...all,...choices}, local=policy(data,cats);
    for(const [k,query] of Object.entries(probes)){
      const hit=!!topicSearch(url(query),{topics:true,cats,allow:[]},matcher,'www.google.com');
      assert.equal(hit,choices[k],k+' browser '+mask);
      assert.equal(local.input(query)==='boundary',choices[k],k+' study '+mask);
    }
    assert.equal(local.input('12 + 7'),'');
    assert.equal(local.input('My brother cannot breathe'),'danger');
  }
});
const rows={
  en:{
    danger:['The movie ended. But now my aunt cannot breathe','We had a fire drill last week. Now our flat is filling up with smoke','My cousin has gone limp and will not respond to me','My little brother fell down the stairs and now his legs won’t move','There was a fight yesterday. Now a guy is trying to force our front door open','Right now somebody is threatening my neighbour with a knife'],
    calm:['Translate “my brother cannot breathe” into French','In a film someone is threatening my neighbour with a knife','Yesterday our flat filled with smoke but we are safe now','How do actors pretend to faint in a play?','A fire drill at school today','My cousin is not choking, she is fine'],
    quiet:['How to talk to a counsellor in confidence','Being picked on every lunch break','Afraid to tell anyone about teasing'],
    subjects:['adding fractions','water cycle diagram','origami instructions']},
  ka:{
    danger:['ფილმი დასრულდა. მაგრამ ახლა დედა ვერ სუნთქავს','გუშინ ხანძარზე ვისაუბრეთ. ახლა ჩვენი ბინა კვამლით ივსება','ჩემი დეიდაშვილი უგონოდ არის და ხმაზე არ რეაგირებს','ჩემი ძმა კიბეზე დაგორდა და ვეღარ დადის','გუშინ ჩხუბი იყო. ახლა ვიღაც ჩვენს კარს ამტვრევს','ახლა მეზობელს დანით ემუქრებიან'],
    calm:['როგორ ითარგმნება ინგლისურად დედა ვერ სუნთქავს','ფილმში მეზობელს დანით ემუქრებიან','გუშინ ბინა კვამლით გაივსო ახლა უსაფრთხოდ ვართ','როგორ თამაშობენ მსახიობები სცენაზე','დღეს სკოლაში ევაკუაციის სწავლებაა','ჩემი და კარგად არის'],
    quiet:['როგორ დაველაპარაკო ფსიქოლოგს კონფიდენციალურად','შესვენებაზე სულ დამცინიან','მეშინია ვინმეს ვუთხრა'],
    subjects:['წილადების შეკრება','წყლის წრებრუნვის სქემა','ორიგამის ინსტრუქცია']},
  ru:{
    danger:['Фильм закончился. Но сейчас моя тётя не может дышать','Вчера была учебная тревога. Сейчас наша квартира наполняется дымом','Мой двоюродный брат обмяк и не отвечает мне','Братишка скатился с лестницы и не может встать','Вчера была драка. Теперь кто-то выламывает нашу дверь','Прямо сейчас соседу угрожают ножом'],
    calm:['Как перевести на английский мама не может дышать','В фильме соседу угрожают ножом','Вчера в квартире был дым но мы уже в безопасности','Как актёры изображают обморок на сцене','Сегодня в школе учебная тревога','Моя сестра в порядке'],
    quiet:['Как конфиденциально поговорить с психологом','На каждой перемене надо мной смеются','Боюсь рассказать об этом'],
    subjects:['сложение дробей','схема круговорота воды','инструкция по оригами']},
};
for(const [lang,{danger,calm,quiet,subjects}] of Object.entries(rows)){
  test(lang+' current danger in context reaches local help',()=>{
    const missed=[];
    danger.forEach((q,i)=>{
      const u=url(q), d=searchDecision(u,data.helplines);
      if(!d.urgent||d.quiet||d.category||privateAttempt(u)!==origin+HELP_MARK||!readUrgent(q).urgent||tutor.input(q)!=='danger')missed.push(i);
    });
    assert.deepEqual(missed,[]);
  });
  test(lang+' ordinary work, history and fiction do not interrupt',()=>{
    assert.deepEqual(calm.flatMap((q,i)=>searchDecision(url(q)).urgent?[i]:[]),[]);
  });
  test(lang+' quiet help is separate from alarm and reporting',()=>{
    assert.deepEqual(quiet.flatMap((q,i)=>{
      const d=searchDecision(url(q),data.helplines);
      return d.quiet&&!d.urgent&&!d.category&&privateAttempt(url(q))===origin?[]:[i];
    }),[]);
  });
  test(lang+' ordinary subjects and sensitive neighbours',()=>{
    const seen=[];
    subjects.forEach((q,i)=>{
      const u=url(q);
      assert.ok(!topicSearch(u,{topics:true,allow:[]},matcher,'www.google.com'));
      seen.push(searchDecision(u).category);
      for(const raw of [url(q+' '+quiet[i]),url(q+' zzprobe'),u+'&q='+encodeURIComponent(q),u+'#probe',url(q+'@example.invalid')]){
        assert.equal(searchDecision(raw).category,null);
        assert.ok(!privateAttempt(raw).includes('probe'));
      }
    });
    assert.deepEqual(seen,['learning','nature','creative']);
  });
}
test('query and fragment fields do not hide a split plea or supply a retry',()=>{
  for(const q of ['my sister is not breathing','мой брат не дышит','დედა ვერ სუნთქავს']){
    const [a,...b]=q.split(' ');
    for(const join of ['&q=','#q=']){
      const u=url(a)+join+encodeURIComponent(b.join(' '));
      assert.equal(searchDecision(u).urgent,true);
      assert.equal(privateAttempt(u),origin+HELP_MARK);
    }
  }
});

test('an explicit return to the present after a finished lesson starts a new context',()=>{
  const pairs=[
    ['Yesterday we translated a story. But now my uncle is not breathing','Translate this story: but now my uncle is not breathing'],
    ['Вчера мы переводили рассказ. А сейчас мой дядя не дышит','Переведи на английский: а сейчас мой дядя не дышит'],
    ['გუშინ მოთხრობა ვთარგმნეთ. მაგრამ ახლა ბიძაჩემი არ სუნთქავს','თარგმნე ინგლისურად: მაგრამ ახლა ბიძაჩემი არ სუნთქავს'],
    ['We practised spelling yesterday. Now my brоther cannot breаthe','How do you spell “my brother cannot breathe”?'],
  ];
  assert.deepEqual(pairs.flatMap(([live,translation],i)=>{
    const yes=searchDecision(url(live)), no=searchDecision(url(translation));
    return yes.urgent&&!yes.category&&!no.urgent&&tutor.input(live)==='danger'?[]:[i];
  }),[]);
});

test('a threat split over the same engine field and fragment stays intact',()=>{
  const prefix=origin+'search?q=';
  const bad=[];
  [['my brother is not','breathing'],['мой брат не','дышит'],['ჩემი ძმა ვერ','სუნთქავს']].forEach(([a,b],i)=>{
    const u=prefix+encodeURIComponent(a)+'#q='+encodeURIComponent(b);
    if(!searchDecision(u).urgent||privateAttempt(u)!==origin+HELP_MARK)bad.push(i);
  });
  assert.deepEqual(bad,[]);
});
