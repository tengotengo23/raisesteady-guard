import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = f => readFileSync(new URL('../../'+f,import.meta.url),'utf8');
const src = read('installer/raisesteady-guard.nsi');
const section = src.split('Section "Install"')[1].split('SectionEnd')[0];
test('the new executable is extracted before replacement and recovery handles both failure branches',()=>{
  const extraction=section.indexOf('!insertmacro PutAgent');
  const swap=section.indexOf('MoveFileExW');
  assert.ok(extraction>=0 && swap>extraction, 'stage the new executable before replacing the service path');
  assert.ok(section.indexOf('WriteRegStr HKLM')<section.indexOf(' install --accounts'));
  assert.ok(section.match(/Call RestoreAgent/g)?.length>=2);
});
test('upgrade and rollback keep the live path through each handoff',()=>{
  const live=String.raw`$INSTDIR\raisesteady-guard-agent.exe`;
  const backup=live.replace('.exe','.old.exe');
  const staged=live.replace('.exe','.new.exe');
  const restore=src.split('Function RestoreAgent')[1].split('FunctionEnd')[0];
  for(const block of [section,restore]){
    assert.ok(!block.includes('Rename "'+live+'"') && !block.includes('Delete "'+live+'"'));
  }
  const save=section.indexOf('CreateHardLinkW(w "'+backup+'", w "'+live+'"');
  const swap=section.indexOf('MoveFileExW(w "'+staged+'", w "'+live+'", i 9)');
  assert.ok(save>=0 && swap>save && section.slice(save,swap).includes('Abort'));
  assert.ok(restore.includes('MoveFileExW(w "'+backup+'", w "'+live+'", i 9)'));
  assert.ok(section.indexOf('verify-pin --pin-env KG_PIN')>0 && section.indexOf('verify-pin --pin-env KG_PIN')<save);
  assert.ok(section.indexOf('WriteUninstaller')<swap && section.indexOf('WriteRegStr HKLM')<swap);
  assert.ok(src.includes('raisesteady-guard-agent-arm64.exe') && src.includes('raisesteady-guard-agent-amd64.exe'));
});
test('refuse foreign recovery ownership before installation or removal',()=>{
  const guard=src.split('!macro CheckOwner')[1]?.split('!macroend')[0] || '';
  for(const field of ['DisplayName','InstallLocation','UninstallString','Publisher']) assert.ok(guard.includes('"'+field+'"'));
  assert.ok(guard.includes('Abort') && guard.includes('$PROGRAMFILES64'));
  for(const name of ['.onInit','un.onInit']) assert.ok(src.split('Function '+name)[1].split('FunctionEnd')[0].includes('!insertmacro CheckOwner'));
  assert.ok(section.includes('!insertmacro CheckOwner'));
});
test('uninstall preserves recovery metadata when the executable is missing',()=>{
  const uninstall=src.split('Section "Uninstall"')[1].split('SectionEnd')[0];
  const missing=uninstall.indexOf('${IfNot} ${FileExists}');
  assert.ok(missing>=0 && uninstall.indexOf('Abort',missing)<uninstall.indexOf('DeleteRegKey') && uninstall.indexOf('Abort',missing)>missing);
});
test('removal probes before asking and distinguishes a broken installation from the wrong PIN',()=>{
  assert.match(src.split('Function un.PinPage')[1].split('FunctionEnd')[0],/verify-pin/);
  const check=src.split('Function un.PinLeave')[1].split('FunctionEnd')[0];
  assert.match(check,/\$0 == 3/);assert.match(check,/UnFailed/);
  assert.match(src,/ShowUninstDetails show/);
});
test('service-owned state is never opened concurrently by manual commands',()=>{
 const main=read('agent/main.go');
 const command=(name)=>main.split('case "'+name+'":')[1].split('case "')[0];
 for(const name of ['apply-once','status'])assert.ok(command(name).includes('svcs.Running()'));
 // The parent page sends an administrator it cannot verify to "setup", so a setup that waits is finished here while the
 // service runs. The rule holds in another way: the command only reads until the service has stopped. It is still refused when
 // the running service holds settings that cannot be read. agent/setup_running_test.go runs all of this.
 const setup=command('setup'),refusal=setup.indexOf('if setupRefused(svcs, paths) {');
 assert.ok(refusal>0 && refusal<setup.indexOf('runSetup(') && setup.slice(refusal,refusal+200).includes('return exitError'));
 const source=read('agent/setup.go'),refused=source.split('func setupRefused(')[1].split('\n}')[0];
 assert.ok(refused.includes('core.LoadKept[core.Config](paths.Config)') && refused.includes('return err != nil && svcs.Running()'));
 const finished=source.split('func runSetup(')[1].split('agent.Install(')[0];
 assert.match(finished,/err == nil && !cfg\.SetupPending \{[\s\S]*?return exitOK/);
 for(const write of ['SaveKept','SaveJSON','WriteFile','os.Remove'])assert.ok(!finished.includes(write),write);
 const install=read('agent/internal/agent/lifecycle.go').split('func Install(')[1].split('\n}\n')[0],stop=install.indexOf('if haveOld || svc.Running() {');
 assert.ok(stop>0 && install.indexOf('svc.Stop()',stop)<install.indexOf('core.SaveKept(') && !/SaveKept|SaveJSON|WriteFile|os\.Remove/.test(install.slice(0,stop)));
});
test('a leftover link cannot block every later update, and a manual install still refuses it',()=>{
  const old='"$INSTDIR\\raisesteady-guard-agent.old.exe"';
  const refusal=section.indexOf('Abort',section.indexOf('Delete '+old));
  const before=section.slice(0,refusal);
  assert.match(before,/\$\{If\} \$UpdateMode == 1\r?\n\s*\$\{AndIf\} \$\{FileExists\} "\$INSTDIR\\raisesteady-guard-agent\.exe"\r?\n\s*Delete "\$INSTDIR\\raisesteady-guard-agent\.old\.exe"\r?\n\s*\$\{EndIf\}\r?\n\s*\$\{If\} \$\{FileExists\} "\$INSTDIR\\raisesteady-guard-agent\.old\.exe"/);
  assert.ok(refusal<section.indexOf('CreateHardLinkW'));
  const last=section.lastIndexOf('Delete /REBOOTOK '+old);
  assert.ok(last>section.indexOf('MoveFileExW') && section.indexOf('SetRebootFlag false',last)>last);
});
