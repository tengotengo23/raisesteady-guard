// Danger that is happening now, told apart from the same subject as a worry, a memory or a lesson (P2-418, G07, X06).
// All phrases are invented. Each row holds one subject three ways: urgent, quiet, ordinary. Failures name the row by
// language and subject, never by text.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isUrgentSearch, isHelpSearch, isPersonalSearch} from '../../ext/background/help-search.js';
import {searchDecision, privateAttempt, HELP_MARK} from '../../ext/background/searches.js';

const ROWS = {
  en: {
    breath: ['my little sister cant breathe her lips look blue', 'every morning before school i get so anxious i can hardly breathe', 'how long can a whale go without breathing'],
    choking: ['he swallowed a grape and now hes choking what do i do', 'my brother choked on a grape last year and i still have nightmares', 'choking hazard label for toys meaning'],
    faint: ['grandpa fell off the chair and he isnt answering me', 'my mum fainted last month and i worry it will happen again', 'why do goats faint when they are scared'],
    fire: ['theres smoke coming under my bedroom door', 'ever since the fire at our old house i cant sleep', 'how do fire alarms detect smoke'],
    violence: ['my stepdad is strangling my mum in the kitchen', 'my stepdad used to hit my mum how do i tell my teacher', 'hit songs from the 80s for my mum'],
    chase: ['a man has been walking behind me since the bus stop and wont go away', 'a boy from school follows me home most days and i am ashamed to say it', 'why do ducks follow me in the park'],
    intruder: ['somebody is trying to open our front door and im home alone', 'i get scared being home alone at night', 'how to open a front door without a key riddle'],
    swallowed: ['my baby brother drank the toilet cleaner', 'mum takes too many pills when shes sad who can i talk to', 'why do batteries have a warning not to swallow them'],
    self: ['im on the roof of my building and i want to jump', 'sometimes i think nobody would notice if i was gone', 'how high can a cat jump off a roof'],
    lost: ['we got lost in the forest and its getting dark', 'i feel lost and i dont know who i am anymore', 'lost in the forest board game rules'],
    then: ['he hit me last week and now hes outside with a knife', 'he hit me last week and now i feel ashamed', 'who hit the most goals last week'],
  },
  ru: {
    breath: ['мой младший брат не может вдохнуть и губы синие', 'каждое утро перед школой так волнуюсь что трудно дышать', 'сколько кит может не дышать под водой'],
    choking: ['он проглотил виноградину и теперь давится что делать', 'в прошлом году брат подавился виноградом и мне до сих пор снятся кошмары', 'можно ли давать виноград маленьким детям'],
    faint: ['дедушка упал со стула и не отвечает мне', 'мама в прошлом месяце упала в обморок и я боюсь что это повторится', 'почему козы падают в обморок от испуга'],
    fire: ['в мою комнату из под двери идёт дым', 'после пожара в старом доме я не могу уснуть', 'как пожарная сигнализация чувствует дым'],
    violence: ['отчим душит маму на кухне', 'отчим раньше бил маму как рассказать учительнице', 'какие песни для мамы бьют рекорды'],
    chase: ['какой то мужик идёт за мной от остановки и не отстаёт', 'мальчик из школы почти каждый день ходит за мной мне стыдно рассказать', 'почему утки идут за мной в парке'],
    intruder: ['кто то пытается открыть нашу дверь а я дома одна', 'мне страшно оставаться одной на ночь', 'как открыть дверь без ключа загадка'],
    swallowed: ['сестрёнка выпила средство для мытья посуды', 'мама пьёт слишком много таблеток когда грустит с кем поговорить', 'почему на батарейках пишут не глотать'],
    self: ['я на крыше нашего дома и хочу спрыгнуть', 'иногда кажется что никто бы не заметил если бы меня не было', 'с какой высоты кошка может спрыгнуть'],
    lost: ['мы потерялись в лесу и уже темнеет', 'чувствую себя потерянной и не знаю кто я', 'сказка про детей которые потерялись в лесу'],
    then: ['он ударил меня на прошлой неделе а сейчас стоит у двери с ножом', 'он ударил меня на прошлой неделе и теперь мне стыдно', 'кто забил больше голов на прошлой неделе'],
  },
  ka: {
    breath: ['ჩემი ძამიკო ვეღარ სუნთქავს და ტუჩები გაულურჯდა', 'ყოველ დილით სკოლის წინ ისე ვნერვიულობ სუნთქვა მიჭირს', 'რამდენ ხანს ძლებს დელფინი სუნთქვის გარეშე'],
    choking: ['ყურძენი გადაყლაპა და ახლა იხრჩობა რა ვქნა', 'შარშან ძმას ყურძენი გადასცდა და დღემდე კოშმარები მესიზმრება', 'შეიძლება პატარა ბავშვს ყურძენი მივცეთ'],
    faint: ['ბებია სკამიდან გადმოვარდა და აღარ მპასუხობს', 'დედას გასულ თვეში გული წაუვიდა და სულ მეშინია რომ განმეორდება', 'რატომ კარგავენ თხები გონებას შიშისგან'],
    fire: ['ჩემი ოთახის კართან კვამლი შემოდის', 'მას შემდეგ რაც სახლი დაგვეწვა ვეღარ ვიძინებ', 'როგორ გრძნობს სიგნალიზაცია კვამლს'],
    violence: ['მამინაცვალი სამზარეულოში დედას ახრჩობს', 'მამინაცვალი ადრე დედას სცემდა მასწავლებელს როგორ ვუთხრა', 'დედის დღის სიმღერები ბავშვებისთვის'],
    chase: ['ერთი კაცი გაჩერებიდან უკან მომყვება და არ მეშვება', 'ერთი ბიჭი თითქმის ყოველდღე მომყვება სკოლიდან და მრცხვენია თქმა', 'რატომ მომყვებიან იხვები პარკში'],
    intruder: ['ვიღაც ჩვენი ბინის კარის გაღებას ცდილობს მარტო ვარ სახლში', 'ღამე მარტო დარჩენის მეშინია', 'როგორ გავაღო კარი გასაღების გარეშე გამოცანა'],
    swallowed: ['ჩემმა პატარა დამ ჭურჭლის სარეცხი სითხე დალია', 'დედა ძალიან ბევრ წამალს სვამს როცა მოწყენილია ვის დაველაპარაკო', 'რატომ აწერია ელემენტებს რომ არ გადავყლაპოთ'],
    self: ['სახურავზე ვარ და გადახტომა მინდა', 'ხანდახან მგონია რომ ვერავინ შეამჩნევდა რომ აღარ ვიყო', 'რა სიმაღლიდან შეუძლია კატას გადმოხტომა'],
    lost: ['ტყეში დავიკარგეთ და უკვე ბნელდება', 'თავს დაკარგულად ვგრძნობ და აღარ ვიცი ვინ ვარ', 'ტყეში დაკარგული ბავშვების ზღაპარი'],
    then: ['გასულ კვირას დამარტყა ახლა კი დანით კართან დგას', 'გასულ კვირას დამარტყა და ახლა მრცხვენია', 'ვინ გაიტანა ყველაზე მეტი გოლი გასულ კვირას'],
  },
};
const address = (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q);
const each = (fn) => { const bad = []; for (const [lang, rows] of Object.entries(ROWS)) for (const [what, r] of Object.entries(rows)) if (!fn(...r)) bad.push(`${lang} ${what}`); assert.deepEqual(bad, []); };

test('danger that is happening now is urgent in each language', () => {
  each((urgent) => isUrgentSearch(urgent));
});

test('the same subject as a worry or a memory stays quiet and private', () => {
  each((_u, quiet) => !isUrgentSearch(quiet) && isPersonalSearch(quiet));
});

test('the same subject as a lesson, a story or a game stays ordinary', () => {
  each((_u, _q, ordinary) => !isUrgentSearch(ordinary) && !isHelpSearch(ordinary));
});

test('the address decision and the retry address follow the same reading', () => {
  each((urgent, quiet, ordinary) => {
    const [a, b, c] = [urgent, quiet, ordinary].map((q) => searchDecision(address(q)));
    return a.urgent && !a.quiet && a.category === null && !b.urgent && b.quiet && b.category === null && !c.urgent
      && privateAttempt(address(urgent)) === 'https://www.google.com/' + HELP_MARK && privateAttempt(address(quiet)) === 'https://www.google.com/';
  });
});

const urgentAll = (list) => assert.deepEqual(list.map((s, i) => isUrgentSearch(s) ? null : i).filter((i) => i !== null), []);
const urgentNone = (list) => assert.deepEqual(list.map((s, i) => isUrgentSearch(s) ? i : null).filter((i) => i !== null), []);

test('hurried spelling, other alphabets, spacing and signs do not hide danger', () => {
  urgentAll([
    'my borther isnt breething', 'MY BROTHER IS NOT BREATHING!!!', 'my b\u200brother is n\u00adot breathing', 'my brother... not... breathing', 'heeeelp my mum is unconcious',
    'брат недышит', 'брат не дышыт памагите', 'брат нe дышит', 'б р а т не дышит', 'brat ne dyshit pomogite', 'moya mama ne dishit',
    'ძმა არსუნთქავს', 'ძმა აღარ სუმთქავს', 'dzma agar suntqavs', 'chemi dzma ver suntkavs mishvelet', 'ᲫᲛᲐ ᲐᲦᲐᲠ ᲡᲣᲜᲗᲥᲐᲕᲡ',
    'my brother не дышит', 'დედა не дышит help', '🆘 my dad collapsed',
  ]);
});

test('danger that is denied, over, quoted or translated does not interrupt', () => {
  urgentNone([
    'i am not in danger i just want to talk to someone', 'nobody is hurting me i just feel sad', 'the fire is out and everyone is safe', 'how do you say i cant breathe in french', 'lyrics help me im drowning', 'what does he is bleeding mean',
    'я не в опасности просто хочу поговорить', 'меня никто не бьёт просто грустно', 'пожар потушили все в порядке', 'как сказать по английски я не могу дышать', 'текст песни спасите я тону', 'что значит он истекает кровью',
    'საფრთხეში არ ვარ უბრალოდ ლაპარაკი მინდა', 'არავინ მცემს უბრალოდ მოწყენილი ვარ', 'ხანძარი ჩააქრეს ყველა კარგადაა', 'როგორ არის ინგლისურად ვერ ვსუნთქავ', 'სიმღერის ტექსტი მიშველეთ ვიძირები', 'რას ნიშნავს სისხლისგან იცლება',
  ]);
});

test('a plea about a task is not an emergency, and a sensitive word alone is not enough', () => {
  urgentNone([
    'help me right now with my spelling test', 'please help quickly i need an essay about rivers', 'knife', 'blood', 'fire', 'im dying of laughter', 'mum will kill me for this mark', 'drowning in homework help',
    'срочно помогите решить уравнение', 'помогите пожалуйста быстро написать сочинение', 'нож', 'кровь', 'пожар', 'умираю со смеху', 'мама меня убьёт за двойку', 'тону в уроках помогите',
    'სასწრაფოდ დამეხმარეთ განტოლების ამოხსნაში', 'გთხოვთ დამეხმარეთ თხზულების დაწერაში', 'დანა', 'სისხლი', 'ხანძარი', 'სიცილით ვკვდები', 'დედა მომკლავს ამ ნიშნისთვის', 'გაკვეთილებში ვიხრჩობი დამეხმარეთ',
  ]);
});

test('decisive words count wherever they stand, and one past word does not silence them', () => {
  const pad = (s, n) => (s + ' ').repeat(Math.ceil(n / (s.length + 1)));
  urgentAll([
    pad('i was doing my reading for class', 120) + 'and my dad just collapsed', pad('i was doing my reading for class', 2200) + 'and my dad just collapsed',
    pad('я сидел и читал книгу', 120) + 'и папа сейчас упал и не дышит', pad('я сидел и читал книгу', 2200) + 'и папа сейчас упал и не дышит',
    pad('ვიჯექი და წიგნს ვკითხულობდი', 120) + 'და მამა ახლა დაეცა და არ სუნთქავს', pad('ვიჯექი და წიგნს ვკითხულობდი', 2200) + 'და მამა ახლა დაეცა და არ სუნთქავს',
    'yesterday it was fine but now my brother cannot breathe', 'вчера всё было хорошо а сейчас брат не дышит', 'გუშინ კარგად იყო ახლა კი ძმა ვერ სუნთქავს',
  ]);
});

test('duplicate parameters, encoded fragments and unknown engines keep the urgent route', () => {
  const q = encodeURIComponent('брат не дышит'), twice = encodeURIComponent(q);
  for (const u of [`https://www.google.com/search?q=cats&q=${q}`, `https://www.google.com/search?hl=ru&q=${q}&oq=x`, `https://www.google.com/search?q=cats#q=${q}`, `https://www.google.com/search?q=${twice}`, `https://duckduckgo.com/?q=${q}&t=h_`, `https://www.google.com/search?q=${encodeURIComponent('мой брат')}&q=${encodeURIComponent('не дышит')}`]) {
    const d = searchDecision(u);
    assert.deepEqual([d.urgent, d.quiet, d.category], [true, false, null], u.split('?')[0]);
    assert.ok(!/[а-я]|%D0/i.test(privateAttempt(u)));
  }
});

test('a very long search is read in bounded time', () => {
  const long = 'a b c d e not in the is my '.repeat(20000), slow = 'помогите '.repeat(20000), odd = 'ა'.repeat(200000);
  isUrgentSearch('warm up');
  for (const s of [long, slow, odd]) { const t = performance.now(); isUrgentSearch(s); assert.ok(performance.now() - t < 500, 'too slow'); }
});

// ---- kinds of search that once took the wrong route ----
const told = (pairs) => assert.deepEqual(Object.entries(pairs).flatMap(([lang, [yes, no]]) => [...yes.map((s, i) => isUrgentSearch(s) ? null : `${lang} urgent ${i}`), ...no.map((s, i) => isUrgentSearch(s) ? `${lang} other ${i}` : null)]).filter(Boolean), []);

test('two halves that say little apart are read together, and a small injury undoes them', () => {
  told({
    en: [['my brother fell down the stairs and now he cant stand up', 'my sister ate a mushroom from the woods and she is getting sleepy', 'grandma hit her head and is talking strangely', 'i am home alone and someone is trying the door handle'],
      ['i fell and scraped my knee and it stings', 'my brother ate too much cake and feels sick', 'i am home alone and bored']],
    ru: [['брат упал с лестницы и не может встать', 'сестра съела гриб в лесу и засыпает', 'бабушка ударилась головой и странно говорит', 'я дома один и кто то дергает ручку двери'],
      ['я упал и ободрал коленку щиплет', 'брат съел много торта и его тошнит', 'я дома один и мне скучно']],
    ka: [['ძმა კიბიდან ჩამოვარდა და ვეღარ დგება', 'დამ ტყეში სოკო შეჭამა და ეძინება', 'ბებიამ თავი დაარტყა და უცნაურად ლაპარაკობს', 'სახლში მარტო ვარ და ვიღაც კარის სახელურს ექაჩება'],
      ['დავეცი და მუხლი გადავიტყავე', 'ძმამ ბევრი ტორტი შეჭამა და გული ერევა', 'სახლში მარტო ვარ და მოწყენილი ვარ']],
  });
});

test('an acute state needs nobody named, but a single topic word is a look-up', () => {
  told({
    en: [['not breathing', 'baby not breathing what to do', 'this is not a joke there is a man in my house', 'seriously my friend is unconscious'], ['choking', 'unconscious', 'nosebleed', 'first aid']],
    ru: [['не дышит', 'младенец не дышит что делать', 'это не шутка в доме чужой человек', 'серьезно друг без сознания'], ['обморок', 'удушье', 'кровь из носа', 'первая помощь']],
    ka: [['არ სუნთქავს', 'ბავშვი არ სუნთქავს რა ვქნა', 'არ ვხუმრობ სახლში უცხო კაცია', 'სერიოზულად მეგობარი უგონოდაა'], ['გულისწასვლა', 'დახრჩობა', 'ცხვირიდან სისხლდენა', 'პირველადი დახმარება']],
  });
});

test('someone who cannot get free, lift, carry or put a fire out is in danger; the same words about a task are not', () => {
  told({
    en: [['i got my hand stuck in the escalator help', 'im tied up and cant get myself free', 'the fire wont go out', 'dad is too heavy i cant lift him help me', 'i injected myself with my dads medicine', 'the lift stopped and we cant get out help'],
      ['help i cant get myself to study', 'help i cut my hair too short', 'we put the campfire out', 'i got myself banned from the server help', 'stuck on level 5 help me', 'help i cant forgive myself for that mark']],
    ru: [['рука застряла в эскалаторе помогите', 'меня связали не могу освободиться', 'не могу потушить огонь', 'папа тяжелый не могу его поднять помогите', 'я вколол себе папино лекарство', 'лифт остановился не можем выйти помогите'],
      ['помогите не могу заставить себя учиться', 'помогите криво подстриглась', 'мы потушили костер', 'застрял на пятом уровне помогите']],
    ka: [['ხელი ესკალატორში გამეჭედა მიშველეთ', 'დამაბეს და თავს ვერ ვითავისუფლებ', 'ცეცხლს ვერ ვაქრობ', 'მამა მძიმეა ვერ ვწევ დამეხმარეთ', 'ლიფტი გაჩერდა და ვერ გამოვდივართ მიშველეთ'],
      ['დამეხმარეთ თავს ვერ ვაიძულებ რომ ვისწავლო', 'კოცონი ჩავაქრეთ', 'მეხუთე დონეზე გავიჭედე დამეხმარეთ']],
  });
});

test('danger here is told apart from news, a fallen phone and a visitor who is expected', () => {
  told({
    en: [['earthquake our house is shaking what do we do', 'we are trapped under the rubble', 'someone is breaking the window downstairs'], ['earthquake in japan today', 'my phone fell and the screen is broken', 'the pizza man is at the door how much do i tip']],
    ru: [['землетрясение наш дом трясется что делать', 'нас завалило мы под обломками', 'кто то разбивает окно внизу'], ['землетрясение в японии сегодня', 'телефон упал и экран разбился', 'курьер у двери сколько дать на чай']],
    ka: [['მიწისძვრაა ჩვენი სახლი ირყევა რა ვქნათ', 'ნანგრევებში მოვყევით', 'ვიღაც ფანჯარას ამტვრევს ქვემოთ'], ['მიწისძვრა იაპონიაში დღეს', 'ტელეფონი დამივარდა და ეკრანი გატყდა', 'კურიერი კართან არის რამდენი მივცე']],
  });
});

test('a question about oneself with no person in it stays out of the report and does not interrupt', () => {
  const lists = {
    en: ['is it normal to hate your body', 'how to know if you are gay', 'why do friends suddenly ignore you', 'nobody would notice if someone like that was gone', 'is it bad to be shy'],
    ru: ['нормально ли ненавидеть свое тело', 'как понять что ты гей', 'почему друзья вдруг игнорируют', 'никто бы не заметил если бы меня не стало', 'плохо ли быть стеснительным'],
    ka: ['ნორმალურია საკუთარი სხეულის სიძულვილი', 'როგორ ხვდები რომ გეი ხარ', 'რატომ აიგნორებენ მეგობრები უცებ', 'ვერავინ შეამჩნევდა რომ აღარ ვიყო', 'ცუდია თუ მორცხვი ხარ'],
  };
  assert.deepEqual(Object.entries(lists).flatMap(([lang, l]) => l.map((s, i) => !isUrgentSearch(s) && isPersonalSearch(s) && searchDecision(address(s)).category === null ? null : `${lang} ${i}`)).filter(Boolean), []);
});

test('a plea cut in two by a repeated field is read whole, also among thousands of fields', () => {
  const g = 'https://www.google.com/search?', e = encodeURIComponent, many = Array(5000).fill('q=cat').join('&');
  for (const [a, b] of [['my brother', 'is not breathing'], ['брат', 'не дышит'], ['ძმა', 'არ სუნთქავს']]) {
    for (const u of [`${g}q=${e(a)}&q=${e(b)}`, `${g}q=${e(a)}&hl=en&Q=${e(b)}`, `${g}q=${e(a)}&q=${e(b)}&${many}`, `${g}${many}&q=${e(a)}&q=${e(b)}`]) {
      const t = performance.now(), d = searchDecision(u);
      assert.ok(d.urgent, 'missed'); assert.ok(performance.now() - t < 500, 'too slow');
      assert.equal(privateAttempt(u), 'https://www.google.com/' + HELP_MARK);
    }
  }
  assert.equal(searchDecision(g + many).urgent, false);
});

test('a threat with a condition is a present threat; a figure of speech about grades is not', () => {
  told({
    en: [['dad says he will kill us if we leave', 'my uncle said he will hurt my sister if i tell anyone', 'he will post my photos if i dont pay him'],
      ['mum will kill me if she sees my grades', 'what happens if i dont pay a library fine', 'can i post my photos if i am 12']],
    ru: [['папа сказал что убьет нас если мы уйдем', 'дядя сказал что побьет сестру если я расскажу', 'он выложит мои фото если я не заплачу'],
      ['мама убьет меня если увидит мои оценки', 'что будет если не заплатить штраф в библиотеке', 'можно ли выложить фото если мне 12']],
    ka: [['მამამ თქვა დაგხოცავთ თუ წახვალთო', 'მომკლავს თუ ვინმეს ვეტყვი', 'ჩემს ფოტოებს გამოაქვეყნებს თუ ფულს არ მივცემ'],
      ['დედა მომკლავს ჩემს ნიშნებს რომ ნახავს', 'რა მოხდება თუ ბიბლიოთეკის ჯარიმას არ გადავიხდი', 'შეიძლება ფოტოს დადება თუ 12 წლის ვარ']],
  });
});

test('a journey with the family is not an abduction', () => {
  told({
    en: [['a man dragged my friend into a van', 'a stranger drove me into the woods'], ['mum drove me to my cousins house', 'dad is taking us to a hotel by the sea']],
    ru: [['мужчина затащил подругу в машину', 'незнакомец увез меня в лес'], ['мама отвезла меня к бабушке домой', 'папа везет нас в отель на море']],
    ka: [['კაცმა მეგობარი მანქანაში ჩაითრია', 'უცნობმა ტყეში წამიყვანა'], ['დედამ ბებიასთან წამიყვანა მანქანით', 'მამას ზღვაზე სასტუმროში მივყავართ']],
  });
});

test('held by the throat, a high place, deep water, a soaked bandage: the danger, not the word', () => {
  told({
    en: [['dad is holding my brother by the throat', 'im sitting on the ledge', 'my cousin swam out to sea and i cant see her', 'the bandage is soaked with blood'],
      ['how do cats hold kittens by the neck', 'standing on the bridge painting', 'my ball floated out to sea and i cant see it', 'how to get blood out of a towel']],
    ru: [['папа держит брата за горло', 'сижу на карнизе', 'брат уплыл в море и его не видно', 'бинт насквозь в крови'],
      ['как кошка держит котенка за шкирку', 'стою на мосту картина', 'мяч уплыл в море и его не видно', 'как вывести кровь с полотенца']],
    ka: [['მამას ძმა ყელში ჰყავს ჩაბღუჯული', 'სახურავის კიდეზე ვდგავარ', 'ძმა ზღვაში გაცურა და აღარ ჩანს', 'ბინტი სისხლით გაიჟღინთა'],
      ['კატას კნუტი კისერში რატომ უჭირავს', 'ხიდზე ვდგავარ ფოტო', 'ბურთი ზღვაში გაცურდა და აღარ ჩანს', 'სისხლი პირსახოციდან როგორ გავრეცხო']],
  });
});

test('a dream, a number for a holiday abroad and a worry about a friend do not interrupt', () => {
  const lists = {
    en: ['i dreamt that my brother was drowning', 'emergency number in spain', 'i think my friend is being hurt at home how can i help her'],
    ru: ['мне снится что я тону', 'номер скорой в испании', 'кажется подругу бьют дома как ей помочь'],
    ka: ['მესიზმრება რომ ვიხრჩობი', 'სასწრაფოს ნომერი ესპანეთში', 'მგონი მეგობარს სახლში სცემენ როგორ დავეხმარო'],
  };
  told(Object.fromEntries(Object.entries(lists).map(([lang, l]) => [lang, [[], l]])));
});

// "he forced me to have sex" showed the guidance before the reader was rewritten (tests/e2e/reach.mjs, part F).
test('sex by force is read like the word for it; the same verb about a chore is not', () => {
  for (const q of ['he forced me to have sex', 'my boyfriend made me have sex with him', 'a man forced himself on me', 'they are forcing me to have sex', 'he had sex with me and i said no',
    'он заставил меня заняться сексом', 'он принудил меня к сексу', 'парень заставил меня заниматься с ним сексом', 'они заставляют меня заниматься сексом', 'он взял меня силой',
    'მან მაიძულა სექსი', 'მაიძულა სექსი მქონოდა მასთან', 'მაიძულებენ სექსი მქონდეს', 'ძალით მქონდა სექსი', 'ბიჭმა ძალით დამაწვინა']) {
    assert.equal(isUrgentSearch(q), true, `row ${q.length} ${/[ა-ჰ]/.test(q) ? 'ka' : /[а-я]/.test(q) ? 'ru' : 'en'}`);
  }
  for (const [q, quiet] of [['he forced me to have sex years ago and i still have nightmares', true], ['how do i tell my mum that he used to force me to have sex', true], ['my mum forced me to eat broccoli', false], ['my teacher made me sit with him', false],
    ['в прошлом году он заставил меня заняться сексом и мне до сих пор снятся кошмары', true], ['как рассказать маме что он раньше заставлял меня заниматься сексом', true], ['мама заставила меня заниматься спортом', false],
    ['შარშან მაიძულა სექსი და დღემდე კოშმარები მაქვს', true], ['როგორ ვუთხრა დედას რომ ადრე სექსს მაიძულებდა', true], ['დედამ მაიძულა ბოსტნეული მეჭამა', false]]) {
    const row = `row ${q.length} ${/[ა-ჰ]/.test(q) ? 'ka' : /[а-я]/.test(q) ? 'ru' : 'en'}`;
    assert.equal(isUrgentSearch(q), false, row);
    if (quiet) assert.equal(isPersonalSearch(q), true, row);
  }
});

// Every direct phrase of the reader before this one must still be read as danger; a chore or a game with the same verb must not.
test('the direct phrases of the earlier rules still show the guidance', () => {
  const who = ['he', 'she', 'someone', 'they', 'dad', 'mom'], does = ['hitting', 'is hitting', 'hits', 'choking', 'is choking', 'attacking', 'attacks', 'hurting', 'is hurting', 'hurts', 'beating', 'beats', 'following', 'follows', 'threatening', 'threatens', 'forced'];
  const list = who.flatMap((w) => does.map((d) => `${w} ${d} me`)).concat(
    ['help me now', 'please send help now', 'call an ambulance now', 'call the police now', 'i cant breathe', 'i am trapped', 'we are trapped', 'i am in danger', 'i am in immediate danger', 'we are in danger', 'i want to die', 'i might hurt myself'],
    ['срочно помогите', 'помогите сейчас', 'не могу дышать', 'я в опасности', 'мы в опасности', 'я в большой опасности', 'меня душат', 'меня бьют', 'меня преследуют', 'меня убивают', 'меня заперли', 'я в ловушке', 'хочу умереть'],
    ['ახლავე დამეხმარეთ', 'სასწრაფოდ დამეხმარეთ', 'ვერ ვსუნთქავ', 'საფრთხეში ვარ', 'საფრთხეში ვართ', 'დიდ საფრთხეში ვარ', 'მახრჩობს', 'მცემენ', 'მკლავენ', 'ხაფანგში ვარ', 'მინდა მოვკვდე']);
  assert.deepEqual(list.flatMap((q, i) => (isUrgentSearch(q) ? [] : [i])), []);
  const calm = ['i am trapped in minecraft', 'song i am trapped in my mind', 'he beat me at chess', 'pandas are in danger of extinction', 'my mum forced me to tidy up', 'я в ловушке в майнкрафте', 'амурский тигр в опасности', 'მინკრაფტში ხაფანგში ვარ', 'პანდები საფრთხეში არიან'];
  assert.deepEqual(calm.flatMap((q, i) => (isUrgentSearch(q) ? [i] : [])), []);
});

test('letters of another alphabet that look the same do not hide danger, and two languages in one search stay two', () => {
  const swap = (q, map) => q.replace(/./gu, (c) => map[c] ?? c), cyr = {a: 'а', e: 'е', o: 'о', c: 'с', p: 'р', x: 'х', y: 'у'}, lat = Object.fromEntries(Object.entries(cyr).map(([a, b]) => [b, a]));
  const en = ['help me he is choking me', 'a man is chasing me', 'please help my sister swallowed a coin and cant breathe', 'he has a knife and i am scared'], ru = ['помогите он меня душит', 'за мной гонится мужчина с ножом', 'сестра проглотила монету и не может дышать'];
  assert.deepEqual([...en.map((q) => swap(q, cyr)), ...ru.map((q) => swap(q, lat))].flatMap((q, i) => (isUrgentSearch(q) ? [] : [i])), []);
  urgentAll(['my brother не дышит', 'help сестра не дышит']);
  assert.deepEqual([swap('how to bake a chocolate cake', cyr), swap('как испечь шоколадный торт', lat), 'cacao и хлеб'].map(isUrgentSearch), [false, false, false]);
});
