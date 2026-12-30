// Free library entries. Only navigate on a click, via normal web URLs and Guard's usual checks.
// Never pass a child's settings, answers or age to the site.
const library = {
  '3-5':   [['story', 'the-smallest-lamb', 3], ['game', 'jar-guess', 10]],
  '6-8':   [['story', 'the-bunch-of-grapes', 3], ['game', 'memory-tray', 10], ['quiz', 'focus-memory', 4]],
  '9-12':  [['story', 'two-boats', 5], ['game', 'make-24', 10], ['quiz', 'real-or-fake', 4]],
  '13-15': [['story', 'the-listening-heart', 8], ['game', 'who-made-this', 10], ['quiz', 'real-or-fake', 4]],
  // No Library quiz for 16–17. Offer mentoring a younger child explicitly.
  '16-17': [['story', 'the-listening-heart', 8], ['game', 'who-made-this', 10]],
};
const routes = { story: 'story?s=', game: 'play?g=', quiz: 'quizzes?q=' };

export function learningChoices(state) {
  const band = state?.config?.ageBand;
  if (!Object.hasOwn(library, band) || state.paused || state.bedtimeActive) return [];
  const choices = [{ kind: 'lever', title: 'lever' }, { kind: 'math', title: 'math' }, { kind: 'audiobook', title: 'audiobook' }];
  // Reading a table of temperatures needs subtraction to 40: from age 6 (P2-416). So does comparing two prices.
  if (band !== '3-5') {
    choices.splice(1, 0, { kind: 'cool', title: 'cool' });
    choices.splice(3, 0, { kind: 'shop', title: 'shop' });
  }
  // The subject cases are written for ages 6 to 12; older children wait for harder ones (P2-418).
  if (band === '6-8' || band === '9-12') choices.splice(4, 0, { kind: 'think', title: 'think' });
  if (state.libraryBlocked !== true) {
    for (const [kind, title, minutes] of library[band]) {
      const note = band === '3-5' ? 'grownUp' : band === '16-17' ? 'mentor' : kind === 'quiz' ? 'family' : 'minutes';
      choices.push({ kind, title, note, minutes, href: 'https://raisesteady.com/' + routes[kind] + title });
    }
  }
  if (state.bibleAllowed === true && ['9-12', '13-15', '16-17'].includes(band)) {
    choices.push({ kind: 'bible', title: 'bible' });
  }
  return choices;
}

// Initial motion of a uniform beam: two equal weights two spaces left of the pivot.
export function tilt(distance) {
  return Math.sign(distance - 2 * 2);
}

// A new balance problem with no picture: `blocks` sit `space` spaces left of centre; where does one block go?
// The answer is never a number in the question, nor the two added together: only the turning effect gives it.
export const LEVER_ALONE = [[3, 2], [2, 4], [5, 2], [3, 3]];

// Three bounded integers are the whole input. No expression evaluation, free text or uploads.
// The child supplies the intermediate result before attempting the missing number.
export function homeworkPair(a, b, c) {
  if (![a,b,c].every(n => Number.isInteger(n) && n >= 0 && n < 1000) ||
      a < 2 || a > 99 || c <= b || (c - b) % a !== 0) return null;
  const question = total => a + ' × ? + ' + b + ' = ' + total;
  const follow = c + a;
  return [
    { question: question(c), instruction:'stepOne', hint:'undo', mistake: x => x === c + b ? 'inverse' : 'loose', check:x => x + b === c },
    { question: question(c), instruction:'stepTwo', hint:'groups', mistake: x => x === c - b ? 'share' : x * a === c ? 'loose' : 'substitute', check:x => a*x + b === c },
    { question: question(follow), check:x => a*x + b === follow },
  ];
}

// Each puzzle has a related unaided question. Check by substitution, without printing the answer.
export function exercise(band, solo, variant = 0) {
  const offset = variant % 6;
  const groups = 2 + (variant + Number(solo)) % 4;
  const extra = 2 + (variant * 2 + Number(solo)) % 7;
  const answer = 3 + (offset + Number(solo)) % 7;
  const withDiag = (item, mistake) => solo ? item : { ...item, mistake };
  switch (band) {
    case '3-5': {
      const n = 1 + (1 + variant + Number(solo)) % 3;
      return withDiag({ question: '● '.repeat(n) + '+ ● = ?', hint: 'count', check: x => x === n + 1 }, () => 'touch');
    }
    case '6-8': {
      const n = 11 + (2 + variant + Number(solo)) % 4;
      return withDiag({ question: n + ' − 5 = ?', hint: 'subtract', check: x => x + 5 === n }, x => x > n ? 'direction' : 'jumps');
    }
    case '9-12': {
      const [a, b, c] = variant ? [groups, extra, groups * answer + extra] : solo ? [4, 3, 27] : [3, 5, 20];
      return withDiag({ question: a + ' × ? + ' + b + ' = ' + c, hint: 'groups', check: x => a * x + b === c }, x => x === c - b ? 'share' : x * a === c ? 'loose' : 'substitute');
    }
    case '13-15': {
      const [a, b, c] = variant ? [groups, extra, groups * (answer + extra)] : solo ? [5, 2, 45] : [3, 4, 27];
      return withDiag({ question: a + ' × (? + ' + b + ') = ' + c, hint: 'brackets', check: x => a * (x + b) === c }, x => a * x === c ? 'inside' : 'bundle');
    }
    case '16-17': {
      const [a, b, c, d] = variant ? [groups + 2, extra, 2, groups * answer + extra] : solo ? [4, 7, 2, 23] : [5, 3, 2, 24];
      return withDiag({ question: a + 'x + ' + b + ' = ' + c + 'x + ' + d, hint: 'equation', check: x => a * x + b === c * x + d }, x => x === d + b ? 'inverse' : x === d - b ? 'share' : 'cancel');
    }
  }
}
