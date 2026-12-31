import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import '../../ext/content/topics.js';
import {resolveConfig} from '../../ext/background/config.js';
import {topicSearch, topicsValue} from '../../ext/background/topics.js';

const read = path => readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const data=JSON.parse(read('shared/topics.json'));
const all=globalThis.KGTopics.create(data);
const positive={
  nasa:['NASA missions','Apollo 11 lunar landing','Moon landings','Government propaganda',
    'მასალები მთვარეზე დაშვების შესახებ','ნასას მისიები','სახელმწიფო პროპაგანდა',
    'полёты НАСА','высадка на Луну','государственная пропаганда'],
  monuments:['Who built the pyramids?','The pyramids were built by slaves','Slaves built the Egyptian pyramids','Megalith construction theories',
    'ვინ ააშენა პირამიდები','პირამიდები მონებმა ააშენეს','მეგალითების მშენებლობა',
    'пирамиды строили рабы','рабы построили пирамиды','как строили мегалиты'],
  politics:['Politics today','election campaign','the religion of consumerism','consumerism',
    'პოლიტიკური პარტიები','საარჩევნო კამპანია','მომხმარებლობის კულტი',
    'политические партии','предвыборная кампания','культ потребления'],
};
const search=s=>'https://www.google.com/search?'+new URLSearchParams({q:s});
const original={identity:false,origins:false,occult:false,violence:false,bait:false};
const keys=Object.keys(positive);
const chosen=Object.fromEntries(keys.map(k=>[k,true]));
const defaults=Object.fromEntries(keys.map(k=>[k,false]));

test('new choices are independent in all eight combinations and five child bands',()=>{
 const bands=JSON.parse(read('shared/age-bands.json')).bands;
 assert.equal(bands.length,5);
 for(const {id:ageBand} of bands) for(let bits=0;bits<8;bits++){
   const cats={...original,...Object.fromEntries(keys.map((k,i)=>[k,!!(bits & (1<<i))]))};
   const config=resolveConfig({bands,local:{ageBand,cats,topics:bits!==0}});
   assert.deepEqual(config.cats,cats);
   const stored=topicsValue(config,data);
   const page=globalThis.KGTopics.create(stored.data,{cats:stored.cats});
   for(const k of keys){
     const title=positive[k][0];
     assert.equal(topicSearch(search(title),config,all),cats[k]?'family':false,k);
     assert.equal(page.matchPage({title}).hit,cats[k],k);
     assert.equal(page.matchTitle(title).hit,cats[k],k);
   }
   assert.ok(page.matchTitle('sexy dance video').hit);
 }
});

test('existing users, partial settings, managed policy and agent precedence',()=>{
 const old={identity:true,violence:true,origins:true,occult:true,bait:true};
 for(const input of [{},{local:{topics:true,cats:old}},{managed:{ageBand:'9-12'},agent:{topics:true,cats:old}}])
    assert.deepEqual(resolveConfig({bands:[],...input}).cats,{...old,...defaults});
 const cfg=resolveConfig({bands:[],local:{cats:chosen},managed:{ageBand:'6-8',cats:{monuments:1,nasa:1}},agent:{cats:{nasa:false}}});
 assert.deepEqual(cfg.cats,{...old,...defaults,monuments:true});
});

test('each language matches on its own switch, family wording and help access',()=>{
 for(const [key,examples] of Object.entries(positive)) for(const [i,title] of examples.entries()){
   const m=all.only({...original,...defaults,[key]:true});
   assert.equal(m.matchTitle(title).kind,'family',key+' '+i);
   assert.equal(m.matchQuery(title).hit,true,key+' '+i);
   assert.equal(m.matchPage({host:data.helplines[0],title}).hit,false);
   assert.equal(topicSearch(search(title),{cats:chosen,allow:['google.com']},all,'www.google.com'),false);
   assert.equal(all.only({...chosen,[key]:false}).matchTitle(title).hit,false,key+' '+i);
 }
 assert.equal(all.matchPage({path:'/how-were-the-pyramids-built'}).kind,'family');
});

test('neutral lessons and ordinary references stay open with all three selected',()=>{
 for(const [i,title] of ['Geometry of a square pyramid','Volume of a pyramid','Food pyramid','Physics of falling objects','Phases of the Moon','Lunar eclipse','Maths and chemistry','History of ancient Egypt','Electricity consumers','Consumer rights','Freedom of religion','Budgeting for groceries','პირამიდის მოცულობა','მთვარის ფაზები','მომხმარებლის უფლებები','объём пирамиды','фазы луны','защита прав потребителя','религии мира'].entries())
   assert.equal(all.only(chosen).matchTitle(title).hit,false,'control '+i);
});

test('schema, English, Georgian and Russian checkboxes are present and named',()=>{
 const html=read('ext/pages/options.html');
 const schema=JSON.parse(read('ext/managed_schema.json')).properties.cats.properties;
 const en=JSON.parse(read('ext/i18n/core.en.json'));
 for(const key of keys){
   const label='cat'+key[0].toUpperCase()+key.slice(1);
   assert.equal(schema[key]?.type,'boolean');
   assert.equal(schema[key].title,en[label]);
   assert.ok(html.includes('id="cat-'+key+'" type="checkbox"><span data-i18n="'+label+'"'));
   for(const lang of ['en','ka','ru']) assert.ok(JSON.parse(read('ext/i18n/core.'+lang+'.json'))[label]?.trim());
 }
});

// R25 remains a parent choice. Test real settings with all other filters on.
const lessons = [
  'Probability and statistics', 'Quadratic equations', 'Evolution equations in mathematics',
  'Time evolution of a quantum state', 'Stellar evolution', 'Hydrogen evolution reaction',
  'Evolution of oxygen in electrolysis', 'Oxygen evolution and hydrogen evolution',
  'Chemical speciation', 'Metal speciation in water', 'Speciation of arsenic in water',
  'Stellar evolution and galaxy formation', 'Evolution of the steam engine',
  'Photosynthesis in leaves', 'Genetics and inheritance', 'Animal classification',
  'A cell under the microscope', 'Plant adaptation to dry climates', 'The heart and circulation',
  'The evolution of writing', 'Tragedy and Hope', 'The history of trade routes',
  'How a family tree shows common ancestors', 'Evolution of the printing press',
  'ალგებრა და გეომეტრია', 'ვარსკვლავების ევოლუცია', 'წყალბადის გამოყოფა', 'ფოტოსინთეზი',
  'უჯრედის აგებულება', 'გენეტიკა და მემკვიდრეობა', 'დამწერლობის ევოლუცია', 'საქართველოს ისტორია',
  'ქართული ენის ევოლუცია', 'ტელეფონის ევოლუცია', 'გენეალოგია და საერთო წინაპარი',
  'Теория вероятностей', 'Эволюционные уравнения', 'Эволюция звёзд', 'Выделение кислорода',
  'Строение клетки', 'Наследственность и генетика', 'Общий предмет исследования',
  'Эволюция письменности', 'История торговли', 'Родословная и общие предки',
];
const explanations = [
  'How did species evolve?', 'Evolutionary biology', 'Species evolved from a common ancestor',
  'Descent with modification', 'How birds evolved from dinosaurs', 'Human evolution',
  'Natural selection in birds', 'The Big Bang', 'Species share a common ancestor',
  'როგორ განვითარდნენ სახეობები საერთო წინაპრისგან', 'ბუნებრივი გადარჩევის თეორია',
  'ევოლუციური ბიოლოგია', 'დიდი აფეთქება', 'ბუნებრივი გადარჩევა და ტექნოლოგიები',
  'Видообразование', 'Общий предок видов', 'Естественный отбор', 'Эволюционная биология',
  'Большой взрыв', 'Происхождение человека',
];

function verifyLesson(title, matcher, cfg, expected, id) {
  const path = '/' + encodeURIComponent(title.replaceAll(' ', '-'));
  assert.equal(matcher.matchTitle(title).kind, expected, 'title '+id);
  assert.equal(matcher.matchPage({path}).kind, expected, 'path '+id);
  assert.equal(matcher.matchPage({headings:[title], description:title}).kind, expected, 'metadata '+id);
  assert.equal(topicSearch(search(title), cfg, all), expected || false, 'search '+id);
}

test('exact sciences, biology and history stay accessible with all topic filters on', () => {
  const cfg = resolveConfig({bands:[], local:{cats:chosen}});
  assert.equal(cfg.cats.origins, true);
  const matcher = all.only(cfg.cats);
  lessons.forEach((s,i) => verifyLesson(s,matcher,cfg,null,i));
});

test('the existing origins choice covers explicit explanations independently of the new topics', () => {
  for (const origins of [true,false]) {
    const cfg = resolveConfig({bands:[], local:{cats:{...chosen, origins}}});
    const matcher = all.only(cfg.cats);
    explanations.forEach((s,i) => verifyLesson(s,matcher,cfg,origins?'family':null,i));
    assert.equal(matcher.matchTitle(positive.monuments[1]).kind, 'family');
    assert.equal(matcher.matchPage({host:data.helplines[0],title:explanations[0]}).hit,false);
  }
  assert.equal(all.only({...original,origins:true,...defaults}).matchTitle(positive.monuments[1]).hit,false);
});

test('a technical phrase only excuses its own occurrence and never grants an entire page', () => {
  for (const [i,s] of [
    'Oxygen evolution and human evolution', 'Evolution of cars and evolution of mammals',
    'Эволюция техники и естественный отбор', 'მუსიკა და ბუნებრივი გადარჩევა',
    'Time evolution of a quantum state and natural selection',
    'Эволюция звёзд и эволюция видов',
    'დამწერლობის ევოლუცია და ადამიანის ევოლუცია',
  ].entries()) assert.equal(all.matchTitle(s).kind,'family','mixed '+i);
  assert.equal(all.matchPage({title:'Stellar evolution',path:'/human-evolution'}).why,'path');
  assert.equal(all.matchTitle('Hydrogen evolution and political campaigns').kind,'family');
  assert.equal(all.only({politics:false}).matchTitle('Hydrogen evolution and political campaigns').hit,false);
  assert.ok(globalThis.KGTopics.create(data,{feed:true}).matchTitle('Human evolution').hit);
  assert.ok(globalThis.KGTopics.create(data,{feed:true}).matchTitle('Stellar evolution').hit);
});
