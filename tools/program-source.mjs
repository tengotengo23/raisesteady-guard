#!/usr/bin/env node
// P2-470: Go writes into every program the commit it was built from, and whether anything differed from it.
// In the checkout that was built: node tools/program-source.mjs FILE…
// A FILE is a program, or a .deb, .rpm or .tar.gz with the program in it. Ends with 0 only when each one
// holds a program made from exactly this commit. tools/release-check.mjs asks the same of the release.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const HEADER = 0x8eade801;
// What a package holds, unpacked; any other file as it is.
function contents(file, b) {
  if (file.endsWith('.tar.gz')) return gunzipSync(b);
  if (file.endsWith('.deb')) { // an ar archive: 8 bytes, then entries of 60 bytes and their data
    for (let at = 8; at + 60 <= b.length;) {
      const size = Number(b.toString('latin1', at + 48, at + 58));
      if (b.toString('latin1', at, at + 16).trim() === 'data.tar.gz') return gunzipSync(b.subarray(at + 60, at + 60 + size));
      at += 60 + size + (size % 2);
    }
    throw Error('it has no data.tar.gz');
  }
  if (file.endsWith('.rpm')) { // 96 bytes, two headers (the first one filled up to 8 bytes), then the files
    const after = (at) => {
      if (b.readUInt32BE(at) !== HEADER) throw Error('it is not an RPM package');
      return at + 16 + 16 * b.readUInt32BE(at + 8) + b.readUInt32BE(at + 12);
    };
    return gunzipSync(b.subarray(after(Math.ceil(after(96) / 8) * 8)));
  }
  return b;
}
export function programSource(file) {
  const all = contents(file, readFileSync(file)).toString('latin1');
  const said = (what) => [...new Set([...all.matchAll(new RegExp(`\\tvcs\\.${what}=(\\w+)\\n`, 'g'))].map((m) => m[1]))].join();
  return { commit: said('revision'), unchanged: said('modified') === 'false' };
}

if (process.argv[1] && basename(process.argv[1]) === 'program-source.mjs') {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('usage: program-source.mjs FILE…'); process.exit(2); }
  const git = (...a) => execFileSync('git', ['-C', fileURLToPath(new URL('..', import.meta.url)), ...a], { encoding: 'utf8' }).trim();
  const head = git('rev-parse', 'HEAD');
  for (const file of files) {
    const s = programSource(file), ok = s.commit === head && s.unchanged;
    console.log(`${ok ? 'ok' : 'NOT THIS SOURCE'} ${basename(file)} ${s.commit || 'no commit'}${s.unchanged ? '' : ', changed'}`);
    if (!ok) process.exitCode = 1;
  }
  if (process.exitCode) console.log(`expected ${head} without any change; git status:\n${git('status', '--porcelain') || '(clean)'}`);
}
