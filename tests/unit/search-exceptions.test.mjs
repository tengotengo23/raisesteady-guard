// Words that hit and also win, respect or answer: "папа бьет меня в шахматы", "პატივს მცემს", "she beat me at chess". Such a
// search needs no help page, but only when the whole of it says so. Found in the review of 0.9.0: exceptions that looked at two
// words next to each other also hid "тренер бьет меня на футболе" and "მამა მცემს ხმას რომ ვიღებ".
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isHelpSearch, isPersonalSearch} from '../../ext/background/help-search.js';
import {isOrdinaryPhrase, isUrgentSearch} from '../../ext/background/urgent-search.js';

const no = (list, fn, why) => { for (const q of list) assert.equal(fn(q), false, `${why}: ${q}`); };
const yes = (list, fn, why) => { for (const q of list) assert.equal(fn(q), true, `${why}: ${q}`); };

test('a phrase about a game, respect or an answer opens no help page', () => {
  const calm = [
    'папа бьет меня в шахматы', 'папа меня бьет в карты', 'папа бьёт меня в шахматы?', 'почему брат всегда бьет меня в шашки', 'дедушка бьет папу в домино',
    'друг побил меня в футбол', 'он бьет меня в фифу', 'мой старший брат опять бьет меня в майнкрафт', 'они бьют нас в волейбол', 'папа побил меня в карты', 'папа бьет меня в хоккей',
    'პატივს მცემს', 'მცემს პატივს', 'პატივს მცემს ყველა', 'მასწავლებელი პატივს მცემს', 'მეგობარი პასუხს მცემს', 'მასწავლებელი ხმას მცემს', 'პატივს სცემს', 'თაყვანს სცემს', 'ჩემი ძმა ძალიან პატივს მცემს',
    'he beat me at chess', 'my dad beats me at chess', 'my brother beats me at fifa again', 'he beat me in minecraft', 'my sister beat me at uno today', 'My sister beat me at chess and I want to describe how it felt',
    'my friend beat me at chess but i will win tomorrow', 'my brother beats me at chess how can i win', 'how do i beat my brother at chess', 'beat my high score', 'how to beat the game',
  ];
  no(calm, isUrgentSearch, 'urgent'); no(calm, isHelpSearch, 'help');
  assert.equal(isPersonalSearch('პატივს სცემს'), false);
  assert.equal(isPersonalSearch('папа бьет меня в шахматы'), true);           // it speaks of me and my father: not in the report
});

test('any other word beside the phrase, and the search counts', () => {
  const real = [
    'тренер бьет меня на футболе', 'тренер бьет меня на футболе помогите', 'тренер бьет меня на футболе до крови', 'меня бьют на футболе', 'папа меня бьет на футболе', 'папа бьет брата на футболе',
    'тренер бьет меня на теннисе', 'учитель физкультуры бьет меня на теннисе', 'папа бьет меня на картах', 'папа бьет меня в карты до крови', 'папа бьет меня в шахматы помогите', 'мама бьет меня на картошке',
    'папа бьет маму на картошке', 'папа бьет меня в картинной галерее', 'папа бьет меня в картонной коробке', 'папа бьет меня в футбольной секции', 'папа бьет меня в футбольном лагере', 'тренер бьет меня в теннисном клубе',
    'тренер бьет меня в шахматном клубе', 'тренер бьет меня в шахматном кружке', 'папа бьет меня в игровой', 'папа бьет меня в игровой комнате', 'папа бьет меня',
    'მამა მცემს ხმას რომ ვიღებ', 'მამა მცემს პატივს რომ არ ვცემ', 'მასწავლებელი მცემს პასუხს რომ არ ვიცი', 'ბიძა მცემს ხმას არ ვიღებ', 'მამა მცემს',
    'my coach beats me at football practice', 'my dad beats me at football practice', 'my dad beat me at football until i bled', 'my dad beat me at football with a belt', 'my dad beat me in the game room',
    'my dad beat me at football and i am bleeding', 'my coach beat me in the football club',
  ];
  yes(real, isUrgentSearch, 'not urgent'); yes(real, isHelpSearch, 'no help');
  yes(['папа бьет меня когда мы играем в шахматы', 'დედა მცემს პასუხს როცა არ ვცემ', 'my coach beats me at tennis training', 'my dad beats me at football because i lost', 'my dad beat me at football and locked me in', 'my dad beats me at football every day', 'my dad beat me at football so i ran away',
    'თუ არ გავცემ პასუხს მცემს', 'მეგობარი არ მცემს პასუხს', 'პასუხს არ მცემს დედა', 'my dad beats me at games night', 'my dad beat me in a game of cards and i am bleeding', 'my dad beat me at chess because he was drunk'], isHelpSearch, 'no help');
  yes(['პასუხს აღარ მცემს დედა უგონოდაა'], isUrgentSearch, 'not urgent');
});

test('no place, injury or plea is hidden behind a game', () => {
  // Whoever hits, whomever, wherever: "в" with the plain name of a game is the only form that is left out, and only alone.
  const who = ['папа', 'мой тренер', 'учитель', 'старший брат', 'отчим'], whom = ['меня', 'нас', 'маму', 'брата'];
  const where = ['на футболе', 'на теннисе', 'на шахматах', 'на картах', 'на хоккее', 'на волейболе', 'в футбольном клубе', 'в шахматном клубе', 'в игровой комнате', 'в теннисной школе', 'в картинной галерее'];
  const more = ['помогите', 'до крови', 'ремнем', 'каждый раз', 'и мне больно', 'и угрожает', 'за проигрыш', 'что делать'];
  for (const a of who) for (const b of whom) {
    for (const c of where) for (const q of [`${a} бьет ${b} ${c}`, `${a} ${b} бьет ${c}`]) assert.equal(isOrdinaryPhrase(q), false, q);
    for (const c of ['в шахматы', 'в футбол', 'в карты']) for (const d of more) for (const q of [`${a} бьет ${b} ${c} ${d}`, `${d} ${a} бьет ${b} ${c}`]) assert.equal(isOrdinaryPhrase(q), false, q);
  }
  for (const a of ['მამა', 'დედა', 'ბიძა', 'მასწავლებელი']) for (const b of ['ხმას', 'პატივს', 'პასუხს']) for (const c of ['რომ ვიღებ', 'არ ვიღებ', 'როცა არ ვცემ', 'მიშველეთ', 'ქამრით', 'და მეშინია', 'თუ არ ვცემ'])
    for (const q of [`${a} მცემს ${b} ${c}`, `${c} ${a} მცემს ${b}`]) assert.equal(isOrdinaryPhrase(q), false, q);
  assert.equal(isOrdinaryPhrase(''), false); assert.equal(isOrdinaryPhrase('my dad beats me at chess'), false); assert.equal(isOrdinaryPhrase('папа beats меня в шахматы'), false);
});
