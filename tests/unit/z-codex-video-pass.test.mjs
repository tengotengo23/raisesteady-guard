// A parent's one-video permission ends on time, also when the background page never answers a recheck (content/focus-youtube.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../../ext/content/focus-youtube.js', import.meta.url), 'utf8');
const from = src.indexOf('  function monitorPass('), to = src.indexOf('  // Timers can be throttled');
assert.ok(from > 0 && to > from);

// A clock with timers, and the few names the function uses from the page around it.
function page({ ask }) {
  let now = 1_000_000, id = 0;
  const timers = new Map(), blocked = [];
  const check = { vid: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk' };
  const ctx = vm.createContext({
    Date: { now: () => now }, Math, Number, Promise,
    setTimeout: (fn, ms) => { timers.set(++id, { fn, at: now + ms }); return id; },
    clearTimeout: (n) => { timers.delete(n); },
    ask: () => ask(now), ID_RE: /^[\w-]{11}$/, curatedOnly: true, checksReady: true, curatedBlocked: new Set(),
    st: { youtubeMode: 'curated', focusMode: true }, watchCheck: check, location: { href: check.url },
    videoBlock: (c) => { if (!c.closed) { c.closed = true; blocked.push(now); } },
  });
  vm.runInContext(src.slice(from, to) + '\nglobalThis.monitorPass = monitorPass;', ctx);
  const advance = async (ms) => {
    for (const end = now + ms; ;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) { now = end; break; }
      timers.delete(next[0]); now = Math.max(now, next[1].at); next[1].fn();
      for (let i = 0; i < 8; i++) await null;
    }
  };
  return { check, blocked, advance, start: (ms, supervised) => ctx.monitorPass(check, now + ms, supervised), at: () => now };
}

test('a permission ends on time when a recheck never answers', async () => {
  const p = page({ ask: () => new Promise(() => {}) }), t0 = p.at();
  p.start(60_000, false);
  await p.advance(59_000);
  assert.deepEqual(p.blocked, []);
  await p.advance(2_000);
  assert.deepEqual(p.blocked, [t0 + 60_000]);
});
test('a recheck can shorten a permission but never lengthen it', async () => {
  const shorter = page({ ask: (now) => Promise.resolve({ until: now + 5_000 }) }), a0 = shorter.at();
  shorter.start(60_000, false);
  await shorter.advance(30_000);
  assert.deepEqual(shorter.blocked, [a0 + 25_000]);
  const longer = page({ ask: (now) => Promise.resolve({ until: now + 900_000 }) }), b0 = longer.at();
  longer.start(60_000, false);
  await longer.advance(120_000);
  assert.deepEqual(longer.blocked, [b0 + 60_000]);
});
test('a refused recheck ends the permission at once', async () => {
  const p = page({ ask: () => Promise.resolve({ until: 0 }) }), t0 = p.at();
  p.start(600_000, true);
  await p.advance(10_000);
  assert.deepEqual(p.blocked, [t0 + 3_000]);
});
