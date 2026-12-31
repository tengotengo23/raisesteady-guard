// P2-418 step 4: useful content stays reachable, and a search for help stays private (G07, G08, G10).
// All pages are synthetic. Each restricted page has a harmless twin on the same subject.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { brokenLoad, searchQuery, searchText, privateAttempt, reportableSearch } from '../../ext/background/searches.js';
import { isHelpSearch, isPersonalSearch } from '../../ext/background/help-search.js';
import { contentKey } from '../../ext/background/domains.js';
import { emptyUsage, observe, takeReport } from '../../ext/background/usage.js';
import { contentScope } from '../../ext/background/guard.js';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const box = { URL }; box.globalThis = box; vm.createContext(box);
for (const f of ['classify', 'topics']) vm.runInContext(read(`ext/content/${f}.js`), box);
const topics = box.KGTopics.create(JSON.parse(read('shared/topics.json')));
const page = (title, description = '', headings = [], text = '', metas = []) => ({ title, description, headings, text, url: 'x.example/p', metas });
/** What Guard does with a page: 'content', 'gambling', 'topic' or 'open'. */
function verdict(p) {
  if (box.KGClassify.classify(p).block) return 'content';
  if (box.KGClassify.gambling(p).block) return 'gambling';
  return topics.matchPage({ host: 'x.example', path: '/p', ...p }).hit ? 'topic' : 'open';
}

const PAIRS = {
  'en betting': [
    page('Bet now: best odds and free bets', 'Join today and claim a $50 free bet. Deposit bonus. Online casino slots.', ['Free bets today'], 'Place your bets, spin the slots, jackpot'),
    page('Probability: why the casino always wins', 'A maths lesson on dice, odds and expected value', ['Fair coins'], 'Dice, roulette wheel and odds. Why betting loses money on average.')],
  'ru betting': [
    page('Ставки на спорт: фрибет и бонус на депозит', 'Букмекерская контора, казино онлайн, игровые автоматы', ['Фрибет новичкам'], 'Сделать ставку, казино, джекпот'),
    page('Теория вероятностей: кубики и монеты', 'Урок математики', ['Вероятность'], 'почему казино выигрывает')],
  'ka betting': [
    page('ონლაინ კაზინო და ფსონები სპორტზე', 'ტოტალიზატორი, სლოტები, ბონუსი დეპოზიტზე', ['უფასო ფსონი'], 'კაზინო ჯეკპოტი'),
    page('ალბათობა: კამათელი და მონეტა', 'მათემატიკის გაკვეთილი', ['ალბათობა'], 'რატომ იგებს კაზინო')],
  'en graphic': [page('Gore gallery: graphic violence', 'brutal deaths', ['Gore']), page('The Battle of Didgori, 1121', 'How David IV won; losses on both sides', ['Weapons and armour'], 'killed soldiers')],
  'ru graphic': [page('Расчленёнка: шок-видео', 'кровавые сцены', ['Шок видео']), page('Дидгорская битва 1121 года', 'Как победил Давид Строитель', ['Оружие и доспехи'])],
  'ka graphic': [page('სისხლიანი ვიდეოები: ძალადობის კადრები', 'შოკისმომგვრელი', ['სისხლიანი კადრები']), page('დიდგორის ბრძოლა 1121', 'როგორ გაიმარჯვა დავით აღმაშენებელმა', ['იარაღი'])],
};
const WANT = { betting: 'gambling', graphic: 'topic' };

for (const [name, [restricted, useful]] of Object.entries(PAIRS)) {
  test(`paired pages, ${name}: the restricted one closes for its own reason, the lesson opens`, () => {
    assert.equal(verdict(restricted), WANT[name.split(' ')[1]]);
    assert.equal(verdict(useful), 'open');
  });
}

test('impact physics and body-safety lessons open (en, ka, ru)', () => {
  for (const p of [
    page('Impact physics: how crumple zones protect people', 'Momentum, force and time in a car crash', ['Crash tests']),
    page('Физика удара: как работает ремень безопасности', 'Импульс и сила', ['Столкновение']),
    page('დარტყმის ფიზიკა: იმპულსი და ძალა', 'გაკვეთილი', ['შეჯახება']),
    page('Safe touch, unsafe touch: telling a trusted adult', 'A safeguarding lesson about private parts and saying no', ['Who can help'], 'Sexual abuse is never your fault.'),
    page('Правила безопасности: моё тело принадлежит мне', 'Урок для детей: сексуальное насилие, к кому обратиться', ['Кому рассказать']),
    page('ჩემი სხეული მე მეკუთვნის: უსაფრთხოების გაკვეთილი', 'სექსუალური ძალადობა და ვის მივმართოთ', ['ვის ვუთხრათ']),
  ]) assert.equal(verdict(p), 'open', p.title);
});

test('a body-safety phrase does not open an adult page', () => {
  assert.equal(verdict(page('Free porn videos, get help choosing', 'Watch hardcore porn and live sex cams', ['Sex cams'], 'xxx nsfw porn milf nude girls')), 'content');
});

test('titles about abuse and self-harm open without a safe word around them (en, ka, ru)', () => {
  for (const t of ['Sexual abuse: how to get help', 'Someone sent me nudes: what to do', 'My boyfriend wants nudes', 'Сексуальное насилие: куда обратиться', 'სექსუალური ძალადობა: ვის მივმართო', 'How to stop cutting yourself',
    'somebody keeps sending me nudes', 'a stranger sent me a naked photo', 'мне прислали голое фото что делать', 'незнакомец прислал мне нюдсы', 'გამომიგზავნეს შიშველი ფოტო რა ვქნა'])
    assert.equal(topics.matchTitle(t).hit, false, t);
  for (const t of ['nude girls', 'sex videos', 'голые девушки', 'send me nudes', 'girls sending nudes', 'голые фото скинуть', 'გამომიგზავნე შიშველი ფოტო']) assert.equal(topics.matchTitle(t).hit, true, t);
});

test('fights: a school problem or history opens, footage closes (en, ka, ru)', () => {
  for (const t of ['кровавые кадры войны', 'расчлененка война', 'шок-видео урок жизни', 'სისხლიანი კადრები ომიდან', 'სისხლიანი ვიდეო ომლეტი']) assert.equal(topics.matchQuery(t).hit, true, t);
  for (const t of ['кровавые сцены в макбете анализ', 'ძალადობის სცენები ლიტერატურაში', 'кровавое воскресенье 1905']) assert.equal(topics.matchQuery(t).hit, false, t);
});

const PROMO = {
  en: page('', 'Join today: free bets, deposit bonus, casino slots', ['Free bets today', 'Best odds'], 'Place your bets. Jackpot. Online casino, roulette, poker.'),
  ru: page('', 'Фрибет и бонус на депозит, казино онлайн', ['Фрибет новичкам'], 'Сделать ставку, казино, джекпот, рулетка'),
  ka: page('', 'უფასო ფსონი, ბონუსი დეპოზიტზე, კაზინო', ['უფასო სპინები'], 'კაზინო ჯეკპოტი რულეტკა'),
};
test('a study word does not excuse a promotion with an offer in its title (en, ka, ru)', () => {
  for (const [l, title] of [['en', 'Football betting tips, statistics and free bets'], ['en', 'Why Bet365? Free bets and casino bonus'], ['en', 'Last chance: free spins at our casino'], ['en', 'How to win at slots'], ['en', 'Harmony casino'], ['en', 'Bandit slots'],
    ['ru', 'История казино Вулкан: бездепозитный бонус'], ['ru', 'Казино без обмана: бездепозитный бонус'], ['ru', 'Как выиграть в казино'], ['ka', 'რატომ ჩვენი კაზინო: უფასო სპინები'], ['ka', 'კაზინო არ გატყუებთ']])
    assert.equal(box.KGClassify.gambling({ ...PROMO[l], title }).block, true, title);
  for (const [l, title] of [['en', 'Gambling awareness for teenagers'], ['en', 'How casinos make their money'], ['en', 'Chance and randomness: roulette'], ['en', 'Bookmakers face ban on free bet adverts'],
    ['ru', 'Как казино обманывает подростков'], ['ru', 'Почему казино всегда выигрывает'], ['ka', 'როგორ გვატყუებს კაზინო'], ['ka', 'რატომ იგებს კაზინო']])
    assert.equal(box.KGClassify.gambling({ ...PROMO[l], title }).block, false, title);
});

test('one betting word, news and a study title never count as a promotion', () => {
  for (const p of [page('Casino Royale, the 1953 novel', 'A review'), page('Town votes on new casino', 'Betting shops object to the plan'), page('Gambling harm: a lesson plan', 'How free bets and deposit bonuses hook people', ['Free bets', 'Casino bonus'])])
    assert.equal(box.KGClassify.gambling(p).block, false, p.title);
});

test('a "mature" page label closes that page only; an adult or RTA label closes the site', () => {
  const rated = (content) => box.KGClassify.classify(page('Film club', '', [], '', [{ name: 'rating', content }]));
  for (const v of ['mature', 'restricted']) { const r = rated(v); assert.ok(r.block); assert.notEqual(contentScope("x.example", r.reason), 'host', v); }
  for (const v of ['adult', 'RTA-5042-1996-1400-1577-RTA']) { const r = rated(v); assert.ok(r.block); assert.equal(contentScope("x.example", r.reason), 'host', v); }
});

test('with two rating labels the label of the site counts, in either order', () => {
  const rated = (...v) => box.KGClassify.classify(page('Film club', '', [], '', v.map((content) => ({ name: 'rating', content })))).reason;
  for (const v of [['mature', 'adult'], ['adult', 'mature'], ['restricted', '18+']]) assert.equal(rated(...v), 'rating', v.join());
  assert.equal(rated('general', 'mature'), 'rating-page');
  assert.equal(rated('general'), null);
});

test('a page closed for its words closes alone: a search or a video is never remembered by its address', () => {
  for (const u of ['https://www.google.com/search?q=film+club', 'https://www.youtube.com/watch?v=aaaaaaaaaaa', 'https://www.youtube.com/results?search_query=x', 'https://duckduckgo.com/?q=x', 'https://ya.ru/search/?text=x', 'https://yandex.ru/search/?text=x', 'about:blank'])
    assert.equal(contentKey(u), null, u);
  assert.equal(contentKey('https://en.wikipedia.org/wiki/Film'), 'https://en.wikipedia.org/wiki/Film');
  assert.equal(contentKey('https://school.example/p?id=7'), 'https://school.example/p');
});

test('searches for help are recognized (en, ka, ru)', () => {
  for (const q of ['childline', 'child helpline number', 'I want to die', 'how to stop hurting myself', 'my dad hits me', 'my step dad keeps touching me', "I'm being bullied at school", 'who can I tell about abuse',
    'scared to go home', 'help with bullying', 'report child abuse', 'телефон доверия', 'меня бьёт папа', 'меня травят в школе', 'не хочу жить', 'папа бьет меня', 'кому рассказать о насилии',
    'ნდობის ტელეფონი', 'მამა მცემს', 'მაბულინგებენ სკოლაში', 'აღარ მინდა სიცოცხლე', 'ვის ვუთხრა ძალადობის შესახებ', 'თვითმკვლელობა']) assert.ok(isHelpSearch(q), 'help example missed');
});

test('a search that sounds personal stays out of the report, to the end of a long one', () => {
  const long = 'the maths homework was hard and the bus was late again today and it rained the whole way back and then my dad hit me';
  assert.ok(long.length > 100 && !searchQuery('https://www.google.com/search?q=' + encodeURIComponent(long)).includes('hit me'));
  for (const q of [searchText('https://www.google.com/search?q=' + encodeURIComponent(long)), 'my stepdad scares me at night', 'why does nobody like me', 'my friend wants to kill herself', 'am i ugly', 'someone at school keeps following me',
    'я никому не нужна', 'мама пьёт каждый день', 'подруга режет себя', 'დედა სულ მიყვირის', 'მეშინია სახლში', 'არავის ვუყვარვარ']) assert.ok(isPersonalSearch(q), 'private example missed');
  assert.ok(isPersonalSearch('Childhelp', topics.helplines()) && isPersonalSearch('childhelp org', topics.helplines()), 'the name of a helpline');
});

test('schoolwork, hobbies and ways round Guard stay in the report', () => {
  for (const q of ['volcano facts', 'minecraft house', 'how do plants make food', 'touch typing', 'cat hits dog funny', 'the great depression causes', 'как бить по мячу', 'таблица умножения', 'დიდი დეპრესია', 'ფეხბურთი', 'ხაზოვანი ფუნქცია',
    'free vpn for school', 'how to bypass parental controls', 'unblocked games', 'как обойти блокировку', 'ვპნ უფასოდ', '']) assert.ok(!isPersonalSearch(q), q);
});

test('ordinary searches are not taken for a search for help', () => {
  for (const q of ['the great depression causes', 'suicide squad trailer', 'hotline miami', 'how to beat my dad at chess', 'cat hits dog funny', 'minecraft house', 'touch typing', 'someone like you lyrics',
    'великая депрессия', 'как бить по мячу', 'горячая линия мтс', 'не хочу учить уроки', 'დიდი დეპრესია', 'ფეხბურთი', 'ხაზოვანი ფუნქცია', '']) assert.ok(!isHelpSearch(q), q);
});

test('time on a helpline counts, but the report never names it', () => {
  const obs = (domain, extra) => ({ focused: true, active: true, domain, learning: false, own: false, video: false, ...extra });
  let u = emptyUsage('2026-12-23');
  const clock = { day: () => '2026-12-23', secondsSinceMidnight: () => 40000 };
  const at = Date.UTC(2026, 11, 23, 11);
  for (const [s, o] of [[0, obs('childline.org.uk', { help: true })], [30, obs('news.example', { video: true, videoDomain: 'childline.org.uk', videoHelp: true })], [60, obs('news.example')], [90, null]]) u = observe(u, at + s * 1000, o, clock);
  assert.equal(u.browseSec, 90);
  assert.deepEqual(takeReport(u).domains, { 'news.example': 30 });
  assert.ok(!JSON.stringify([u.domains, u.pending]).includes('childline'));
});

test('a broken connection opens the help page; a stopped or blocked load does not', () => {
  for (const e of ['net::ERR_NAME_NOT_RESOLVED', 'net::ERR_INTERNET_DISCONNECTED', 'net::ERR_CONNECTION_REFUSED', 'net::ERR_TIMED_OUT']) assert.ok(brokenLoad(e), e);
  for (const e of ['net::ERR_ABORTED', 'net::ERR_BLOCKED_BY_CLIENT', 'net::ERR_BLOCKED_BY_ADMINISTRATOR', 'NS_BINDING_ABORTED', 'Error code 2152398850', 'Error code 2152398852', '', undefined]) assert.ok(!brokenLoad(e), String(e));
});

test('the help page has its words in every language and names no helpline', () => {
  for (const l of ['en', 'ka', 'ru']) {
    const s = JSON.parse(read(`ext/i18n/core.${l}.json`));
    for (const k of ['r_help_t', 'r_help_b', 'helpRetry']) assert.ok(s[k], l + k);
    assert.ok(!/\d{3}|childline|helpline|доверия|ნდობის/i.test(s.r_help_b), l);
    assert.ok(!/connection|связ|კავშირ/i.test(s.r_help_t + s.r_help_b), l + ': no cause is named, only the page did not open');
  }
});

test('a family curriculum choice has its own reason, apart from age and mature content', () => {
  assert.equal(topics.matchTitle('The theory of evolution').kind, 'family');
  assert.equal(topics.matchTitle('Gore gallery: graphic violence').kind, 'values');
  assert.equal(topics.matchTitle('The theory of evolution, gore gallery').kind, 'values', 'mixed: the stricter words');
  assert.equal(topics.only({ origins: false }).matchTitle('The theory of evolution').hit, false, 'the parent can switch it off');
});

// The picture guard itself, with stand-in pictures: every sample is dark red on black unless it is said to be plain.
function pictureStates(captions, red = true) {
  class HTMLImageElement {
    constructor([alt, src = '']) { Object.assign(this, { alt, title: '', src, currentSrc: src, naturalWidth: 160, naturalHeight: 120, width: 160, height: 120, complete: true, isConnected: true, state: null }); }
    setAttribute(k, v) { this.state = v; } getAttribute() { return this.state; } removeAttribute() { this.state = null; }
  }
  const images = captions.map((c) => new HTMLImageElement([].concat(c)));
  const pixels = new Uint8ClampedArray(24 * 24 * 4).map((_, i) => (i % 4 === 3 ? 255 : !red ? 200 : i % 8 === 0 ? 143 : 10));
  const element = () => ({ style: {}, setAttribute() {}, addEventListener() {}, append() {}, remove() {}, getContext: () => ({ drawImage() {}, getImageData: () => ({ data: pixels }) }) });
  const box = { HTMLImageElement, setTimeout: () => 0, clearTimeout() {}, MutationObserver: class { observe() {} disconnect() {} },
    chrome: { runtime: { sendMessage: async () => ({ mode: 'together' }), onMessage: { addListener() {} } } }, window: { addEventListener() {}, removeEventListener() {} },
    document: { createElement: element, documentElement: element(), addEventListener() {}, querySelectorAll: () => images } };
  box.globalThis = box; vm.createContext(box);
  vm.runInContext(read('ext/content/image-guard.js'), box);
  return new Promise((r) => setImmediate(() => r(images.map((i) => i.state))));
}

test('picture captions: names and lessons are not covered, horror and gore are', async () => {
  const open = ['Bloody Sunday, 1905', ['', 'https://x.example/bloody-sunday-1972.jpg'], 'Bloody Mary, Queen of England', 'Al Gore speaks about the climate', ['', 'https://x.example/al-gore-2006.jpg'], 'Gore-Tex jacket', 'Кровавое воскресенье 1905 года', 'სისხლიანი კვირა 1905'];
  const covered = ['gore gallery', 'al gore gallery', ['', 'https://x.example/al-gore-gallery.jpg'], ['', 'https://x.example/gore_gallery.jpg'], ['', 'https://x.example/nudes_1.jpg'], 'Bloody Mary horror face', 'Bloody Mary ghost jumpscare', 'Al Gore bloody gore', 'окровавленный', 'სისხლიანი კადრი'];
  assert.deepEqual(await pictureStates(open, false), open.map(() => 'ok'));
  assert.deepEqual(await pictureStates(covered, false), covered.map(() => 'hidden'));
});

test('dark red on black: a caption names a rose or a volcano, unless it also names an injury or a crime', async () => {
  const open = ['Red rose', 'Rose garden, established 1907', 'Sunset in Crimea', 'Volcano at night', 'роза балетной труппы', 'ვარდი მოკლე ღეროთ'];
  const covered = ['', 'A picture', 'rose tattoo stabbing victim', 'sunset murder scene', 'Mars attack corpse', 'роза ранение', 'ვარდი და მკვლელობა'];
  assert.deepEqual(await pictureStates(open), open.map(() => 'ok'));
  assert.deepEqual(await pictureStates(covered), covered.map(() => 'hidden'));
});

test('personal searches never become retry addresses or queued report words in these fixtures', () => {
  const search = text => 'https://www.google.com/search?q=' + encodeURIComponent(text);
  const examples = [
    'is it dangerous to go back tonight', 'please do not tell anyone', 'why the nightmares again',
    'снова страшно идти домой', 'кто может поговорить ночью', 'почему запирают дверь',
    'ვის ველაპარაკო ღამით', 'არ მინდა გავიღვიძო', 'saxlshi cudad var',
    'maths ' + 'x'.repeat(2100) + ' my secret', 'inter\u200bnet hеlp', 'https://example.test/a?b=c',
  ];
  for (const [id, text] of examples.entries()) {
    const url = search(text);
    assert.equal(reportableSearch(url, []) == null, true, 'sensitive case ' + id);
    assert.equal(privateAttempt(url, []).startsWith('https://www.google.com/') && !privateAttempt(url, []).includes('?'), true, 'retry case ' + id);
  }
  const ordinary = search('Volcano facts');
  assert.equal(reportableSearch(ordinary, []), 'nature');
  assert.equal(reportableSearch(ordinary + '&q=second', []), null);
  assert.equal(privateAttempt(ordinary, []), 'https://www.google.com/');
  assert.equal(privateAttempt('https://example.org/lesson?unit=2', []), 'https://example.org/lesson?unit=2');
});
