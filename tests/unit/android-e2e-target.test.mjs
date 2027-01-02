import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
// android/tools/e2e.sh removes Guard with everything it holds, changes settings
// and installs test apps. That is for one emulator, never for a phone that is
// plugged in. adb is a make-believe: it notes each call and which device the
// script had chosen for it, and answers from the case.
const script=fileURLToPath(new URL('../../android/tools/e2e.sh',import.meta.url));
const adb=`#!/bin/sh
echo "\${ANDROID_SERIAL:-any} $*" >>"$CASE/calls"
[ "$*" != devices ] || { echo 'List of devices attached'; cat "$CASE/devices"; echo; exit 0; }
# Like the real one: when no device is chosen there may be only one.
if [ -z "\${ANDROID_SERIAL:-}" ] && [ "$(grep -c . "$CASE/devices")" != 1 ]; then echo 'adb: more than one device/emulator' >&2; exit 1; fi
case "$*" in
  'shell getprop '*) if [ -f "$CASE/props/$3" ]; then printf '%s\\r\\n' "$(cat "$CASE/props/$3")"; else printf '\\r\\n'; fi;;
  'shell pm path android') echo package:/system/framework/framework-res.apk;;
  'shell pm path '*) exit 1;;
  'logcat -v '*) [ ! -f "$CASE/log" ] || cat "$CASE/log";;
  'shell am instrument '*) printf 'INSTRUMENTATION_STATUS: test=%s\\nINSTRUMENTATION_STATUS_CODE: %s\\n' a 1 a 0;echo 'INSTRUMENTATION_CODE: -1';;
esac
`;
const emulator={'ro.boot.qemu':'1','ro.hardware':'ranchu','ro.build.version.sdk':'36','sys.boot_completed':'1'};
const phone={'ro.hardware':'qcom','ro.build.version.sdk':'36','sys.boot_completed':'1'};
const files=(dir,at='')=>!existsSync(dir)?[]:readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name),at+e.name+'/'):[at+e.name]).sort();

function run({devices,props=emulator,before={},env={},log}) {
  const dir=mkdtempSync(join(tmpdir(),'rsg-e2e-')),write=(name,text)=>{mkdirSync(dirname(join(dir,name)),{recursive:true});writeFileSync(join(dir,name),text);};
  try {
    write('bin/adb',adb);write('bin/sleep','#!/bin/sh\n');for(const n of ['adb','sleep'])chmodSync(join(dir,'bin',n),0o755);
    write('android/tools/e2e.sh','');copyFileSync(script,join(dir,'android/tools/e2e.sh'));
    for(const apk of ['app/build/outputs/apk/debug/app-debug.apk','e2e/build/outputs/apk/debug/e2e-debug.apk','e2e/build/outputs/apk/androidTest/debug/e2e-debug-androidTest.apk'])write('android/'+apk,'apk');
    write('calls','');write('devices',devices.map(d=>d.join('\t')+'\n').join(''));mkdirSync(join(dir,'props'));
    for(const [n,v] of Object.entries(props))write('props/'+n,v);
    if(log)write('log',log);mkdirSync(join(dir,'out'));for(const [n,v] of Object.entries(before))write('out/'+n,v);
    const base={...process.env};delete base.ANDROID_SERIAL;delete base.E2E_SERIAL;delete base.E2E_RELEASE;
    const p=spawnSync('bash',[join(dir,'android/tools/e2e.sh')],{encoding:'utf8',timeout:60000,
      env:{...base,PATH:join(dir,'bin')+':/usr/bin:/bin',CASE:dir,E2E_OUT:join(dir,'out'),E2E_CLASSES:'SetupTest',...env}});
    const calls=readFileSync(join(dir,'calls'),'utf8').trim().split('\n').map(l=>({serial:l.split(' ')[0],what:l.slice(l.indexOf(' ')+1)}));
    // Everything that is more than a look at a device.
    const changes=calls.filter(c=>!/^(devices|wait-for-device|shell getprop \S+)$/.test(c.what));
    return {code:p.status,said:p.stdout+p.stderr,changes,left:files(join(dir,'out'))};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
const one=[['emulator-5554','device']],real=['R58M000TEST','device'];

test('one emulator is tested, and every change is meant for it',()=>{
  for(const [what,props] of Object.entries({'Android 16':emulator,'Android 10':{...emulator,'ro.boot.qemu':'','ro.kernel.qemu':'1','ro.build.version.sdk':'29'}})) {
    const r=run({devices:one,props}),api=props['ro.build.version.sdk'];
    assert.equal(r.code,0,what+': '+r.said);
    assert.ok(r.left.includes(api+'/passed'),what);
    assert.ok(r.changes.some(c=>c.what==='uninstall com.raisesteady.guard'),what);
    assert.deepEqual([...new Set(r.changes.map(c=>c.serial))],['emulator-5554'],what);
  }
});
test('a phone is never touched, alone or next to an emulator',()=>{
  for(const [what,c] of Object.entries({
    'a phone alone':{devices:[real],props:phone},
    'a phone next to the emulator':{devices:[...one,real]},
    'a phone that has not said yes to this computer':{devices:[...one,['R58M000TEST','unauthorized']]},
    'a phone behind a tunnel, listed like an emulator':{devices:one,props:phone},
    'two emulators':{devices:[...one,['emulator-5556','device']]}})) {
    const r=run({...c,before:{'29/passed':'yesterday'}});
    assert.deepEqual(r.changes,[],what);
    assert.notEqual(r.code,0,what);
    assert.match(r.said,/^e2e: .*emulator/m,what);
    assert.doesNotMatch(r.said,/R58M000TEST/,what+': the number of a phone does not belong in a log');
    assert.deepEqual(r.left,['29/passed'],what+': the results of other runs stay');
  }
});
test('when the emulator is named, it has to be that one',()=>{
  const other=run({devices:one,env:{E2E_SERIAL:'emulator-5556'}});
  assert.deepEqual([other.changes,other.left],[[],[]]);
  assert.notEqual(other.code,0);
  assert.equal(run({devices:one,env:{E2E_SERIAL:'emulator-5554'}}).code,0);
});
test('an emulator that does not say its Android version stops the run, and nothing is emptied',()=>{
  const r=run({devices:one,props:{...emulator,'ro.build.version.sdk':''},before:{'29/passed':'yesterday','notes.txt':'mine'}});
  assert.deepEqual([r.changes,r.left],[[],['29/passed','notes.txt']]);
  assert.notEqual(r.code,0);
});
test('only the results of an earlier run are replaced',()=>{
  const mine=run({devices:one,before:{'36/notes.txt':'mine'}});
  assert.deepEqual([mine.changes,mine.left],[[],['36/notes.txt']]);
  assert.notEqual(mine.code,0);
  const again=run({devices:one,before:{'36/started':'yesterday','36/old.txt':'old'}});
  assert.equal(again.code,0,again.said);
  assert.ok(!again.left.includes('36/old.txt')&&again.left.includes('36/passed'));
});
test('a crash of Guard fails the run, once or a thousand times',()=>{
  const crash=(who)=>['FATAL EXCEPTION: main','Process: '+who+', PID: 77','java.lang.IllegalStateException','at a.b.c'].map(l=>'12-30 12:00:00.000    77    77 E AndroidRuntime: '+l+'\n').join('');
  for(const times of [1,3000]) {
    const r=run({devices:one,log:crash('com.raisesteady.guard').repeat(times)});
    assert.notEqual(r.code,0,times+' crashes');
    assert.match(r.said,/^e2e: a crash or ANR in logcat:$/m);
    assert.ok(!r.left.includes('36/passed'));
  }
  assert.equal(run({devices:one,log:crash('com.example.other').repeat(3000)}).code,0,'the crash of another app is not ours');
});
