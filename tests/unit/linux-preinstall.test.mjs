import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
// What the Linux package looks at before it replaces an older version. Every
// file is made up; the layouts are the ones Guard 0.7.3 writes.
const read = f => readFileSync(new URL('../../'+f,import.meta.url),'utf8');
const script = () => read('linux/preinstall.sh');
const FILE = 'etc/firefox/policies/policies.json';
const RECORD = 'var/lib/raisesteady-guard/policy-image.json';
const go = x => JSON.stringify(x,null,2)+'\n';           // Go's MarshalIndent
const sum = s => createHash('sha256').update(s).digest('hex');
const guard = {BlockAboutConfig:true,DisablePrivateBrowsing:true,
  ExtensionSettings:{'guard@raisesteady.com':{installation_mode:'force_installed'}}};
const names = Object.keys(guard);

function computer({policies=guard,top={},ours=names,theirs,file,record,dirs=['etc/chromium/policies'],extra={}}={}) {
  const text = file ?? go({...top,policies});
  const r = record ?? go({keys:{'HKLM\\x':{a:{Kind:1,S:'"ours": {',D:0}}},
    written:{'etc/chromium/policies/managed/raisesteady-guard.json':sum('x'),[FILE]:sum(go({...top,policies}))},
    ours:{[FILE]:ours},...(theirs?{theirs:{[FILE]:theirs}}:{}),dirs});
  return {...(text===null?{}:{[FILE]:text}),...(r===null?{}:{[RECORD]:r}),...extra};
}
const AUTO='0::/system.slice/raisesteady-guard-update-1767052800.service\n';
const PERSON='0::/user.slice/user-1000.slice/session-3.scope\n';

function run(files,cgroup,{args=['upgrade','0.7.3-1'],edit=s=>s}={}) {
  const root=mkdtempSync(join(tmpdir(),'rsg-pre-'));
  try {
    for(const [f,b] of Object.entries({...files,'proc/cgroup':cgroup})){mkdirSync(join(root,dirname(f)),{recursive:true});writeFileSync(join(root,f),b);}
    const src=edit(script()).replace(/^ROOT=$/m,`ROOT='${root}'`).replace(/^CGROUP=.*$/m,`CGROUP='${root}/proc/cgroup'`);
    assert.ok(src.includes(`ROOT='${root}'`)&&src.includes(`CGROUP='${root}/`));
    writeFileSync(join(root,'pre.sh'),src);
    const look=()=>readdirSync(root,{recursive:true}).sort().map(f=>{const s=statSync(join(root,f));return f+' '+s.mode+' '+(s.isFile()?sum(readFileSync(join(root,f),'latin1')):'');}).join('\n');
    const before=look();
    const p=spawnSync('/bin/sh',[join(root,'pre.sh'),...args],{encoding:'utf8'});
    assert.equal(look(),before,'the check changed a file');
    return {code:p.status,out:p.stdout+p.stderr};
  } finally { rmSync(root,{recursive:true,force:true}); }
}
const passes=(files,opt)=>{for(const g of [AUTO,PERSON])assert.deepEqual(run(files,g,opt),{code:0,out:''});};
const stop=s=>s.replace(/^HOLD=no$/m,'HOLD=yes');
// Both ways a release can choose: as it is delivered, the update goes on and says what is lost. With the stop on, only a
// person who was told goes on.
function holds(files,opt) {
  const free=run(files,AUTO,opt);
  assert.equal(free.code,0,'the update goes on by itself');
  assert.ok(free.out.includes('/'+FILE)&&/parent page/.test(free.out)&&!/Nothing was changed|keeps protecting/.test(free.out),free.out);
  const auto=run(files,AUTO,{...opt,edit:stop}),person=run(files,PERSON,{...opt,edit:stop});
  assert.equal(auto.code,1,'an update nobody watches must stop');
  assert.equal(person.code,0,'a person who was told goes on');
  for(const r of [auto,person]) assert.ok(r.out.includes('/'+FILE)&&/backup/.test(r.out),r.out);
  assert.match(auto.out,/keeps protecting/);
  assert.ok(!auto.out.includes('DisablePocket'),'a name from the family\'s file is in the message');
  return auto.out;
}

test('a new computer and one with only Guard\'s settings are updated without a word',()=>{
  passes({});
  passes(computer());
  passes(computer({file:null}));
  for(const args of [['install'],['install','0.7.3-1'],['2'],['1'],[]]) passes(computer(),{args});
});
test('settings of another program stop an update that nobody watches',()=>{
  holds(computer({policies:{...guard,DisablePocket:true}}));
  holds(computer({top:{note:'x'}}));
  holds(computer({theirs:{BlockAboutConfig:true}}));
});
test('what cannot be told counts as another program\'s settings',()=>{
  holds(computer({file:go({policies:guard}).replace('true','false')}));   // edited since
  holds(computer({file:'{"policies":{"BlockAboutConfig":true}}'}));       // another layout
  holds({...computer(),[RECORD]:'{"keys":{},"written":{},"ours":{"x":[]}}'});
  holds({...computer(),[RECORD]:'{\n  "keys": {'});
});
test('a version that keeps the original is updated without a word',()=>{
  const other=computer({policies:{...guard,DisablePocket:true}});
  passes({...other,[RECORD]:other[RECORD].replace('\n}\n',',\n  "shared": {\n    "'+FILE+'": {}\n  }\n}\n')});
  passes({...other,[RECORD]:'damaged',[RECORD+'.copy']:'{}'});
});
// 0.7.3 kept the text of a file that Firefox could not read, but not its owner
// and permissions, so an exact original is lost here too.
test('a file 0.7.3 set aside holds the update, and the message says what is lost',()=>{
  const out=holds(computer({extra:{[FILE+'.broken']:'{bad file\n'}}));
  assert.ok(out.includes('/'+FILE+'.broken'),'the message does not name the copy');
  assert.match(out,/not its owner, permissions/);
  assert.doesNotMatch(out,/settings of another program/,'there are none in this file');
  holds(computer({extra:{[FILE+'.broken']:'{"policies":{"DisablePocket":true,"ExtensionSettings":{"guard@raisesteady.com":{}}'}}));
  holds(computer({extra:{[FILE+'.broken']:''}}));
});
test('a copy that came later, in a folder Guard made, holds nothing up',()=>{
  passes(computer({dirs:['etc/firefox/policies','etc/firefox'],extra:{[FILE+'.broken']:'{bad file\n'}}));
});
test('the message gives an administrator one command for a backup and one for the copy',()=>{
  const backup=holds(computer({policies:{...guard,DisablePocket:true}}));
  assert.match(backup,new RegExp('sudo cp -a BACKUP /'+FILE.replaceAll('.','\\.')+'$','m'));
  assert.ok(!backup.includes('.broken'));
  const copy=holds(computer({extra:{[FILE+'.broken']:'{bad file\n'}}));
  assert.match(copy,new RegExp('sudo mv /'+FILE.replaceAll('.','\\.')+'\\.broken /'+FILE.replaceAll('.','\\.')+'$','m'));
});
// Fedora refused 0.7.3 every change after the installation, but its record says
// that the changes were made: first "the DNS lock is gone", then, with the
// filter on again, "the lock is somebody else's".
const lock={DNSOverHTTPS:{Enabled:true,Fallback:false,Locked:true,ProviderURL:'https://family.adguard-dns.com/dns-query'}};
const refused=[{ours:[...names,'DisableDeveloperTools']},{ours:[...names,'DNSOverHTTPS','DisableDeveloperTools'],theirs:lock}];
const made=['etc/firefox/policies','etc/firefox'];
test('Guard\'s own DNS lock is no other program where Guard\'s file started empty',()=>{
  for(const r of refused) {
    passes(computer({policies:{...guard,...lock},dirs:made,...r}));
    // Beside a copy that 0.7.3 set aside it is Guard's too; the update stops for the copy alone.
    assert.doesNotMatch(holds(computer({policies:{...guard,...lock},...r,extra:{[FILE+'.broken']:'{bad file\n'}})),/settings of another program/);
  }
});
test('a DNS lock stops the update where it can be somebody else\'s',()=>{
  const school={DNSOverHTTPS:{...lock.DNSOverHTTPS,ProviderURL:'https://dns.school.example/q'}};
  for(const r of refused) {
    holds(computer({policies:{...guard,...lock},...r}));                                         // the folder was there before Guard
    holds(computer({policies:{...guard,...lock,DisablePocket:true},dirs:made,...r}));            // others have settings here
    holds(computer({file:go({policies:{...guard,...lock}})+' ',dirs:made,...r}));                // edited since
  }
  holds(computer({policies:{...guard,...school},dirs:made}));
  holds(computer({policies:{...guard,...lock},ours:[...names,'DNSOverHTTPS'],theirs:school,dirs:made}));
  holds(computer({policies:{...guard,...lock},ours:[...names,'DNSOverHTTPS'],theirs:{...lock,Homepage:{URL:'https://example.org'}},dirs:made}));
});
test('the DNS lock the check knows is the one Guard writes',()=>{
  const url=read('agent/internal/core/core.go').match(/DoHTemplate\s*=\s*"([^"]+)"/)[1];
  assert.equal(lock.DNSOverHTTPS.ProviderURL,url);
  assert.equal(script().match(/^DNS='(.*)'$/m)?.[1],'"DNSOverHTTPS": '+go(lock.DNSOverHTTPS).split('\n').map(l=>l.trim()).join(''));
});
test('another Firefox folder of the record is looked at too',()=>{
  const esr='etc/firefox-esr/policies/policies.json',text=go({policies:{...guard,DisablePocket:true}});
  const f=computer({record:go({written:{[FILE]:sum(go({policies:guard})),[esr]:sum(text)},ours:{[esr]:names,[FILE]:names}}),extra:{[esr]:text}});
  const r=run(f,AUTO,{edit:stop});
  assert.equal(r.code,1);assert.ok(r.out.includes('/'+esr)&&!r.out.includes('/'+FILE));
});
test('a release can switch the stop on in one place; this one updates everybody, and the message stays',()=>{
  const f=computer({policies:{...guard,DisablePocket:true}});
  assert.equal(script().match(/^HOLD=no$/mg)?.length,1);
  const r=run(f,AUTO);
  assert.equal(r.code,0);assert.ok(r.out.includes('/'+FILE));
  assert.equal(run(f,AUTO,{edit:stop}).code,1);
});
test('undoing a failed package step is never stopped',()=>{
  for(const a of ['abort-install','abort-upgrade']) passes(computer({policies:{...guard,DisablePocket:true}}),{args:[a,'0.9.0-1']});
});
test('the add-on name is the one Guard uses',()=>{
  const id=read('agent/internal/core/core.go').match(/PlaceholderFirefoxID\s*=\s*"([^"]+)"/)[1];
  assert.ok(script().includes("ADDON='"+id+"'"));
});
test('deb, rpm and archive all run the check before they change anything',()=>{
  const build=read('tools/build-linux.sh');
  assert.match(build,/^scripts:\n  preinstall: \$ROOT\/linux\/preinstall\.sh$/m);
  assert.match(build,/cp "\$ROOT\/linux\/install\.sh" "\$ROOT\/linux\/preinstall\.sh"/);
  const install=read('linux/install.sh');
  const check=install.indexOf('"$HERE/preinstall.sh"');
  assert.ok(check>0&&check<install.indexOf('install -d'),'the archive must look before its first change');
});
