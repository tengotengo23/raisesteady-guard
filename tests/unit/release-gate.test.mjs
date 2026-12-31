// P2-470: a release reaches installed copies only with all of its evidence. First the rules on their
// own, one missing proof at a time; then the real tools against a stand-in for GitHub and the stores.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { ANDROID_SIGNER, JOBS, LARGEST, LINUX, OLDER, SYSTEMS, newer, options, refusals, routes, zips } from '../../tools/release-check.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const TAG = 'v0.9.0', V = '0.9.0', SHA = 'a'.repeat(40);
const FILES = [...Object.values(routes(V)), ...zips(V)];
const hash = (b) => createHash('sha256').update(b).digest('hex');

// ---- The rules ----

function good() {
  const files = () => Object.fromEntries(FILES.map((n) => [n, { sha256: hash(n), size: 1000 }]));
  const program = () => ({ commit: SHA, unchanged: true });
  const app = () => ({ sha256: 'b'.repeat(64), versionCode: 1001000, cert_sha256: ANDROID_SIGNER });
  return {
    tag: TAG, commit: SHA, head: SHA, changed: '', main: 'identical', unread: {},
    run: { databaseId: 7, event: 'push', headBranch: TAG, headSha: SHA, status: 'completed', conclusion: 'success', jobs: Object.fromEntries(JOBS.map((j) => [j, 'success'])) },
    programs: Object.fromEntries(LINUX.map((kind) => [kind, program()])),
    built: files(), sums: Object.fromEntries(FILES.map((n) => [n, hash(n)])),
    release: { count: 1, draft: true, prerelease: false, assets: { ...files(), 'SHA256SUMS.txt': { sha256: hash('sums'), size: 900 } } },
    stores: true, live: { signed: true, version: '0.7.3', android: app() }, android: app(),
  };
}

test('a release with all of its evidence is accepted, also on main’s way or started by hand', () => {
  assert.deepEqual(refusals(good()), []);
  const later = good();
  later.main = 'behind';
  Object.assign(later.run, { event: 'workflow_dispatch', headBranch: 'main', headSha: 'd'.repeat(40) });
  later.android.versionCode++; later.android.sha256 = 'e'.repeat(64);
  assert.deepEqual(refusals(later), []);
});

// A release run that has the Android key builds, tests and attaches the app too.
const APP = 'raisesteady-guard-android-1.2.0.apk';
function withApp(f) {
  const app = { sha256: hash('app'), size: 9 };
  f.built[APP] = { ...app };
  f.sums[APP] = app.sha256;
  Object.assign(f.release.assets, { [APP]: { ...app }, [`${APP}.sha256`]: { sha256: hash(`${app.sha256}  ${APP}\n`), size: 99 } });
  return f;
}
test('a new Android app is accepted only as the release run built it', () => {
  assert.deepEqual(refusals(withApp(good())), []);
  for (const [spoil, reason] of [
    [(f) => { delete f.built[APP]; }, /1\.2\.0\.apk is not the file that the release run built/],
    [(f) => { f.release.assets[APP].sha256 = hash('other'); }, /1\.2\.0\.apk is not the file that the release run built/],
    [(f) => { delete f.release.assets[APP]; delete f.release.assets[`${APP}.sha256`]; }, /1\.2\.0\.apk is not the file that the release run built/],
    [(f) => { delete f.sums[APP]; }, /1\.2\.0\.apk is not in SHA256SUMS/],
    [(f) => { f.release.assets[`${APP}.sha256`].sha256 = hash('other'); }, /apk\.sha256 does not name this Android app/],
    [(f) => { delete f.release.assets[`${APP}.sha256`]; }, /apk\.sha256 does not name this Android app/],
  ]) {
    const f = withApp(good());
    spoil(f);
    assert.ok(refusals(f).some((why) => reason.test(why)), `${reason}: ${refusals(f)}`);
  }
});

test('nothing known is refused, and so is every fact that is missing alone', () => {
  assert.ok(refusals({}).length > 40);
  assert.ok(refusals({ tag: TAG }).length > 40);
  for (const fact of Object.keys(good()).filter((k) => k !== 'unread')) {
    const f = good();
    delete f[fact];
    assert.notDeepEqual(refusals(f), [], fact);
  }
});

const setup = 'RaiseSteadyGuardSetup.exe', deb = `raisesteady-guard_${V}-1_amd64.deb`;
const WRONG = {
  'a fact that could not be read': [(f) => { f.unread.stores = 'no answer'; }, /could not read stores: no answer/],
  'another kind of tag': [(f) => { f.tag = 'demo-0.9.0-1'; }, /does not look like/],
  'a tag that is not public': [(f) => { for (const x of [f, ...Object.values(f.programs)]) x.commit = undefined; f.head = f.run.headSha = undefined; }, /does not have this tag/],
  'a checkout of something else': [(f) => { f.head = 'd'.repeat(40); }, /not exactly the tagged source/],
  'a changed checkout': [(f) => { f.changed = ' M ext/manifest.json'; }, /not exactly the tagged source/],
  'a source that is not on main': [(f) => { f.main = 'ahead'; }, /not on main/],
  'a run that failed': [(f) => { f.run.conclusion = 'failure'; }, /no release run has succeeded/],
  'a run of another tag': [(f) => { f.run.headBranch = 'v0.7.3'; }, /did not start from this tag/],
  'a run of another commit': [(f) => { f.run.headSha = 'd'.repeat(40); }, /did not start from this tag/],
  'a run by hand from another branch': [(f) => { Object.assign(f.run, { event: 'workflow_dispatch', headBranch: 'verify/x' }); }, /did not start from this tag/],
  'a program from another source': [(f) => { f.programs['linux-arm64-tar'].commit = 'd'.repeat(40); }, /arm64\.tar\.gz does not name the tagged source/],
  'a program from a changed source': [(f) => { f.programs['linux-amd64-tar'].unchanged = false; }, /amd64\.tar\.gz does not name the tagged source/],
  'a package from another source': [(f) => { f.programs['linux-amd64-deb'].commit = 'd'.repeat(40); }, /amd64\.deb does not name the tagged source/],
  'a package that could not be read': [(f) => { delete f.programs['linux-arm64-rpm']; }, /aarch64\.rpm does not name the tagged source/],
  'a public release': [(f) => { f.release.draft = false; }, /not a draft/],
  'a pre-release': [(f) => { f.release.prerelease = true; }, /pre-release/],
  'two drafts': [(f) => { f.release.count = 2; }, /not exactly one release/],
  'a changed file': [(f) => { f.release.assets[deb].sha256 = 'd'.repeat(64); f.sums[deb] = 'd'.repeat(64); }, /amd64\.deb is not the file that the release run built/],
  'a missing file': [(f) => { delete f.release.assets[setup]; }, /Setup\.exe is not the file/],
  'a checksum list for other files': [(f) => { f.sums[setup] = 'd'.repeat(64); }, /Setup\.exe is not in SHA256SUMS/],
  'a file that installed copies refuse': [(f) => { f.release.assets[deb].size = f.built[deb].size = LARGEST + 1; }, /larger than installed copies accept/],
  'an unknown file': [(f) => { f.release.assets['extra.exe'] = { sha256: 'd'.repeat(64), size: 1 }; }, /nothing explains: extra\.exe/],
  'two Android apps': [(f) => { for (const n of ['1.1.0', '1.2.0']) for (const e of ['', '.sha256']) f.release.assets[`raisesteady-guard-android-${n}.apk${e}`] = { sha256: 'd'.repeat(64), size: 1 }; }, /more than one Android app/],
  'stores with another version': [(f) => { f.stores = false; }, /stores do not serve/],
  'an unsigned public feed': [(f) => { f.live.signed = false; }, /no valid signature/],
  'the version offered now': [(f) => { f.live.version = V; }, /not newer/],
  'a newer version offered now': [(f) => { f.live.version = '0.10.0'; }, /not newer/],
  'no Android app': [(f) => { f.android = undefined; delete f.live.android; }, /no Android app for the feed/],
  'another Android signer': [(f) => { f.android.cert_sha256 = 'd'.repeat(64); }, /another signer/],
  'another Android signer where none is known': [(f) => { delete f.live.android; f.android.cert_sha256 = 'd'.repeat(64); }, /another signer/],
  'a stranger’s Android app that is already offered': [(f) => { f.live.android.cert_sha256 = f.android.cert_sha256 = 'd'.repeat(64); }, /another signer/],
  'an older Android app': [(f) => { f.android.versionCode--; }, /older than/],
  'the same Android version with another content': [(f) => { f.android.sha256 = 'd'.repeat(64); }, /another content/],
};
for (const job of JOBS) WRONG[`no success for ${job}`] = [(f) => { f.run.jobs[job] = 'skipped'; }, new RegExp(`no success for: ${job}$`)];
test('each single gap is refused, with its reason', () => {
  for (const [name, [spoil, reason]] of Object.entries(WRONG)) {
    const f = good();
    spoil(f);
    assert.ok(refusals(f).some((why) => reason.test(why)), `${name}: ${refusals(f)}`);
  }
});

test('versions and options are read strictly', () => {
  assert.ok(newer('0.9.0', '0.7.3') && newer('0.10.0', '0.9.9') && newer('1.0.0', '0.9.9'));
  for (const [a, b] of [['0.7.3', '0.7.3'], ['0.7.3', '0.9.0'], ['0.9.0', undefined], ['0.9.0-1', '0.7.3'], ['', '0.7.3']]) assert.equal(newer(a, b), false);
  assert.deepEqual(options([TAG, '--run', '7']), { repo: 'tengotengo23/raisesteady-guard', tag: TAG, run: '7' });
  for (const argv of [[], ['0.9.0'], [TAG, TAG], [TAG, '--force'], [TAG, '--run'], [TAG, '--run', '--repo'], [TAG, '--key', 'x']]) assert.equal(options(argv), null, argv.join(' '));
});

test('the check asks for exactly the jobs that the workflows run', () => {
  const jobs = (p) => [...read(p).split('\njobs:\n')[1].matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1]);
  assert.deepEqual(jobs('.github/workflows/release.yml').sort(), [...JOBS.filter((j) => !j.includes('/')), 'upgrade'].sort());
  const upgrade = read('.github/workflows/upgrade.yml');
  const linux = [...upgrade.matchAll(/^ +- \{ name: ([^,]+), on: /gm)].map((m) => m[1]);
  const windows = [...upgrade.matchAll(/^ {8}on: \[(.+)\]$/gm)].map((m) => m[1].split(', '));
  assert.equal(windows.length, 2);
  assert.match(upgrade, /\n {4}name: sign-in \$\{\{ matrix\.on \}\}\n/);
  const older = [...upgrade.matchAll(/^ {8}from: (\[.+\])$/gm)].map((m) => JSON.parse(m[1]));
  assert.deepEqual(older, [OLDER, OLDER]);
  assert.match(upgrade, /\n {4}name: from \$\{\{ matrix\.from \}\}\n/);
  assert.match(upgrade, /\n {4}name: windows from \$\{\{ matrix\.from \}\}\n/);
  // Four published files of each older version, pinned.
  const pinned = read('tests/upgrade/published.sha256').trimEnd().split('\n').map((l) => l.match(/^[0-9a-f]{64} {2}v([^/]+)\/\S+$/)[1]);
  assert.deepEqual(pinned, OLDER.flatMap((v) => [v, v, v, v]));
  assert.deepEqual([...linux, ...windows[0], ...windows[1].map((w) => `sign-in ${w}`), ...OLDER.map((v) => `from ${v}`), ...OLDER.map((v) => `windows from ${v}`)].sort(), [...SYSTEMS].sort());
});

// ---- The real tools, with a stand-in for GitHub, the stores and Android's certificate tool ----

const STAND_IN = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const W = process.env.WORLD, me = path.basename(process.argv[1]), a = process.argv.slice(2);
const at = (...p) => path.join(W, ...p), state = JSON.parse(fs.readFileSync(at('state.json')));
const out = (x) => process.stdout.write(typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x));
const no = (why) => { process.stderr.write(why + '\\n'); process.exit(1); };
const after = (o) => a[a.indexOf(o) + 1], copy = (from, to) => fs.cpSync(from, to, { recursive: true });
fs.appendFileSync(at('calls.log'), me + ' ' + a.join(' ') + '\\n');
if (me === 'apksigner') out('Signer #1 certificate SHA-256 digest: ' + state.cert + '\\n');
else if (me === 'curl') {
  const url = a.at(-1), feed = url.match(/releases\\/latest\\/download\\/(.+)$/);
  const file = feed ? at('releases', state.latest, feed[1]) : url.includes('addons.mozilla.org') ? at('store.xpi') : at('store.crx');
  fs.existsSync(file) ? out(fs.readFileSync(file)) : no('404');
} else {
  const what = a.slice(0, 2).join(' '), tag = a[2], dir = at('releases', String(tag)), r = state.releases[tag];
  if (what.startsWith('api ')) out(what.includes('/commits/tags/') ? state.commit : what.includes('/compare/main...') ? state.main : no('404'));
  else if (what === 'run list') out(state.runs);
  else if (what === 'run view') out({ jobs: state.jobs });
  else if (what === 'run download') copy(at('run'), after('-D'));
  else if (what === 'release list') out(Object.entries(state.releases).map(([tagName, x]) => ({ tagName, ...x })));
  else if (!r) no('release not found');
  else if (what === 'release view') out({ ...r, assets: fs.readdirSync(dir).map((name) => ({ name })) });
  else if (what === 'release download') a.includes('-p') ? copy(path.join(dir, after('-p')), path.join(after('-D'), after('-p'))) : copy(dir, after('-D'));
  else if (what === 'release upload') for (const f of a.slice(5)) fs.copyFileSync(f, path.join(dir, path.basename(f)), fs.constants.COPYFILE_EXCL);
  else if (what === 'release edit' && a.slice(5).join() === '--verify-tag,--draft=false,--latest') {
    r.isDraft = false; state.latest = tag;
    fs.writeFileSync(at('state.json'), JSON.stringify(state));
  } else no('unexpected: ' + a.join(' '));
}
`;
const ZIPS = `
import io, json, sys, zipfile
at, v, chrome = sys.argv[1:]
def pack(name, manifest, more, head=b''):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w') as z:
        z.writestr('manifest.json', json.dumps(manifest)); z.writestr('page.js', 'ok')
        for n in more: z.writestr(n, 'x')
    open(f'{at}/{name}', 'wb').write(head + b.getvalue())
m = {'version': v, 'browser_specific_settings': {'gecko': {'id': 'guard@example.test'}}}
pack(f'raisesteady-guard-{v}-firefox.zip', m, []); pack('store.xpi', m, ['META-INF/a'])
pack(f'raisesteady-guard-{v}-chromium.zip', {'version': v}, [])
pack('store.crx', {'version': v, 'update_url': chrome}, ['_metadata/a'], b'Cr24' + bytes(20))
`;
const base = mkdtempSync(join(tmpdir(), 'guard-gate-'));
test.after(() => rmSync(base, { recursive: true, force: true }));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const stranger = generateKeyPairSync('ed25519').privateKey;
const pem = (k) => k.export({ type: 'pkcs8', format: 'pem' });
const feed = (body, key = privateKey) => [body, sign(null, Buffer.from(body), key).toString('base64') + '\n'];

// The outside of a real package, with nothing but the stand-in for the program in it.
function pack(name, program) {
  const z = gzipSync(program), entry = (n, b) => Buffer.concat([Buffer.from(n.padEnd(16) + '0'.padEnd(32) + String(b.length).padEnd(10) + '`\n', 'latin1'), b, Buffer.alloc(b.length % 2, '\n')]);
  const header = (entries, bytes) => { const h = Buffer.alloc(16 + 16 * entries + bytes); h.writeUInt32BE(0x8eade801); h.writeUInt32BE(entries, 8); h.writeUInt32BE(bytes, 12); return h; };
  if (name.endsWith('.tar.gz')) return z;
  if (name.endsWith('.deb')) return Buffer.concat([Buffer.from('!<arch>\n'), entry('debian-binary', Buffer.from('2.0\n')), entry('control.tar.gz', Buffer.from('odd')), entry('data.tar.gz', z)]);
  if (name.endsWith('.rpm')) return Buffer.concat([Buffer.alloc(96), header(1, 5), Buffer.alloc(3), header(2, 7), z]);
  return Buffer.from(program);
}
function write(file, body) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); return file; }
// A small tagged repository with the real tools, and a world in which its release has all evidence.
const first = join(base, 'first');
{
  const repo = join(first, 'repo'), world = join(first, 'world'), git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
  for (const t of ['release-check.mjs', 'program-source.mjs', 'sign-update.mjs', 'check-store-payloads.py']) write(join(repo, 'tools', t), read(`tools/${t}`));
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  write(join(repo, 'agent/internal/update/update.go'), `var publicKey   = mustKey("${raw}")\n`);
  write(join(repo, 'ext/manifest.json'), JSON.stringify({ version: V }));
  write(join(repo, 'shared/ext-ids.json'), JSON.stringify({ firefox: { id: 'guard@example.test', amoSlug: 'guard' }, chromium: { chromeStoreId: 'x' } }));
  mkdirSync(join(world, 'run'), { recursive: true });
  execFileSync('python3', ['-I', '-c', ZIPS, world, V, 'https://clients2.google.com/service/update2/crx']);
  cpSync(join(world, 'store.xpi'), write(join(repo, 'signed/raisesteady-guard-firefox.xpi'), ''));
  git('init', '-q'); git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'release'); git('tag', TAG);
  const commit = git('rev-parse', 'HEAD'), draft = join(world, 'releases', TAG);
  for (const name of FILES) {
    const program = `\0program ${name}\nbuild\tvcs.revision=${commit}\nbuild\tvcs.modified=false\n`;
    const body = name.endsWith('.zip') ? readFileSync(join(world, name)) : pack(name, program);
    write(join(draft, name), body);
    write(join(world, 'run', name.endsWith('.zip') ? 'extension-files' : name.endsWith('.exe') ? 'windows-files' : 'linux-files', name), body);
  }
  write(join(draft, 'SHA256SUMS.txt'), FILES.map((n) => `${hash(readFileSync(join(draft, n)))}  ${n}\n`).join(''));
  const apk = 'raisesteady-guard-android-1.1.0.apk', cert = ANDROID_SIGNER;
  write(join(world, 'releases/v0.5.0', apk), 'app');
  const offered = JSON.stringify({ v: 1, version: '0.7.3', files: {}, android: { versionCode: 1001000, sha256: hash('app'), cert_sha256: cert } });
  feed(offered).forEach((b, i) => write(join(world, 'releases/v0.7.3', ['update.json', 'update.json.sig'][i]), b));
  write(join(world, 'state.json'), JSON.stringify({
    commit, main: 'identical', cert, latest: 'v0.7.3',
    releases: { [TAG]: { isDraft: true, isPrerelease: false }, 'v0.7.3': { isDraft: false, isPrerelease: false }, 'v0.5.0': { isDraft: false, isPrerelease: false } },
    runs: [{ databaseId: 7, event: 'push', headBranch: TAG, headSha: commit, status: 'completed', conclusion: 'success' }],
    jobs: JOBS.map((name) => ({ name, conclusion: 'success' })),
  }));
  write(join(first, 'key.pem'), pem(privateKey));
  for (const [at, names] of [['bin', ['gh', 'curl']], ['sdk/build-tools/35.0.2', ['apksigner']]]) for (const n of names) {
    writeFileSync(write(join(first, at, n), ''), STAND_IN, { mode: 0o755 });
    execFileSync('chmod', ['755', join(first, at, n)]);
  }
}
function world(name) {
  const at = join(base, name.replace(/\W+/g, '-'));
  cpSync(first, at, { recursive: true });
  const state = join(at, 'world/state.json'), draft = join(at, 'world/releases', TAG);
  const env = { ...process.env, PATH: join(at, 'bin') + delimiter + process.env.PATH, WORLD: join(at, 'world'), ANDROID_HOME: join(at, 'sdk') };
  return {
    at, draft,
    change(how) { const s = JSON.parse(readFileSync(state)); how(s); writeFileSync(state, JSON.stringify(s)); },
    tool: (tool, ...args) => new Promise((done) => execFile(process.execPath, [join(at, 'repo/tools', tool), TAG, ...args], { env, encoding: 'utf8' },
      (e, out, err) => done({ code: e ? e.code : 0, out, err }))),
    sign: function (...args) { return this.tool('sign-update.mjs', '--key', join(at, 'key.pem'), ...args); },
    writes: () => (existsSync(join(at, 'world/calls.log')) ? readFileSync(join(at, 'world/calls.log'), 'utf8') : '').split('\n').filter((l) => /^gh release (?!view|list|download)/.test(l)),
    public: () => JSON.parse(readFileSync(join(at, 'world/releases', JSON.parse(readFileSync(state)).latest, 'update.json'))).version,
  };
}

async function verified() {
  const w = world('verified');
  const check = await w.tool('release-check.mjs');
  assert.equal(check.code, 0, check.err);
  const dry = await w.sign('--dry-run');
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /nothing uploaded/);
  const out = join(w.at, 'rehearsal'), rehearsal = await w.sign('--out', out);
  assert.equal(rehearsal.code, 0, rehearsal.err);
  assert.deepEqual(w.writes(), [], 'so far nothing was written anywhere');
  const early = await w.sign('--publish');
  assert.equal(early.code, 1);
  assert.match(early.err, /no signed feed yet/);

  const attach = await w.sign();
  assert.equal(attach.code, 0, attach.err);
  assert.equal(readFileSync(join(w.draft, 'update.json'), 'utf8'), readFileSync(join(out, 'update.json'), 'utf8'));
  assert.equal(w.public(), '0.7.3', 'a draft is offered to nobody');
  const again = await w.sign();
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /already .*nothing changed/);
  assert.equal(w.writes().length, 1);

  const publish = await w.sign('--publish');
  assert.equal(publish.code, 0, publish.err);
  assert.equal(w.public(), V);
  const m = JSON.parse(readFileSync(join(w.draft, 'update.json')));
  assert.deepEqual(Object.keys(m.files), Object.keys(routes(V)));
  for (const [kind, name] of Object.entries(routes(V))) {
    const b = readFileSync(join(w.draft, name));
    assert.deepEqual(m.files[kind], { name, url: `https://github.com/tengotengo23/raisesteady-guard/releases/download/${TAG}/${name}`, sha256: hash(b), size: b.length });
  }
  assert.match(m.android.url, /\/v0\.5\.0\/raisesteady-guard-android-1\.1\.0\.apk$/);
  const twice = await w.sign('--publish');
  assert.equal(twice.code, 1);
  assert.match(twice.err, /not a draft/);
  assert.equal(w.writes().length, 2, 'one upload and one publication, nothing else');
}

const REFUSED = {
  'no release run': [(w) => w.change((s) => { s.runs = []; }), /no release run has succeeded/],
  'one computer without success': [(w) => w.change((s) => { s.jobs.find((j) => j.name === 'upgrade / debian-13 amd64').conclusion = 'failure'; }), /no success for: upgrade \/ debian-13 amd64/],
  'a file changed after the tests': [(w) => writeFileSync(join(w.draft, setup), 'other'), /Setup\.exe is not the file that the release run built/],
  'a source changed after the tag': [(w) => writeFileSync(join(w.at, 'repo/ext/manifest.json'), JSON.stringify({ version: V, changed: true })), /not exactly the tagged source/],
  'a store with another extension': [(w) => cpSync(join(w.at, 'world', zips(V)[0]), join(w.at, 'world/store.crx')), /could not read stores: Chrome package unavailable/],
  'a store without the version': [(w) => rmSync(join(w.at, 'world/store.xpi')), /could not read stores/],
  'a public feed signed by a stranger': [(w) => feed('{"v":1,"version":"0.7.3"}', stranger).forEach((b, i) => writeFileSync(join(w.at, 'world/releases/v0.7.3', ['update.json', 'update.json.sig'][i]), b)), /no valid signature/],
  'a package from another source': [(w) => {
    const other = pack(deb, `\0program\nbuild\tvcs.revision=${'d'.repeat(40)}\nbuild\tvcs.modified=false\n`);
    for (const f of [join(w.draft, deb), join(w.at, 'world/run/linux-files', deb)]) writeFileSync(f, other);
    writeFileSync(join(w.draft, 'SHA256SUMS.txt'), FILES.map((n) => `${hash(readFileSync(join(w.draft, n)))}  ${n}\n`).join(''));
  }, /amd64\.deb does not name the tagged source/],
  'half of a feed in the draft': [(w) => writeFileSync(join(w.draft, 'update.json'), '{}'), /half of a signed feed/],
  'a feed for other files in the draft': [(w) => feed('{"v":1,"version":"0.9.0","files":{}}').forEach((b, i) => writeFileSync(join(w.draft, ['update.json', 'update.json.sig'][i]), b)), /does not belong to these files/],
  'a key that installed copies do not trust': [(w) => writeFileSync(join(w.at, 'key.pem'), pem(stranger)), /not the key that installed copies trust/],
};
async function refused(name, spoil, reason) {
  const w = world(name);
  spoil(w);
  await Promise.all([['--dry-run'], [], ...(name.startsWith('a key') ? [] : [['--publish']])].map(async (args) => {
    const r = await w.sign(...args);
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, reason);
    assert.doesNotMatch(r.out, /"files"|attached|public/);
  }));
  assert.deepEqual(w.writes(), []);
  assert.equal(w.public(), '0.7.3');
}
test('the real tools: 0.9.0 with its evidence goes out once, without it nothing is signed, uploaded or published', { concurrency: 5 }, async (t) => {
  await Promise.all([
    t.test('the verified way: check, dry run, rehearsal feed, attach, publish', verified),
    ...Object.entries(REFUSED).map(([name, [spoil, reason]]) => t.test(name, () => refused(name, spoil, reason))),
  ]);
});

test('the program names its source: the tool of the release run', async () => {
  const w = world('program source'), files = Object.values(routes(V)).map((n) => join(w.draft, n));
  const ask = (...list) => new Promise((done) => execFile(process.execPath, [join(w.at, 'repo/tools/program-source.mjs'), ...list], { encoding: 'utf8' }, (e, out) => done({ code: e ? e.code : 0, out })));
  const fine = await ask(...files);
  assert.equal(fine.code, 0, fine.out);
  assert.equal(fine.out.match(/^ok /gm).length, files.length);
  const commit = fine.out.match(/[0-9a-f]{40}/)[0];
  for (const [what, program] of Object.entries({ another: 'd'.repeat(40), none: '' })) {
    const file = write(join(w.at, what, deb), pack(deb, `\0\nbuild\tvcs.revision=${program}\nbuild\tvcs.modified=false\n`));
    const r = await ask(files[0], file);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`NOT THIS SOURCE ${deb}[^]*expected ${commit}`));
  }
  const changed = await ask(write(join(w.at, 'changed.exe'), `\0\nbuild\tvcs.revision=${commit}\nbuild\tvcs.modified=true\n`));
  assert.equal(changed.code, 1);
  assert.match(changed.out, /, changed/);
  assert.equal((await ask()).code, 2);
  for (const n of [deb, 'x.rpm', 'x.tar.gz']) assert.notEqual((await ask(write(join(w.at, 'broken', n), 'not a package at all'.repeat(20)))).code, 0, n);
  const flow = read('.github/workflows/release.yml');
  assert.ok(flow.includes('node tools/program-source.mjs dist/linux/*'));
  assert.ok(flow.includes('node tools/program-source.mjs dist/raisesteady-guard-agent-*.exe'));
});
