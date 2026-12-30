import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../..', import.meta.url));
const read = name => readFileSync(root+'/'+name,'utf8');
test('a stale Firefox build is refused before native packaging', () => {
  for (const [file, packaging] of [['build-linux.sh','cfg="$OUT/nfpm-'],['build-installer.sh','"$MAKENSIS" -V']]) {
    const script=read('tools/'+file);
    const lastCopy=script.lastIndexOf('cp "$ROOT/signed/');
    const gate=script.indexOf('check-bundle.py');
    assert.ok(lastCopy>0 && gate>lastCopy && gate<script.indexOf(packaging),file);
  }
  // Use an in-memory fixture so a source-only checkout can run the tests.
  const result=spawnSync(process.platform==='win32'?'python':'python3',['-IBS','-c',`
import io, json, pathlib, runpy, zipfile
check=runpy.run_path('tools/check-bundle.py')['check']
cfg=lambda f: json.loads(pathlib.Path(f).read_bytes())
version=cfg('ext/manifest.json')['version']
identity=cfg('shared/ext-ids.json')['firefox']['id']
def fixture(v, key, metadata):
    buf=io.BytesIO()
    with zipfile.ZipFile(buf,'w') as archive:
        archive.writestr('manifest.json',json.dumps(dict(version=v,browser_specific_settings=dict(gecko=dict(id=key)))))
        if metadata:
            for name in ('sf','rsa'): archive.writestr('META-INF/mozilla.'+name,'synthetic identity check only')
    return buf
check(fixture(version,identity,True),version)
for v,key,meta,expected in [('0.0.0',identity,True,'version mismatch'),(version,'other',True,'ID'),(version,identity,False,'metadata')]:
    try:check(fixture(v,key,meta),version)
    except ValueError as e:assert expected in str(e)
    else:raise AssertionError(expected)
`],{cwd:root,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});
