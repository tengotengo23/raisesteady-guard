// What a power cut, a slow stop or a refused installation can leave on Windows,
// and the way out of each. These tests read the setup's source, so they show
// its order and its branches, not a run on Windows. The device kit has the runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = f => readFileSync(new URL('../../'+f,import.meta.url),'utf8').replace(/\r\n/g,'\n');
// Comments must not satisfy a test.
const src = read('installer/raisesteady-guard.nsi').split('\n').filter(l=>!/^\s*;/.test(l)).join('\n');
const texts = read('installer/strings.nsh');
const section = name => src.split('Section "'+name+'"')[1].split('SectionEnd')[0];
const install = section('Install'), removal = section('Uninstall');
const macro = name => src.split('!macro '+name)[1]?.split('!macroend')[0] ?? '';
const fn = name => src.split('Function '+name+'\n')[1]?.split('FunctionEnd')[0] ?? '';
const live = String.raw`$INSTDIR\raisesteady-guard-agent.exe`;
const old = String.raw`$INSTDIR\raisesteady-guard-agent.old.exe`;
const fresh = String.raw`$INSTDIR\raisesteady-guard-agent.new.exe`;
const move = (from,to) => 'MoveFileExW(w "'+from+'", w "'+to+'", i 9)';
const inOrder = (text,...parts) => {
  let at = -1;
  for (const p of parts) {
    const next = text.indexOf(p,at+1);
    assert.ok(next>at, 'missing or too early: '+p);
    at = next;
  }
};
const threeLanguages = name => {
  for (const lang of ['ENGLISH','GEORGIAN','RUSSIAN']) assert.match(texts,new RegExp('LangString '+name+' \\$\\{LANG_'+lang+'\\} "[^"]{20,}"'), name+' '+lang);
};

test('a program lost in an update comes back from its recovery file, in the setup and in the removal',()=>{
  const back = fn('${UN}PutBackAgent');
  assert.ok(back, 'nothing puts the recovery file back when the program is missing or damaged');
  // Both programs are asked, the one in place first. Only one that cannot run
  // is replaced, and protection starts again at once. No error box of Windows
  // may hold a silent run.
  inOrder(back,'SetErrorMode(','StrCpy $8 "'+live+'"','Call ${UN}Answers','StrCpy $8 "'+old+'"','Call ${UN}Answers',move(old,live),'Call ${UN}StartAgain');
  assert.ok(!back.includes('Delete '), 'nothing is thrown away before the PIN was accepted');
  assert.match(fn('${UN}Answers'),/nsExec::Exec \/TIMEOUT=\d+ '"\$8" version'/);
  assert.match(src,/!insertmacro RecoveryMacro ""/); assert.match(src,/!insertmacro RecoveryMacro "un\."/);
  // Before the setup or the removal decides anything about these files.
  inOrder(install,'!insertmacro CheckOwner','Call PutBackAgent','$UpdateMode == 1','Delete "'+old+'"');
  inOrder(fn('un.PinPage'),'Call un.PutBackAgent','verify-pin');
  inOrder(removal,'!insertmacro CheckOwner','Call un.PutBackAgent','${IfNot} ${FileExists} "'+live+'"');
});

test('new files are safely on the disk before they take over a name in use',()=>{
  const settle = fn('Settle');
  assert.ok(settle, 'nothing flushes the new program');
  inOrder(settle,'CreateFileW(','FlushFileBuffers(','CloseHandle(');
  for(const [from,to] of [
    [fresh,live],
    [String.raw`$INSTDIR\uninstall.new.exe`,String.raw`$INSTDIR\uninstall.exe`],
    [String.raw`$INSTDIR\raisesteady-guard.new.xpi`,String.raw`$INSTDIR\raisesteady-guard.xpi`],
  ]) inOrder(install,'!insertmacro SettleOrAbort "'+from+'"',move(from,to));
  // The program is safe before the working one is linked or its service stopped.
  inOrder(install,'!insertmacro SettleOrAbort "'+fresh+'"','CreateHardLinkW','sc.exe" stop RaiseSteadyGuard');
  // Nor does a file that could not be written completely.
  inOrder(macro('SettleOrAbort'),'${IfNot} ${Errors}','Call Settle','SetErrorLevel 1','Abort');
  assert.match(install,/ClearErrors\n\s*!if \/FileExists "\$\{DIST\}\\raisesteady-guard\.xpi"\n\s*File "\/oname=raisesteady-guard\.new\.xpi"[^\n]*\n\s*!insertmacro SettleOrAbort/);
});

test('a half-written entry of our own in Apps never blocks setup or removal, a foreign one still does and says so',()=>{
  const owner = macro('CheckOwner'), field = macro('OwnField');
  assert.ok(field, 'an empty field counts as foreign');
  assert.match(field,/\$\{If\} "?\$\{VALUE\}"? != ""\n\s*\$\{AndIf\} "?\$\{VALUE\}"? != /);
  assert.match(field,/MessageBox MB_OK\|MB_ICONSTOP "\$\(ForeignEntry\)" \/SD IDOK\n\s*SetErrorLevel 1\n\s*Abort/);
  assert.equal(owner.match(/!insertmacro OwnField /g)?.length,4);
  threeLanguages('ForeignEntry');
});

test('the setup waits as long as the service may take to stop, and starts it again after that',()=>{
  // The service gives itself this long. Until it has ended it holds its file,
  // and Windows refuses to start it.
  const limit = 1000*Number(read('agent/internal/winsys/service_windows.go').match(/case <-time\.After\((\d+) \* time\.Second\):/)[1]);
  for (const [where,label] of [[install,'swap_retry'],[fn('RestoreAgent'),'restore_retry']]) {
    const tries = Number(where.match(new RegExp('StrCpy \\$2 (\\d+)\\n\\s*'+label+':'))[1]);
    const pause = Number(where.split(label+':')[1].match(/Sleep (\d+)/)[1]);
    assert.ok(tries*pause>limit, label+' gives up after '+tries*pause+' ms, the service may take '+limit);
  }
  const again = fn('${UN}StartAgain');
  assert.ok(again, 'a start that Windows refuses while the service stops is never repeated');
  inOrder(again,'StrCpy $1 ','sc.exe" start RaiseSteadyGuard','$0 != 1056','Call ${UN}ServiceRuns','${Loop}');
  assert.ok(Number(again.match(/StrCpy \$1 (\d+)/)[1])*Number(again.match(/Sleep (\d+)/)[1])>limit);
  assert.equal(src.match(/sc\.exe" start RaiseSteadyGuard/g).length,1, 'every start goes through the one that repeats');
});

test('a rollback that cannot finish still starts the service again',()=>{
  const back = fn('RestoreAgent');
  const start = back.indexOf('Call StartAgain'), failed = back.indexOf('DetailPrint "$(InstallFailed)"');
  assert.ok(failed>0 && start>failed, 'the service stays off when the old program cannot be put back');
  // After both branches, not only where the move worked.
  assert.ok(!back.slice(failed,start).includes('${Else}'));
});

test('a leftover beside a program that works as the service does not cost a family its settings',()=>{
  // Setups up to 0.7.3 left this file after a mistyped PIN.
  const refusal = install.indexOf('$(InterruptedInstall)'), asked = install.indexOf('Call ServiceRuns');
  assert.ok(asked>=0 && asked<refusal, 'the setup sends a family with a working Guard to remove it first');
  assert.match(install.slice(asked,refusal),/^Call ServiceRuns\n\s*\$\{If\} \$0 != 1\n\s*\$\{AndIf\} \$9 == 1\n\s*MessageBox [^\n]*$/);
  inOrder(fn('${UN}ServiceRuns'),'OpenSCManagerW(','OpenServiceW(','"RaiseSteadyGuard"','QueryServiceStatus(','$4 == 4','StrCpy $0 1');
  // It goes only after the PIN was accepted. One that is in use stays: it is
  // the program the service runs from, so it is the way back already.
  const late = install.slice(install.indexOf('verify-pin --pin-env KG_PIN'));
  inOrder(late,'${If} ${FileExists} "'+live+'"','${IfNot} ${FileExists} "'+old+'"','CreateHardLinkW','${EndIf}','StrCpy $3 1');
  // Also where the program itself is missing: this one cannot run either then,
  // and a failed installation would put it in the place of the new one.
  inOrder(late,'Delete "'+old+'"','${If} ${FileExists} "'+live+'"');
});

test('removal leaves no staging file of an update that was broken off',()=>{
  for(const f of ['raisesteady-guard-agent.new.exe','raisesteady-guard.new.xpi','uninstall.new.exe'])
    inOrder(removal,'Delete "$INSTDIR\\'+f+'"','RMDir "$INSTDIR"');
});

test('a removal that was broken off can be run again from Apps',()=>{
  // The entry in Apps goes, for good, before the two programs it needs.
  inOrder(removal,' uninstall --pin-env KG_PIN','DeleteRegValue HKLM "${UNINST_KEY}" "DisplayName"','DeleteRegKey /ifempty HKLM "${UNINST_KEY}"','RegFlushKey(','Delete "'+live+'"','Delete "$INSTDIR\\uninstall.exe"','RMDir "$INSTDIR"');
});

test('when Guard itself is missing or damaged, the removal names the way out',()=>{
  threeLanguages('UnMissing');
  assert.match(removal,/\$\{IfNot\} \$\{FileExists\} "\$INSTDIR\\raisesteady-guard-agent\.exe"\n\s*MessageBox MB_OK\|MB_ICONSTOP "\$\(UnMissing\)" \/SD IDOK/);
  for (const part of [removal,fn('un.PinPage')]) assert.match(part,/\$0 == "error"\n\s*MessageBox MB_OK\|MB_ICONSTOP "\$\(UnMissing\)"/);
});
