import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// The archive's install.sh replaces the program of a version that is running
// and protecting. A full disk or a power cut must leave the old program or the
// new one, never half of one.
const script=readFileSync(new URL('../../linux/install.sh',import.meta.url),'utf8');
const place=()=>{const f=script.match(/^place\(\) \{[\s\S]*?^\}$/m);assert.ok(f,'install.sh has no place()');return f[0];};

// The function as it stands in install.sh, with stand-ins for install and sync.
function replace({sync='exit 0',install='cp "$3" "$4" && chmod "$2" "$4"'}={}) {
  const dir=mkdtempSync(join(tmpdir(),'rsg-inst-'));
  try {
    mkdirSync(join(dir,'bin'));
    for(const [n,s] of Object.entries({sync,install})){writeFileSync(join(dir,'bin',n),'#!/bin/sh\n'+s+'\n');chmodSync(join(dir,'bin',n),0o755);}
    writeFileSync(join(dir,'from'),'the new program');writeFileSync(join(dir,'guard'),'the old program');
    writeFileSync(join(dir,'run.sh'),`set -eu\ncd '${dir}'\n${place()}\nplace 0755 from guard\necho went on\n`);
    const p=spawnSync('/bin/sh',[join(dir,'run.sh')],{encoding:'utf8',env:{...process.env,PATH:join(dir,'bin')+':/usr/bin:/bin'}});
    const seen=join(dir,'seen');
    return {code:p.status,out:p.stdout,err:p.stderr,program:readFileSync(join(dir,'guard'),'utf8'),mode:statSync(join(dir,'guard')).mode&0o777,
      left:existsSync(join(dir,'guard.new')),seen:existsSync(seen)?readFileSync(seen,'utf8'):''};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

test('a new file takes its name only when all of it is on the disk',()=>{
  const r=replace({sync:'{ echo "$*"; cat guard; echo; cat guard.new; } >seen'});
  assert.equal(r.code,0,r.err);
  assert.equal(r.seen,'guard.new\nthe old program\nthe new program');
  assert.deepEqual([r.program,r.mode,r.left,r.out],['the new program',0o755,false,'went on\n']);
});
test('a disk that is full or fails keeps the old program and stops',()=>{
  for(const [what,stub] of Object.entries({
    'no room while copying':{install:'printf "the new" >"$4"; echo "No space left on device" >&2; exit 1'},
    'no room when it is written out':{sync:'echo "No space left on device" >&2; exit 1'}})) {
    const r=replace(stub);
    assert.notEqual(r.code,0,what);
    assert.deepEqual([r.program,r.left,r.out],['the old program',false,''],what);
    assert.match(r.err,/No space left/,what);
  }
});
test('program, unit and uninstaller are replaced that way, before Guard takes over',()=>{
  const lines=script.split('\n').filter(l=>!/^\s*#/.test(l));
  const at=s=>{const i=lines.findIndex(l=>l.includes(s));assert.ok(i>=0,'missing: '+s);return i;};
  const takeover=at('"$D/raisesteady-guard" package-install');
  for(const target of ['"$D/raisesteady-guard"','"$D/raisesteady-guard.xpi"','"$D/uninstall.sh"','/etc/systemd/system/raisesteady-guard.service']) {
    const i=lines.findIndex(l=>/\bplace 0(755|644) /.test(l)&&l.endsWith(' '+target));
    assert.ok(i>=0&&i<takeover,target+' is not replaced as a whole');
    for(const l of lines) assert.ok(!new RegExp('(>|\\binstall -m \\S+ \\S+) '+target.replace(/[$.*]/g,'\\$&')+'$').test(l),'written in place: '+l);
  }
});
test('what the uninstaller deleted stays deleted after a power cut',()=>{
  const lines=readFileSync(new URL('../../linux/uninstall.sh',import.meta.url),'utf8').trim().split('\n');
  const gone=lines.indexOf('rm -rf "$D"'),flushed=lines.findIndex(l=>/^sync\b/.test(l));
  assert.ok(gone>0&&flushed>gone,'no flush after the deletion');
  assert.match(lines[flushed],/\|\| true$/);
});
// RPM hands %post the number of versions in its list. After an update that a
// power cut broke off, the list holds both, and the next install makes three.
test('the last step of a package runs, however many versions RPM has listed',()=>{
  const post=readFileSync(new URL('../../linux/postinstall.sh',import.meta.url),'utf8');
  const program='/usr/lib/raisesteady-guard/raisesteady-guard';
  assert.ok(post.includes('\n'+program+' package-install'));
  const dir=mkdtempSync(join(tmpdir(),'rsg-post-'));
  try {
    writeFileSync(join(dir,'guard'),'#!/bin/sh\necho "ran $*"\n');chmodSync(join(dir,'guard'),0o755);
    writeFileSync(join(dir,'post.sh'),post.replaceAll(program,join(dir,'guard')));
    const run=(...args)=>{const p=spawnSync('/bin/sh',[join(dir,'post.sh'),...args],{encoding:'utf8',env:{PATH:'/usr/bin:/bin'}});return [p.status,p.stdout];};
    for(const args of [[],['configure'],['configure','0.7.3'],['1'],['2'],['3'],['12']]) assert.deepEqual(run(...args),[0,'ran package-install\n'],args.join(' '));
    for(const args of [['abort-upgrade','0.9.0'],['abort-remove'],['abort-deconfigure'],['triggered','x'],['0']]) assert.deepEqual(run(...args),[0,''],args.join(' '));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('a package lists every folder that is only its own, so that a removal takes it along',()=>{
  // dpkg finds such folders by itself, RPM leaves them behind.
  const build=readFileSync(new URL('../../tools/build-linux.sh',import.meta.url),'utf8');
  const own=new Set([...build.matchAll(/(\/usr\/[\w/.-]*\/raisesteady-guard)\//g)].map(m=>m[1]));
  const listed=new Set([...build.matchAll(/^  - dst: (\S+)\n    type: dir$/gm)].map(m=>m[1]));
  assert.deepEqual([...own].sort(),['/usr/lib/raisesteady-guard','/usr/share/doc/raisesteady-guard']);
  assert.deepEqual([...listed].sort(),[...own].sort());
});
// dpkg and RPM refuse a package for another processor. The archive has only its
// script: the program that runs would be gone and the new one could not start.
test('an archive for another processor changes nothing',()=>{
  const dir=mkdtempSync(join(tmpdir(),'rsg-cpu-'));
  const elf=machine=>{const b=Buffer.alloc(64);b.write('\x7fELF\x02\x01\x01','latin1');b[16]=2;b[18]=machine;return b;};
  const amd64=elf(0x3e),arm64=elf(0xb7);
  try {
    mkdirSync(join(dir,'bin'));mkdirSync(join(dir,'new'));
    const stub=(p,s)=>{writeFileSync(join(dir,p),'#!/bin/sh\n'+s+'\n');chmodSync(join(dir,p),0o755);};
    stub('bin/id','echo 0');stub('bin/systemctl','exit 0');stub('bin/uname','echo "$CPU"');
    writeFileSync(join(dir,'new/install.sh'),script);
    // Everything before this script only looks. It ends the trial here.
    stub('new/preinstall.sh','echo went on; exit 1');
    const run=(cpu,program)=>{
      if(program) writeFileSync(join(dir,'new/raisesteady-guard'),program); else rmSync(join(dir,'new/raisesteady-guard'),{force:true});
      const p=spawnSync('/bin/sh',[join(dir,'new/install.sh')],{encoding:'utf8',env:{PATH:join(dir,'bin')+':/usr/bin:/bin',CPU:cpu}});
      assert.equal(p.status,1);
      return {on:p.stdout==='went on\n',err:p.stderr};
    };
    assert.ok(run('x86_64',amd64).on);
    assert.ok(run('aarch64',arm64).on);
    for(const [cpu,program,right] of [['x86_64',arm64,'linux-amd64.tar.gz'],['aarch64',amd64,'linux-arm64.tar.gz'],['x86_64',Buffer.alloc(0),'linux-amd64.tar.gz'],['aarch64',null,'linux-arm64.tar.gz']]) {
      const r=run(cpu,program);
      assert.ok(!r.on,cpu+' went on');
      assert.ok(r.err.includes('Nothing was changed')&&r.err.includes(right),r.err);
    }
    for(const cpu of ['i686','armv7l','riscv64']) {
      const r=run(cpu,amd64);
      assert.ok(!r.on,cpu+' went on');
      assert.match(r.err,/64-bit/);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
// Root runs the program in this folder. After "chown -R" on /opt it can belong
// to an ordinary account, a child's included, which could then put another
// program there, or a link that root writes through.
test('a folder that somebody else owns is root\'s again before anything is copied',()=>{
  const f=script.match(/^take\(\) \{[\s\S]*?^\}$/m);assert.ok(f,'install.sh has no take()');
  const lines=script.split('\n').filter(l=>!/^\s*#/.test(l)),taken=lines.indexOf('take "$D"');
  assert.ok(taken>0&&taken<lines.findIndex(l=>/^(\[.*&& )?place 0/.test(l)),'the folder is not taken first');
  assert.ok(taken>lines.findIndex(l=>l.includes('preinstall.sh" ||')),'something changes before the check');
  const dir=mkdtempSync(join(tmpdir(),'rsg-own-'));
  try {
    const D=join(dir,'opt');mkdirSync(join(dir,'bin'));mkdirSync(D);
    writeFileSync(join(dir,'bin','chown'),`#!/bin/sh\necho "$*" >>'${join(dir,'said')}'\n`);chmodSync(join(dir,'bin','chown'),0o755);
    writeFileSync(join(dir,'outside'),'not Guard\'s');chmodSync(join(dir,'outside'),0o666);
    writeFileSync(join(D,'raisesteady-guard'),'x');chmodSync(join(D,'raisesteady-guard'),0o777);chmodSync(D,0o777);
    for(const n of ['service','page'])symlinkSync(join(dir,'outside'),join(D,n));
    writeFileSync(join(dir,'run.sh'),`set -eu\numask 022\n${f[0]}\ntake '${D}'\n`);
    const p=spawnSync('/bin/sh',[join(dir,'run.sh')],{encoding:'utf8',env:{PATH:join(dir,'bin')+':/usr/bin:/bin'}});
    assert.equal(p.status,0,p.stderr);
    assert.equal(readFileSync(join(dir,'said'),'utf8'),`-Rh 0:0 ${D}\n`);
    assert.deepEqual([statSync(D).mode&0o777,statSync(join(D,'raisesteady-guard')).mode&0o777],[0o755,0o755]);
    assert.deepEqual(readdirSync(D),['raisesteady-guard'],'a link that root would write through is left');
    assert.deepEqual([readFileSync(join(dir,'outside'),'utf8'),statSync(join(dir,'outside')).mode&0o777],['not Guard\'s',0o666]);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('no file in that folder is written in place',()=>{
  for(const l of script.split('\n').filter(l=>!/^\s*#/.test(l)))
    assert.ok(!/> "\$D\/(?!service"|page")/.test(l),'written in place: '+l);
});
