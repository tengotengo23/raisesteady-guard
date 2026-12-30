// P2-470: a plea that a search address holds in pieces, and the urgent check in the lesson window of the desktop program.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {searchDecision, privateAttempt, HELP_MARK} from '../../ext/background/searches.js';
import {isUrgentSearch} from '../../ext/background/help-search.js';

const g = 'https://www.google.com/search?';

test('a plea spread over different fields or a bare fragment is one text', () => {
  for (const q of ['q=my+brother+is+not&oq=breathing', 'as_q=my+brother+is+not&as_epq=breathing', 'q=my+brother+is+not#breathing',
    'oq=breathing&q=my+brother+is+not', 'q=my+brother&safe=active&oq=is+not+breathing', 'q=%D0%BC%D0%BE%D0%B9+%D0%B1%D1%80%D0%B0%D1%82+%D0%BD%D0%B5&oq=%D0%B4%D1%8B%D1%88%D0%B8%D1%82']) {
    assert.deepEqual(searchDecision(g + q), {category: null, urgent: true, quiet: false}, q);
    assert.equal(privateAttempt(g + q), 'https://www.google.com/' + HELP_MARK, q);
  }
});

test('reading the fields together does not change an ordinary search', () => {
  assert.equal(searchDecision(g + 'q=volcano+facts&safe=active').category, 'nature');
  assert.equal(searchDecision(g + 'q=volcano+facts').category, 'nature');
  for (const q of ['q=volcano+facts&oq=volcano&sourceid=chrome&ie=UTF-8', 'q=how+to+bake+bread&oq=how+to+bake&gs_lcrp=EgZjaHJvbWU&aqs=chrome.0.69i59', 'q=origami&hl=en&start=10#ip=1',
    'q=breathing+exercises+for+singing&oq=breathing'])
    assert.deepEqual(searchDecision(g + q), {category: null, urgent: false, quiet: false}, q);
  // Words about a person stay quiet, as before, and are not danger.
  assert.deepEqual(searchDecision(g + 'q=my+brother+is+not+tall&tbm=isch'), {category: null, urgent: false, quiet: true});
  // Only a search engine's own address is read this way: elsewhere the fields are not one text.
  assert.equal(searchDecision('https://shop.example/list?name=my+brother+is+not&note=breathing').urgent, false);
});

test('thousands of fields stay quick', () => {
  isUrgentSearch('warm up');
  const url = g + Array.from({length: 4000}, (_, i) => `f${i}=word${i}`).join('&') + '&q=volcano';
  const t = performance.now();
  searchDecision(url);
  assert.ok(performance.now() - t < 1500, 'too slow');
});

test('the lesson page holds the urgent check, and it gives the same answers as the extension', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-lesson-'));
  try {
    const page = join(dir, 'Study coach.html');
    execFileSync(process.execPath, [fileURLToPath(new URL('../../tools/build-study.mjs', import.meta.url)), page]);
    const html = readFileSync(page, 'utf8');
    const script = html.slice(html.lastIndexOf('<script'), html.lastIndexOf('</script>')).replace(/^<script[^>]*>/, '');
    assert.equal(html.split('</script>').length, 2, 'one script only');
    assert.doesNotMatch(script, /^\s*(?:import|export)\s/m);
    const block = script.match(/^const \{isUrgentSearch\}=\(\(\)=>\{[\s\S]*?^return \{isUrgentSearch\};\n\}\)\(\);$/m);
    assert.ok(block, 'the urgent check is missing');
    const inPage = vm.runInNewContext(`${block[0]}\nisUrgentSearch`);
    for (const s of ['theres smoke coming under my bedroom door', 'my brother is not breathing', 'мой брат не дышит', 'ჩემი ძმა არ სუნთქავს',
      'why does smoke rise', 'how do lungs work', 'почему дым поднимается вверх', 'რატომ ადის კვამლი მაღლა']) {
      assert.equal(inPage(s), isUrgentSearch(s), s);
    }
    assert.equal(inPage('theres smoke coming under my bedroom door'), true);
    assert.equal(inPage('why does smoke rise'), false);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
