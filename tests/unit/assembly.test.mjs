import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {countryOptions, emergencyLine} from '../../ext/ui/emergency.js';

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
test('a new tab has a local, keyboard-accessible help route before any search or status reply', () => {
  for (const page of ['newtab', 'popup']) {
    const html = read('ext/pages/' + page + '.html');
    const js = read('ext/pages/' + page + '.js');
    const help = html.match(/<details id="quietHelp"[^>]*>([\s\S]*?)<\/details>/)?.[1];
    assert.ok(help && help.includes('<summary') && help.includes('id="sosCountry"'), page);
    assert.doesNotMatch(help, /href=|<input|<form/);
    assert.ok(js.includes('setupEmergency(') && js.indexOf('setupEmergency(') < js.indexOf('await getStatus('));
    assert.match(html, /id="retryStatus"/);
    if (page === 'newtab') {
      assert.ok(html.indexOf('id="quietHelp"') < html.indexOf('id="search"'));
      assert.match(html, /<form id="search"[^>]* hidden/);
    }
  }
});
test('offline regional labels survive a missing browser locale, unknown data does not guess a number', () => {
  const labels = {GE:'საქართველო'};
  assert.equal(countryOptions({GE:'x'}, 'en', labels)[0].name, labels.GE);
  for (const lang of ['en','ka','ru']) {
    const dict = JSON.parse(read('ext/i18n/core.' + lang + '.json'));
    for (const k of ['statusMissing','statusWait','quietTitle','quietBody','helpRetry','sosLocal']) assert.ok(dict[k],lang+' '+k);
    for (const item of [null, '', [], [null, '', '']]) assert.equal(emergencyLine(k => dict[k],item),dict.sosLocal);
  }
});
test('an interrupted upgrade explains recovery without discarding the old executable', () => {
  const src = read('installer/raisesteady-guard.nsi').split('Section "Install"')[1];
  const refusal = src.slice(0,src.indexOf('Abort'));
  assert.ok(refusal.includes('$(InterruptedInstall)'));
  for (const lang of ['ENGLISH','GEORGIAN','RUSSIAN']) {
    assert.ok(read('installer/strings.nsh').includes('LangString InterruptedInstall ${LANG_'+lang+'}'));
  }
});
