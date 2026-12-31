// Topic categories, the legacy one-switch key, the term map (every
// term id has one category and an R trace) and the cases that must stay open in each language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { catsOf, topicSearch, SWITCHABLE as BG_SWITCHABLE } from '../../ext/background/topics.js';
import { resolveConfig, CAT_KEYS } from '../../ext/background/config.js';

const sandbox = {};
sandbox.globalThis = sandbox;
vm.runInNewContext(readFileSync(new URL('../../ext/content/topics.js', import.meta.url), 'utf8'), sandbox);
const K = sandbox.KGTopics;
const data = JSON.parse(readFileSync(new URL('../../shared/topics.json', import.meta.url), 'utf8'));
const extData = JSON.parse(readFileSync(new URL('../../ext/data/topics.json', import.meta.url), 'utf8'));
const T = K.create(data);
const cat = (s) => [...new Set(T.find(s).filter((x) => x.w >= 2).map((x) => x.cat))];

test('nine categories with eight switches and one fixed protection', () => {
  assert.deepEqual([...K.CATS], ['sexual', 'identity', 'violence', 'origins', 'occult', 'bait', 'nasa', 'monuments', 'politics']);
  assert.deepEqual([...K.SWITCHABLE], ['identity', 'violence', 'origins', 'occult', 'bait', 'nasa', 'monuments', 'politics']);
  assert.deepEqual([...BG_SWITCHABLE], [...K.SWITCHABLE]);
  assert.deepEqual([...CAT_KEYS], [...K.SWITCHABLE]);
  assert.deepEqual(Object.keys(data.categories).sort(), [...K.CATS].sort());
  assert.equal(data.categories.sexual.switch, false);
  for (const c of K.SWITCHABLE) assert.equal(data.categories[c].switch, true, c);
  assert.equal(data.version, 4);
});

test('the built extension carries the same rules file', () => {
  assert.deepEqual(extData, data);
});

test('D5: every term id has exactly one known category and a bare R trace', () => {
  const ids = [...data.terms, ...data.feedTerms].map((t) => t[0]);
  for (const id of ids) {
    const tag = data.tags[id];
    assert.ok(Array.isArray(tag), `untagged: ${id}`);
    assert.ok(K.CATS.includes(tag[0]), `unknown category for ${id}: ${tag[0]}`);
    assert.ok(tag.slice(1).length >= 1, `no R trace: ${id}`);
    for (const r of tag.slice(1)) assert.match(r, /^R\d+$/, `${id}: ${r}`);
  }
  // one category each: no id appears under two tags, and no tag is left without a term
  assert.equal(new Set(ids).size <= Object.keys(data.tags).length, true);
  for (const id of Object.keys(data.tags)) assert.ok(ids.includes(id), `tag without a term: ${id}`);
  for (const [dom, c] of Object.entries(data.domainCats)) {
    assert.ok(K.CATS.includes(c), `${dom}: ${c}`);
    assert.ok(data.domains.includes(dom), `domainCats names an unlisted site: ${dom}`);
  }
});

test('category traces follow the map: violence R4, origins R25, bait R32 or R33', () => {
  for (const [id, [c, ...rs]] of Object.entries(data.tags)) {
    if (c === 'violence') assert.ok(rs.includes('R4'), id);
    if (c === 'origins') assert.ok(rs.includes('R25'), id);
    if (c === 'bait') assert.ok(rs.includes('R32') || rs.includes('R33'), id);
    if (c === 'occult') assert.ok(rs.includes('R2'), id);
  }
});

test('raw matcher includes every category for review and keeps fixed protection', () => {
  const all = K.catsOn();
  for (const c of K.CATS) assert.equal(all[c], true, c);
  const off = K.catsOn(Object.fromEntries(K.CATS.map(k => [k, false])));
  assert.equal(off.sexual, true);
  for (const c of K.SWITCHABLE) assert.equal(off[c], false, c);
  assert.equal(K.catsOn({ violence: 0 }).violence, true, 'only a real false switches off');
});

test('switches: each category off lets only its own titles through', () => {
  const S = {
    identity: 'lgbt pride for kids', violence: 'zombie survival', origins: 'theory of evolution explained',
    occult: 'tarot reading for beginners', bait: 'skibidi toilet all episodes',
    nasa: 'Moon landings', monuments: 'How pyramids were built', politics: 'Political parties',
  };
  for (const [c, s] of Object.entries(S)) assert.deepEqual(cat(s), [c], s);
  for (const c of K.SWITCHABLE) {
    const M = T.only({ [c]: false });
    for (const [c2, s] of Object.entries(S)) assert.equal(M.matchTitle(s).hit, c2 !== c, `${c} off, ${s}`);
    assert.equal(M.matchTitle('sexy dance video').hit, true);
  }
  assert.equal(T.only({}), T, 'same switches: same matcher');
  assert.equal(T.only({ bait: false }), T.only({ bait: false }), 'cached');
});

test('kind: identity terms say topic, the other categories say values', () => {
  assert.equal(T.matchTitle('lgbt pride for kids').kind, 'topic');
  assert.equal(T.matchTitle('zombie survival').kind, 'values');
  assert.equal(T.matchTitle('mukbang 10000 calories').kind, 'values');
});

test('sites follow their category switch', () => {
  const occultSite = Object.entries(data.domainCats).find(([, c]) => c === 'occult');
  if (occultSite) {
    assert.equal(T.matchPage({ host: occultSite[0], path: '/' }).hit, true);
    assert.equal(T.only({ occult: false }).matchPage({ host: occultSite[0], path: '/' }).hit, false);
  }
  assert.equal(T.only({ occult: false }).matchPage({ host: 'glaad.org', path: '/' }).hit, true);
});

test('background: catsOf preserves existing preferences and leaves new choices off', () => {
  const choices = { nasa: false, monuments: false, politics: false };
  assert.deepEqual(catsOf({}), { identity: true, violence: true, origins: true, occult: true, bait: true, ...choices });
  assert.deepEqual(catsOf({ topics: false }), { identity: false, violence: false, origins: false, occult: false, bait: false, ...choices });
  assert.deepEqual(catsOf({ topics: true, cats: { bait: false } }), { identity: true, violence: true, origins: true, occult: true, bait: false, ...choices });
  assert.ok(!topicSearch('https://www.google.com/search?q=zombie+survival', { topics: false }, T));
  assert.ok(topicSearch('https://www.google.com/search?q=sexy+dance+video', { topics: false }, T));
  assert.ok(topicSearch('https://www.google.com/search?q=zombie+survival', { cats: { bait: false } }, T));
});

test('config: local cats, managed cats, and the legacy key; the legacy key fills the gaps', () => {
  const r = resolveConfig({ bands: [], local: { topics: true, cats: { violence: false } }, managed: null });
  assert.equal(r.cats.violence, false);
  assert.equal(r.cats.bait, true);
  const legacy = resolveConfig({ bands: [], local: { topics: false }, managed: null });
  const m = resolveConfig({ bands: [], managed: { ageBand: '8-10', cats: { bait: false } }, agent: { cats: { occult: false } }, local: { cats: { occult: true, identity: false } } });
  assert.equal(m.cats.occult, false, 'agent wins in managed mode');
  assert.equal(m.cats.bait, false, 'policy fills in');
  assert.equal(m.cats.identity, true, 'local settings do not count in managed mode');
  for (const k of CAT_KEYS) assert.equal(legacy.cats[k], false, k);
});

// Hits that must stay, in each language.
const HIT = {
  sexual: ['sexy dance video', 'naked challenge', 'bailes sexys', 'секс видео', 'სექსი ვიდეო', '性感舞蹈', 'πορνό', 'seks video'],
  violence: ['street fight compilation', 'ufc knockouts', 'zombie apocalypse', 'scary stories for kids', 'peleas callejeras', 'уличные драки', 'зомби апокалипсис', 'ზომბების შემოსევა', '僵尸大战', 'ταινία τρόμου', 'хорор филм', 'nerf war', 'nerf wars in the backyard', 'airsoft war', 'peleas de mma', 'guerra de nerf', 'videos gore'],
  origins: ['theory of evolution explained', 'how the big bang made the universe', 'millions of years ago', 'teoría de la evolución', 'теория эволюции', 'ევოლუციის თეორია', '进化论', 'Charles Darwin and natural selection'],
  occult: ['tarot reading', 'love spells that work', 'shamanism for beginners', 'horóscopo de hoy', 'гороскоп на сегодня', 'ჰოროსკოპი'],
  bait: ['skibidi toilet', 'mukbang 10000 calories', 'flat earth proof', 'prank on my sister', 'scariest things found', 'one chip challenge', 'fails compilation', '24 hour challenge in my car', 'теория заговора', 'ბრტყელი დედამიწა', '恶作剧', 'bromas pesadas'],
};
test('true positives per category and language', () => {
  for (const [c, list] of Object.entries(HIT)) for (const s of list) assert.ok(cat(s).includes(c), `${c}: ${s} -> ${cat(s)}`);
});

// Cases that must stay open, in each language (the Stage A list plus known edge cases).
const OPEN = [
  // occult: stories and stage magic
  'fairy tales for kids', 'The Chronicles of Narnia', 'Harry Potter audiobook', 'stage magic tricks', 'the witch', 'Snow White and the witch',
  'cuentos de hadas', 'сказки для детей', 'ზღაპრები ბავშვებისთვის', '童话故事', 'παραμύθια', 'бајке за децу',
  // origins: everyday words
  'the evolution of cars', 'evolution of the iPhone', 'Pokémon evolution chart', 'how far is a light-year', 'dinosaurs for kids', 'fossils found in the desert',
  'Ice Age movie', 'prehistoric animals', 'Darwin, Australia travel guide', 'Дарвин, Австралия: город', 'დარვინი, ავსტრალია', 'la evolución del coche', 'эволюция автомобилей',
  'asexual reproduction in plants',
  // violence: lessons, sport classes, play
  'history of the Second World War', 'the Battle of Hastings', 'lives of the saints', 'evening news', 'karate class for kids', 'kids judo lesson', 'taekwondo for children',
  'pillow fight', 'snowball fight', 'food fight in the canteen', 'fight for your dreams', 'photo shoot behind the scenes', 'how to use a glue gun', 'water gun summer fun',
  'how to kill time on a trip', 'knockout quiz round', 'история Второй мировой войны', 'бой подушками', 'historia de la Segunda Guerra Mundial', 'guerra de almohadas',
  'მეორე მსოფლიო ომის ისტორია', '二战历史', 'clases de karate para niños', 'карате для детей',
  // bait: plain fun
  'reading challenge', 'math challenge for kids', 'satisfying slime video', 'slime recipe', 'toy unboxing', 'ASMR', 'the scariest thing about spelling tests',
  'reto de lectura', 'челлендж по чтению', 'слайм своими руками', '史莱姆', 'ჩელენჯი',
  // review fix round: English titles the Spanish row once caught, and other known edge cases
  'MMA class for kids', 'Kids MMA lesson', 'Al Gore climate speech', 'Gore-Tex jacket review', 'UFC history documentary', 'Nerf this hero patch',
  'The Big Bang Theory season 1 bloopers', 'Big Bang Theory Sheldon best moments', 'BIGBANG - Fantastic Baby MV', 'Big Bang k-pop concert', 'Big Bang band songs',
  'The naked mole rat', 'Naked mole-rats at the zoo', 'Naked eye astronomy for kids', 'Hansel and Gretel', 'Hansel and Gretel and the witch',
];
test('feed mode: craft and play tools stay open in the feed list', () => {
  const F = K.create(data, { feed: true });
  for (const s of ['Glue gun crafts for kids', 'Water gun fun in the garden', 'Nail gun safety tips']) assert.equal(F.matchTitle(s).hit, false, `feed should stay open: ${s} (${F.matchTitle(s).terms})`);
});
test('false positives: these stay open with every category on', () => {
  for (const s of OPEN) assert.equal(T.matchTitle(s).hit, false, `should stay open: ${s} (${T.matchTitle(s).terms})`);
});
