import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const read=path=>readFileSync(new URL('../../'+path, import.meta.url),'utf8');
// Until 31 December 2026 the tools refused the number 0.9.0 itself. Now they refuse every version
// whose evidence is missing; release-gate.test.mjs takes away one proof after the other.
test('0.9.0 cannot be offered to legacy installs via the shared feed without its evidence',()=>{
  const dir=mkdtempSync(join(tmpdir(),'guard-dist-'));
  try {
    // GitHub and the stores do not answer. Every call is written down.
    for(const name of ['gh','curl','git','python3'])writeFileSync(join(dir,name),`#!/bin/sh\necho "${name} $*" >> "${dir}/calls"\nexit 1\n`,{mode:0o755});
    for(const version of ['v0.9.0','v0.7.3'])for(const mode of [['--dry-run'],[],['--publish']]) {
      let result=0,said='';
      try{execFileSync(process.execPath,[fileURLToPath(new URL('../../tools/sign-update.mjs',import.meta.url)),version,'--key',join(dir,'no-key'),...mode],
        {encoding:'utf8',stdio:'pipe',env:{...process.env,PATH:`${dir}:/usr/bin:/bin`}})}catch(e){result=e.status;said=e.stderr;}
      assert.equal(result,1);
      assert.match(said,/is refused:/);
    }
    assert.doesNotMatch(readFileSync(join(dir,'calls'),'utf8'),/gh release (upload|edit|create|delete)/);
  } finally {rmSync(dir,{recursive:true,force:true})}
});
test('a tag cannot publish the combined assets and instructions respect Windows warnings',()=>{
  const workflow=read('.github/workflows/release.yml');
  const draft=workflow.split('\n  draft:')[1];
  assert.match(draft.split('\n').slice(0,2).join('\n'),/needs: \[windows, extension, linux, android, upgrade\]/);
  assert.doesNotMatch(draft,/^ {4}if:|always\(\)|continue-on-error/m);
  // The only words to GitHub's releases: is there one already, and a draft of the existing tag.
  const words=workflow.split('\n').filter(l=>!l.trim().startsWith('#')&&/gh (release|api)/.test(l)).map(l=>l.trim());
  assert.equal(words.length,2);
  assert.match(words[0],/^if gh release view "\$TAG" /);
  assert.match(words[1],/^gh release create "\$TAG" --draft --verify-tag /);
  assert.doesNotMatch(workflow,/--latest|--clobber|draft=false/);
  // Only that one job may write, and the upgrade tests get this tag.
  assert.equal(workflow.match(/contents: write/g).length,1);
  assert.match(draft,/contents: write/);
  assert.match(workflow,/\n {2}upgrade:\n {4}needs: \[windows, linux\]\n {4}uses: \.\/\.github\/workflows\/upgrade\.yml\n {4}with:\n {6}tag: \$\{\{ inputs\.tag \|\| github\.ref_name \}\}\n/);
  for(const text of [workflow,read('README.md')])assert.doesNotMatch(text,/run anyway/i);
});
