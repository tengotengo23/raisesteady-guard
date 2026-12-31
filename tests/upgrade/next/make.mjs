#!/usr/bin/env node
// Verification branch only: what the test of 0.9.0's own updater needs. Nothing here is ever released.
//   make.mjs key                 a key pair for this run; the source gets its public half instead of the real one
//   make.mjs feed FOLDER VERSION the signed update.json for the files in FOLDER, and their checksum list
//   make.mjs sums FOLDER         only the checksum list
//   make.mjs certificate FOLDER  a certificate for github.com that only the test computer trusts
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { routes } from '../../../tools/release-check.mjs';

const [what, at, version] = process.argv.slice(2), KEY = join(process.env.RUNNER_TEMP, 'next-update.pem');
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const files = () => readdirSync(at).filter((n) => /^(raisesteady-guard|RaiseSteadyGuardSetup)/.test(n)).sort();
if (what === 'key') {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519'), source = 'agent/internal/update/update.go';
  writeFileSync(KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const before = readFileSync(source, 'utf8'), REAL = /(publicKey\s*=\s*mustKey\(")[A-Za-z0-9+/]{43}=("\))/;
  if (!REAL.test(before)) throw Error('the key is not where it was');
  writeFileSync(source, before.replace(REAL, `$1${publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64')}$2`));
} else if (what === 'sums' || what === 'feed') {
  writeFileSync(join(at, 'SHA256SUMS.txt'), files().map((n) => `${hash(join(at, n))}  ${n}\n`).join(''));
  if (what === 'feed') {
    const own = files(), list = Object.entries(routes(version)).filter(([, n]) => own.includes(n)).map(([kind, name]) => [kind, {
      name, url: `https://github.com/tengotengo23/raisesteady-guard/releases/download/v${version}/${name}`,
      sha256: hash(join(at, name)), size: readFileSync(join(at, name)).length }]);
    const body = JSON.stringify({ v: 1, version, date: new Date().toISOString().slice(0, 10), files: Object.fromEntries(list) }, null, 1) + '\n';
    writeFileSync(join(at, 'update.json'), body);
    writeFileSync(join(at, 'update.json.sig'), sign(null, Buffer.from(body), createPrivateKey(readFileSync(KEY))).toString('base64') + '\n');
    console.log(body);
  }
} else if (what === 'certificate') {
  const ssl = (...a) => execFileSync('openssl', a, { cwd: at, stdio: ['ignore', 'inherit', 'pipe'] });
  const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
  ssl('req', ...ec, '-x509', '-days', '2', '-subj', '/CN=Guard next update test', '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign', '-keyout', 'ca.key', '-out', 'ca.crt');
  ssl('req', ...ec, '-subj', '/CN=github.com', '-keyout', 'site.key', '-out', 'site.csr');
  writeFileSync(join(at, 'ext'), 'subjectAltName=DNS:github.com,DNS:release-assets.githubusercontent.com\nextendedKeyUsage=serverAuth\n');
  ssl('x509', '-req', '-in', 'site.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'ext', '-out', 'site.crt');
  for (const n of ['ca.key', 'site.csr', 'ext']) unlinkSync(join(at, n));
} else throw Error('key | sums | feed | certificate');
