#!/usr/bin/env node
// P2-260, P2-470: builds and signs the update feed that every installed Guard reads, and is the only
// way a draft release becomes public. In a clean checkout of the tag, in this order:
//   node tools/sign-update.mjs vX.Y.Z --dry-run      checks everything, prints the feed, changes nothing
//   node tools/sign-update.mjs vX.Y.Z --out FOLDER   writes the signed feed there for a rehearsal, uploads nothing
//   node tools/sign-update.mjs vX.Y.Z                attaches update.json and update.json.sig to the draft
//   node tools/sign-update.mjs vX.Y.Z --publish      checks again, publishes, then reads the public address
// Every way starts with tools/release-check.mjs: one reason against the release and nothing happens.
// Also: --key path (default ~/Developer/keys/guard-update/ed25519-private.pem, never in the repository),
// --repo owner/name, --run id (the release run whose files these are).
// Installed copies read https://github.com/<repo>/releases/latest/download/update.json
import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { FEED, collect, inFolder, liveFeed, options, refusals, routes, signedFeed, trustedKey } from './release-check.mjs';

const argv = process.argv.slice(2), modes = argv.filter((a) => ['--dry-run', '--publish'].includes(a));
const o = options(argv.filter((a) => !modes.includes(a)), ['--key', '--out']);
if (!o || modes.length + (o.out ? 1 : 0) > 1) {
  console.error('usage: sign-update.mjs vX.Y.Z [--dry-run | --out FOLDER | --publish] [--key path] [--repo owner/name] [--run id]');
  process.exit(2);
}
const { tag, repo } = o, mode = modes[0] ?? (o.out ? '--out' : 'attach');
const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const stop = (why) => { throw Error(why); };
const same = (a, b) => JSON.stringify({ ...a, date: '' }) === JSON.stringify({ ...b, date: '' });

function work(dir) {
  const f = collect({ ...o, dir }), no = refusals(f);
  if (no.length) stop(`${tag} is refused:\n${no.map((why) => `- ${why}`).join('\n')}`);

  const feed = { v: 1, version: tag.slice(1), date: new Date().toISOString().slice(0, 10), files: {}, android: f.android };
  for (const [kind, name] of Object.entries(routes(feed.version))) {
    feed.files[kind] = { name, url: `https://github.com/${repo}/releases/download/${tag}/${name}`, ...f.release.assets[name] };
  }

  // A feed in the draft is only ever the right one: nothing here replaces it.
  const [json, sig] = FEED.map((n) => join(dir, 'release', n)), there = [json, sig].filter(existsSync).length;
  if (there === 1) stop('the draft has only half of a signed feed');
  const attached = there === 2 && signedFeed(readFileSync(json), readFileSync(sig));
  if (there === 2 && !(attached && same(attached, feed))) stop('the draft has a signed feed that does not belong to these files');

  if (mode === '--publish') {
    if (!attached) stop('the draft has no signed feed yet');
    gh('release', 'edit', tag, '-R', repo, '--verify-tag', '--draft=false', '--latest');
    for (const seconds of [0, 5, 10, 15, 30, 60]) {
      execFileSync('sleep', [String(seconds)]);
      let now = null;
      try { now = liveFeed(repo); } catch { /* not there yet */ }
      if (now && JSON.stringify(now) === JSON.stringify(attached)) return `${tag} is public, and installed copies are offered it`;
    }
    stop(`${tag} is public, but the address of the feed does not serve it yet: look at it again, never publish twice`);
  }
  if (attached) return `the draft has the signed feed of these files already (${attached.date}); nothing changed`;

  const key = createPrivateKey(readFileSync(o.key ?? join(homedir(), 'Developer/keys/guard-update/ed25519-private.pem')));
  if (!createPublicKey(key).equals(trustedKey())) stop('this is not the key that installed copies trust');
  const body = JSON.stringify(feed, null, 2) + '\n', signature = sign(null, Buffer.from(body), key).toString('base64') + '\n';
  if (!signedFeed(Buffer.from(body), signature)) stop('the signature does not verify');
  console.log(body);
  if (mode === '--dry-run') return `${tag} may be offered to installed copies; nothing uploaded`;
  const to = mode === '--out' ? o.out : join(dir, 'signed');
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, FEED[0]), body, { flag: 'wx' });
  writeFileSync(join(to, FEED[1]), signature, { flag: 'wx' });
  if (mode === '--out') return `the signed feed is in ${to}; nothing uploaded`;
  gh('release', 'upload', tag, '-R', repo, ...FEED.map((n) => join(to, n)));
  return `attached the signed feed to the draft ${tag}; nothing is public yet`;
}

try { console.log(inFolder(work)); } catch (e) { console.error(e.message); process.exitCode = 1; }
