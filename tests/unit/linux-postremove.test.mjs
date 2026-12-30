import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
// What stays on the disk once the Linux package is gone. A power cut during an
// update can leave files of the older version that no package list knows, and
// one just after a removal can bring back files the list has forgotten.
const script = readFileSync(new URL('../../linux/postremove.sh',import.meta.url),'utf8');
const OURS = ['usr/bin/raisesteady-guard','usr/lib/raisesteady-guard/raisesteady-guard','usr/lib/raisesteady-guard/raisesteady-guard.xpi'];
const OTHERS = ['usr/local/bin/raisesteady-guard','opt/raisesteady-guard/raisesteady-guard','usr/bin/raisesteady-guardian'];

function after(arg,files) {
  const root = mkdtempSync(join(tmpdir(),'rsg-post-'));
  try {
    const src = script.replace(/^ROOT=$/m,`ROOT='${root}'`);
    // Never let a script that deletes run against the real computer.
    if (/\brm\b/.test(script)) assert.ok(src.includes(`ROOT='${root}'`));
    for (const f of files) { mkdirSync(join(root,dirname(f)),{recursive:true}); writeFileSync(join(root,f),'x'); }
    mkdirSync(join(root,'bin'));
    writeFileSync(join(root,'bin/systemctl'),`#!/bin/sh\necho "$@" >>'${root}/calls'\n`,{mode:0o755});
    // The stand-in notes what is still there when the disk is asked to keep it.
    writeFileSync(join(root,'bin/sync'),`#!/bin/sh\nn=0; for f in ${OURS.map(f=>`'${root}/${f}'`).join(' ')}; do [ ! -e "$f" ] || n=$((n+1)); done\necho "sync $n $*" | sed "s#${root}##g" >>'${root}/calls'\n`,{mode:0o755});
    writeFileSync(join(root,'post.sh'),src);
    const p = spawnSync('/bin/sh',[join(root,'post.sh'),arg],{encoding:'utf8',env:{PATH:join(root,'bin')+':/usr/bin:/bin'}});
    assert.equal(p.status,0,p.stderr);
    return {left:files.filter(f=>existsSync(join(root,f))),folder:existsSync(join(root,'usr/lib/raisesteady-guard')),calls:readFileSync(join(root,'calls'),'utf8').trim().split('\n')};
  } finally { rmSync(root,{recursive:true,force:true}); }
}

for (const arg of ['remove','purge','0']) test(`after the last version is gone (${arg}) nothing of the package stays`,()=>{
  assert.deepEqual(after(arg,[...OURS,...OTHERS]),{left:OTHERS,folder:false,calls:['daemon-reload','sync 0 -f /usr /etc']});
});
for (const arg of ['1','upgrade','abort-install','abort-upgrade','failed-upgrade','disappear']) test(`while a version stays (${arg}) its files stay and are on the disk`,()=>{
  const r = after(arg,[...OURS,...OTHERS]);
  assert.deepEqual(r.left,[...OURS,...OTHERS]);
  assert.deepEqual(r.calls,['daemon-reload','sync 3 -f /usr /etc']);
});
test('a file of somebody else keeps the folder',()=>{
  const own = 'usr/lib/raisesteady-guard/notes.txt';
  const r = after('remove',[...OURS,own]);
  assert.deepEqual(r.left,[own]);
  assert.equal(r.folder,true);
});
