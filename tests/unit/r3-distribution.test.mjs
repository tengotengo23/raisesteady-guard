import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=path=>readFileSync(new URL('../../'+path, import.meta.url),'utf8');
test('0.9.0 cannot be offered to legacy installs via the shared feed',()=>{
  // Execute only option parsing. No release client, signing functions or file access.
  const source=read('tools/sign-update.mjs');
  const start=source.indexOf('const args =');
  const end=source.indexOf('const gh =');
  assert.ok(start>=0&&end>start);
  for(const [version,exit] of [['v0.9.0',1],['v0.7.3',0]]) {
    let result=0;
    runInNewContext(source.slice(start,end),{
      process:{argv:['node','fixture',version],exit:code=>{result=code}},
      console:{error(){}},homedir:()=>'',join:()=>'',
    },{timeout:1000});
    assert.equal(result,exit);
  }
});
test('the 0.9.0 tag cannot publish the combined assets and instructions respect Windows warnings',()=>{
  const workflow=read('.github/workflows/release.yml');
  const publication=workflow.split('\n  publish:')[1];
  assert.ok(publication.includes('name: Publish the release'));
  assert.match(publication.split('name: Publish the release')[0],/if: .+v0\.9\.0[\s\S]+exit 1/);
  for(const text of [workflow,read('README.md')])assert.doesNotMatch(text,/run anyway/i);
});
