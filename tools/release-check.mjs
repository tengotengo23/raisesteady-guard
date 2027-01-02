#!/usr/bin/env node
// P2-470: everything that has to be true before a release is offered to the installed copies of Guard.
// In a clean checkout of the tag: node tools/release-check.mjs vX.Y.Z [--repo owner/name] [--run id]
// It changes nothing, prints every reason against the release and ends with 0 only when there is none.
// tools/sign-update.mjs asks the same questions before it signs, attaches or publishes anything.
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { programSource } from './program-source.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const REPO = 'tengotengo23/raisesteady-guard';
export const FEED = ['update.json', 'update.json.sig'];
// Installed copies refuse a larger file (MaxDownload in agent/internal/update/update.go).
export const LARGEST = 64 * 1024 * 1024;
// The certificate of the Android app since its first release. Android itself refuses an update with another.
export const ANDROID_SIGNER = '2f1543e39da9c5b0195c2f73643d6b203d6185ac8cab5f526b5eca021817bca5';

// The jobs of .github/workflows/release.yml, and in it the clean computers of upgrade.yml: the
// published 0.7.3 updated on each of them, and on Windows a parent signed in afterwards. The older
// versions that update themselves go straight to the new one.
const WINDOWS = ['windows-2022', 'windows-2025', 'windows-11-arm'];
export const OLDER = ['0.4.6', '0.4.7', '0.5.0', '0.7.1', '0.7.2', '0.9.0'];
export const SYSTEMS = [
  'ubuntu-24.04 amd64', 'ubuntu-24.04 arm64', 'ubuntu-22.04 amd64', 'debian-12 amd64', 'debian-13 amd64',
  'fedora-43 amd64', 'fedora-44 amd64', 'fedora-44 arm64', 'fedora-45 amd64',
  ...WINDOWS, ...WINDOWS.map((w) => `sign-in ${w}`),
  ...OLDER.map((v) => `from ${v}`), ...OLDER.map((v) => `windows from ${v}`),
];
export const JOBS = ['windows', 'extension', 'linux', 'android', 'draft', ...SYSTEMS.map((s) => `upgrade / ${s}`)];

// What each kind of installed copy downloads.
export const routes = (v) => ({
  'windows-amd64': 'RaiseSteadyGuardSetup.exe',
  'linux-amd64-deb': `raisesteady-guard_${v}-1_amd64.deb`,
  'linux-arm64-deb': `raisesteady-guard_${v}-1_arm64.deb`,
  'linux-amd64-rpm': `raisesteady-guard-${v}-1.x86_64.rpm`,
  'linux-arm64-rpm': `raisesteady-guard-${v}-1.aarch64.rpm`,
  'linux-amd64-tar': `raisesteady-guard-${v}-linux-amd64.tar.gz`,
  'linux-arm64-tar': `raisesteady-guard-${v}-linux-arm64.tar.gz`,
});
export const zips = (v) => ['chromium', 'firefox'].map((b) => `raisesteady-guard-${v}-${b}.zip`);
// Windows packs its setup in a way that is not read here: the release run asks its program instead.
export const LINUX = ['deb', 'rpm', 'tar'].flatMap((kind) => ['amd64', 'arm64'].map((arch) => `linux-${arch}-${kind}`));
const APK = /^raisesteady-guard-android-(\d+)\.(\d+)\.(\d+)\.apk$/;

const digest = (b) => createHash('sha256').update(b).digest('hex');
const numbers = (v) => (/^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null);
export function newer(a, b) {
  const x = numbers(a), y = numbers(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

// Every reason against the release. A fact that is missing is a reason too.
export function refusals(f) {
  const no = Object.entries(f.unread ?? {}).map(([what, why]) => `could not read ${what}: ${why}`);
  const must = (ok, why) => { if (ok !== true) no.push(why); };
  const v = /^v\d+\.\d+\.\d+$/.test(f.tag ?? '') ? f.tag.slice(1) : '';
  must(v !== '', 'the tag does not look like v1.2.3');

  // The source.
  must(/^[0-9a-f]{40}$/.test(f.commit ?? ''), 'the public repository does not have this tag');
  must(f.head === f.commit && f.changed === '', 'this checkout is not exactly the tagged source');
  must(['identical', 'behind'].includes(f.main), 'the tagged source is not on main');

  // The run that built and tested exactly this source.
  const run = f.run ?? {};
  must(run.status === 'completed' && run.conclusion === 'success', 'no release run has succeeded');
  must((run.headBranch === f.tag && run.headSha === f.commit) || (run.event === 'workflow_dispatch' && run.headBranch === 'main'),
    'the release run did not start from this tag, nor by hand from main');
  for (const job of JOBS) must(run.jobs?.[job] === 'success', `the release run has no success for: ${job}`);
  // All jobs of a run build the same tag. So this shows the right tag also for a run by hand.
  for (const kind of LINUX) {
    const p = f.programs?.[kind];
    must(!!p && p.commit === f.commit && p.unchanged === true, `the program in ${routes(v)[kind]} does not name the tagged source`);
  }

  // The draft and its files.
  const r = f.release ?? {}, assets = r.assets ?? {}, files = [...Object.values(routes(v)), ...zips(v)];
  must(r.count === 1, `there is not exactly one release or draft for ${f.tag}`);
  must(r.draft === true, 'the release is not a draft; what is public already is never replaced');
  must(r.prerelease === false, 'the release is marked as a pre-release');
  const app = (list) => Object.keys(list ?? {}).filter((n) => APK.test(n));
  const apks = [...new Set([...app(assets), ...app(f.built)])];
  for (const name of [...files, ...apks]) {
    const a = assets[name], b = f.built?.[name];
    must(!!a && !!b && a.sha256 === b.sha256 && a.size === b.size, `${name} is not the file that the release run built and tested`);
    must(!!a && f.sums?.[name] === a.sha256, `${name} is not in SHA256SUMS.txt with this content`);
  }
  for (const name of Object.values(routes(v))) {
    must(assets[name]?.size > 0 && assets[name].size <= LARGEST, `${name} is empty or larger than installed copies accept`);
  }
  for (const name of apks) {
    must(!!assets[name] && assets[`${name}.sha256`]?.sha256 === digest(`${assets[name].sha256}  ${name}\n`), `${name}.sha256 does not name this Android app`);
  }
  const known = [...files, ...FEED, 'SHA256SUMS.txt', ...apks.flatMap((n) => [n, `${n}.sha256`])];
  must(apks.length < 2, 'the release has more than one Android app');
  for (const name of Object.keys(assets)) must(known.includes(name), `the release has a file that nothing explains: ${name}`);

  // The browser stores serve this very extension.
  must(f.stores === true, 'the browser stores do not serve this extension');

  // What installed copies are offered today, and the Android app, which must stay the same or grow.
  must(f.live?.signed === true, 'the public update feed has no valid signature');
  must(newer(v, f.live?.version), `${v} is not newer than the version offered now (${f.live?.version})`);
  const now = f.live?.android, next = f.android;
  must(!!next, 'there is no Android app for the feed');
  must(next?.cert_sha256 === ANDROID_SIGNER, 'the Android app has another signer');
  if (now) {
    must(next?.cert_sha256 === now.cert_sha256, 'the Android app has another signer than the one offered now');
    must(next?.versionCode > now.versionCode || (next?.versionCode === now.versionCode && next.sha256 === now.sha256),
      'the Android app is older than the one offered now, or has the same version with another content');
  }
  return no;
}

// The key that installed copies trust, as their own source has it.
export function trustedKey() {
  const source = readFileSync(join(ROOT, 'agent/internal/update/update.go'), 'utf8');
  const raw = Buffer.from(source.match(/publicKey\s*=\s*mustKey\("([A-Za-z0-9+/]{43}=)"\)/)[1], 'base64');
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
}
export function signedFeed(body, sig) {
  return verify(null, body, trustedKey(), Buffer.from(String(sig).trim(), 'base64')) ? JSON.parse(body) : null;
}
// The feed at the address that every installed copy asks.
export function liveFeed(repo) {
  const get = (name) => execFileSync('curl', ['--proto', '=https', '--proto-redir', '=https', '-fsSL', '--max-time', '60', '--retry', '2',
    `https://github.com/${repo}/releases/latest/download/${name}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const [body, sig] = FEED.map(get);
  return signedFeed(body, sig);
}

const facts = (file) => { const b = readFileSync(file); return { sha256: digest(b), size: b.length }; };
function folder(dir) {
  const files = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile())) {
    if (files[e.name]) throw Error(`two files are called ${e.name}`);
    files[e.name] = facts(join(e.parentPath, e.name));
  }
  return files;
}

// Reads all facts; the release's own files are in dir/release afterwards.
export function collect({ tag, repo = REPO, run: wanted, dir }) {
  const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  const list = (...a) => JSON.parse(gh(...a));
  const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const f = { tag, unread: {} }, v = tag.slice(1), own = join(dir, 'release'), built = join(dir, 'run');
  const read = (what, how) => {
    try { f[what] = how(); } catch (e) {
      f.unread[what] = String(e.stderr || e.message).trim().split('\n').pop().slice(0, 200);
    }
  };
  mkdirSync(own); mkdirSync(built);

  read('commit', () => gh('api', `repos/${repo}/commits/tags/${tag}`, '--jq', '.sha').trim());
  read('head', () => git('rev-parse', 'HEAD'));
  read('changed', () => git('status', '--porcelain', '--untracked-files=no'));
  read('main', () => gh('api', `repos/${repo}/compare/main...${f.commit}`, '--jq', '.status').trim());

  read('run', () => {
    const runs = list('run', 'list', '-R', repo, '-w', 'release.yml', '-L', '50', '--json', 'databaseId,event,headBranch,headSha,status,conclusion');
    const r = runs.find((x) => (wanted ? x.databaseId === Number(wanted)
      : x.conclusion === 'success' && (x.headBranch === tag || (x.event === 'workflow_dispatch' && x.headBranch === 'main'))));
    if (!r) return undefined;
    r.jobs = {};
    for (const { name, conclusion } of list('run', 'view', String(r.databaseId), '-R', repo, '--json', 'jobs').jobs) {
      r.jobs[name] = [conclusion, undefined].includes(r.jobs[name]) ? conclusion : 'several results';
    }
    return r;
  });
  read('built', () => {
    if (!f.run) return undefined;
    gh('run', 'download', String(f.run.databaseId), '-R', repo, '-p', '*-files', '-D', built);
    return folder(built);
  });

  read('release', () => {
    const count = list('release', 'list', '-R', repo, '-L', '200', '--json', 'tagName').filter((x) => x.tagName === tag).length;
    const r = list('release', 'view', tag, '-R', repo, '--json', 'isDraft,isPrerelease,assets');
    gh('release', 'download', tag, '-R', repo, '-D', own);
    const assets = folder(own);
    if (r.assets.map((a) => a.name).sort().join() !== Object.keys(assets).sort().join()) throw Error('its files changed while they were read');
    return { count, draft: r.isDraft, prerelease: r.isPrerelease, assets };
  });
  read('sums', () => Object.fromEntries(readFileSync(join(own, 'SHA256SUMS.txt'), 'utf8').trim().split('\n')
    .map((l) => l.match(/^([0-9a-f]{64}) [ *](\S+)$/).slice(1).reverse())));
  read('programs', () => Object.fromEntries(LINUX.map((kind) => [kind, programSource(join(own, routes(v)[kind]))])));

  read('stores', () => { execFileSync('python3', [join(ROOT, 'tools/check-store-payloads.py'), own], { stdio: ['ignore', 'pipe', 'pipe'] }); return true; });
  read('live', () => { const m = liveFeed(repo); return { signed: !!m, version: m?.version, android: m?.android }; });
  read('android', () => android(gh, repo, tag, own, dir));
  return f;
}

// Android has its own version: this release's app, else the one of the newest public release that has one.
function android(gh, repo, tag, own, dir) {
  const app = (d) => readdirSync(d).find((n) => APK.test(n));
  let from = tag, at = own;
  if (!app(at)) {
    at = join(dir, 'android');
    mkdirSync(at);
    const rows = JSON.parse(gh('release', 'list', '-R', repo, '-L', '200', '--json', 'tagName,isDraft,isPrerelease'));
    for (const row of rows.filter((x) => !x.isDraft && !x.isPrerelease)) {
      from = row.tagName;
      const names = JSON.parse(gh('release', 'view', from, '-R', repo, '--json', 'assets')).assets.map((a) => a.name);
      const name = names.find((n) => APK.test(n));
      if (name) { gh('release', 'download', from, '-R', repo, '-p', name, '-D', at); break; }
    }
  }
  const name = app(at);
  if (!name) return undefined;
  // The certificate comes from the app itself, never from the editable release notes.
  const tools = join(process.env.ANDROID_HOME || join(homedir(), 'Library/Android/sdk'), 'build-tools');
  const out = execFileSync(join(tools, readdirSync(tools).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop(), 'apksigner'), ['verify', '--print-certs', join(at, name)], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, JAVA_HOME: process.env.JAVA_HOME || '/opt/homebrew/opt/openjdk@17' },
  });
  const [, a, b, c] = name.match(APK).map(Number);
  return {
    name, url: `https://github.com/${repo}/releases/download/${from}/${name}`, ...facts(join(at, name)),
    version: `${a}.${b}.${c}`, versionCode: a * 1000000 + b * 1000 + c,
    cert_sha256: out.match(/certificate SHA-256 digest:\s*([0-9a-fA-F]{64})/)[1].toLowerCase(),
  };
}

export function options(argv, more = []) {
  const o = { repo: REPO }, rest = [...argv];
  while (rest.length) {
    const a = rest.shift();
    if (/^v\d+\.\d+\.\d+$/.test(a) && !o.tag) o.tag = a;
    else if (['--repo', '--run', ...more].includes(a) && rest.length && !rest[0].startsWith('--')) o[a.slice(2)] = rest.shift();
    else return null;
  }
  return o.tag ? o : null;
}
// Runs the work with a folder of its own that is gone afterwards.
export function inFolder(work) {
  const dir = mkdtempSync(join(tmpdir(), 'guard-release-'));
  try { return work(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && basename(process.argv[1]) === 'release-check.mjs') {
  const o = options(process.argv.slice(2));
  if (!o) { console.error('usage: release-check.mjs vX.Y.Z [--repo owner/name] [--run id]'); process.exit(2); }
  const no = inFolder((dir) => refusals(collect({ ...o, dir })));
  for (const why of no) console.error(`- ${why}`);
  console.log(no.length ? `${o.tag} is refused: ${no.length} reasons` : `${o.tag} may be offered to installed copies`);
  process.exitCode = no.length ? 1 : 0;
}
