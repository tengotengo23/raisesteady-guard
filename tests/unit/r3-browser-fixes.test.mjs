import test from 'node:test';
import assert from 'node:assert/strict';

import '../../ext/content/focus-youtube.js';
import { countryOptions } from '../../ext/ui/emergency.js';
import { learningChoices } from '../../ext/ui/learn-data.js';
import { validVideoID, watchID, videoUntil } from '../../ext/background/video-pass.js';
import { pageTarget, visitEnd, liveFrom } from '../../ext/background/page-once.js';
import * as i18n from '../../ext/ui/i18n.js';

const { pickChannelHeader } = globalThis.__kgFocusYt || {};

const el = (tagName, { id = '', hidden = false, ariaHidden = null } = {}) => ({
  tagName: tagName.toUpperCase(),
  id,
  hidden,
  hasAttribute: (k) => (k === 'hidden' ? hidden : false),
  getAttribute: (k) => (k === 'aria-hidden' ? ariaHidden : null),
});

test('pickChannelHeader handles standard, renamed, duplicated, and delayed headers', () => {
  assert.equal(typeof pickChannelHeader, 'function');

  const stdHdr = el('div', { id: 'header' });
  const feed = el('ytd-section-list-renderer', { id: 'contents' });
  const r1 = pickChannelHeader([stdHdr, feed], { elapsedMs: 0 });
  assert.equal(r1.status, 'found');
  assert.equal(r1.header, stdHdr);
  assert.deepEqual(r1.duplicates, []);

  const renamedHdr = el('yt-page-header-renderer', { id: 'channel-tagline-header' });
  const r2 = pickChannelHeader([renamedHdr, feed], { elapsedMs: 100 });
  assert.equal(r2.status, 'found');
  assert.equal(r2.header, renamedHdr);

  const dupHidden = el('div', { id: 'header', hidden: true });
  const dupPrimary = el('div', { id: 'header' });
  const dupExtra = el('div', { id: 'header' });
  const r3 = pickChannelHeader([dupHidden, dupPrimary, dupExtra, feed], { elapsedMs: 50 });
  assert.equal(r3.status, 'found');
  assert.equal(r3.header, dupPrimary);
  assert.equal(r3.duplicates.length, 2);

  // Wait before deadline when only feed/host children exist.
  const host = el('div', { id: 'kg-yt-home' });
  const portal = el('div', { id: 'page-header-portal-channels' });
  assert.equal(pickChannelHeader([host, portal, feed], { elapsedMs: 400 }).status, 'wait');

  // After waitMs deadline, return fallback instead of blanking channel page forever.
  const fb = pickChannelHeader([host, portal, feed], { elapsedMs: 1250, waitMs: 1200 });
  assert.equal(fb.status, 'fallback');
  assert.equal(fb.header, null);
});

test('resolveUiLang respects Chrome UI language and acceptLanguages fallback for ka/ru/en', () => {
  assert.equal(typeof i18n.resolveUiLang, 'function');
  assert.equal(i18n.resolveUiLang({ uiLanguage: 'ka', acceptLanguages: ['en-US'] }), 'ka');
  assert.equal(i18n.resolveUiLang({ uiLanguage: 'en-US', acceptLanguages: ['ka-GE', 'en-US'] }), 'ka');
  assert.equal(i18n.resolveUiLang({ uiLanguage: 'en-US', acceptLanguages: ['ru-RU', 'en'] }), 'ru');
  assert.equal(i18n.resolveUiLang({ uiLanguage: 'ru', acceptLanguages: ['en-US'] }), 'ru');
  assert.equal(i18n.resolveUiLang({ uiLanguage: 'en-GB', acceptLanguages: ['fr-FR', 'ka-GE'] }), 'ka');
  assert.equal(i18n.resolveUiLang({ uiLanguage: 'en-US', acceptLanguages: ['fr-FR', 'de-DE'], navLanguage: 'en-US' }), 'en');
  assert.equal(i18n.resolveUiLang({ uiLanguage: null, acceptLanguages: null, navLanguage: 'ka-GE' }), 'ka');
});

test('countryOptions falls back natively to Georgian/Russian Georgia without prebuilt labels or ICU region names', () => {
  const OrigDN = Intl.DisplayNames;
  Intl.DisplayNames = function StubDN() {
    this.of = (c) => (c === 'GE' ? 'Georgia' : c);
  };
  try {
    const ka = countryOptions({ GE: '112', US: '911' }, 'ka', {});
    assert.equal(ka.find((x) => x.code === 'GE')?.name, 'საქართველო');
    const ru = countryOptions({ GE: '112', US: '911' }, 'ru', {});
    assert.equal(ru.find((x) => x.code === 'GE')?.name, 'Грузия');
  } finally {
    Intl.DisplayNames = OrigDN;
  }
});

test('learningChoices covers G21-G23 invariants across all 5 bands', () => {
  const bands = ['3-5', '6-8', '9-12', '13-15', '16-17'];
  for (const ageBand of bands) {
    const all = learningChoices({ config: { ageBand }, libraryBlocked: false, bibleAllowed: true });
    assert.ok(all.length > 0, `expected choices for ${ageBand}`);
    assert.equal(all.some((c) => /adult|assess/i.test(c.kind)), false);
    if (ageBand === '3-5') {
      assert.equal(all.some((c) => c.kind === 'cool' || c.kind === 'shop' || c.kind === 'think' || c.kind === 'bible'), false);
    }
    if (ageBand === '6-8') {
      assert.equal(all.some((c) => c.kind === 'bible'), false);
      assert.equal(all.some((c) => c.kind === 'think'), true);
    }
    if (ageBand === '16-17') {
      assert.equal(all.some((c) => c.kind === 'quiz'), false);
      assert.equal(all.some((c) => c.kind === 'bible'), true);
    }
    const noLib = learningChoices({ config: { ageBand }, libraryBlocked: true, bibleAllowed: false });
    assert.equal(noLib.some((c) => typeof c.href === 'string' && c.href.startsWith('https://raisesteady.com/')), false);
    assert.equal(noLib.some((c) => c.kind === 'lever' && c.title === 'lever'), true);
    assert.equal(noLib.some((c) => c.kind === 'bible'), false);
  }
  assert.deepEqual(learningChoices({ config: { ageBand: '9-12' }, paused: true }), []);
  assert.deepEqual(learningChoices({ config: { ageBand: '9-12' }, bedtimeActive: true }), []);
});

test('single-video pass and single-page visit invariants hold strictly', () => {
  const vid = 'dQw4w9WgXcQ';
  assert.equal(validVideoID(vid), true);
  assert.equal(watchID(`https://www.youtube.com/watch?v=${vid}`), vid);
  assert.equal(watchID(`https://m.youtube.com/watch?v=${vid}`), vid);
  assert.equal(watchID(`https://www.youtube.com/watch?v=${vid}&list=PL123`), null);
  assert.equal(watchID(`https://www.youtube.com/shorts/${vid}`), null);
  assert.equal(watchID('https://www.youtube.com/@creator'), null);
  assert.equal(watchID(`https://www.youtube-nocookie.com/embed/${vid}`), null);

  const now = 1_700_000_000_000;
  const st = {
    videoRequests: true,
    videoPass: { videoId: vid, remainingMs: 300_000 },
    used: { browseMin: 1, videoMin: 1 },
    limits: { browseMin: 60, videoMin: 30 },
    block: ['bad.example'],
  };
  const guard = { allow: [], block: ['bad.example'], cats: [] };
  assert.equal(videoUntil(vid, `https://www.youtube.com/watch?v=${vid}`, st, guard, now), now + 300_000);
  assert.equal(videoUntil(vid, 'https://www.youtube.com/watch?v=otherVideo1', st, guard, now), 0);
  assert.equal(videoUntil(vid, `https://www.youtube.com/watch?v=${vid}&list=PL1`, st, guard, now), 0);
  assert.equal(videoUntil(vid, `https://www.youtube.com/watch?v=${vid}`, { ...st, videoRequests: false }, guard, now), 0);

  const target = pageTarget('https://en.wikipedia.org/wiki/Saturn?utm_source=test#top');
  assert.equal(target?.url, 'https://en.wikipedia.org/wiki/Saturn');
  assert.equal(pageTarget('https://en.wikipedia.org/'), null);
  assert.equal(pageTarget('https://www.youtube.com/watch?v=' + vid), null);
  assert.equal(pageTarget('https://www.google.com/search?q=saturn'), null);

  const ref = '0123456789abcdef0123456789abcdef';
  const v = { ref, host: 'en.wikipedia.org', at: now, until: now + 60_000 };
  const liveOk = liveFrom({ pages: [{ ref, domain: 'en.wikipedia.org', remainingMs: 60_000, used: true }] }, now + 5_000);
  assert.equal(visitEnd(v, { now: now + 5_000, fresh: true, parentMode: false, live: liveOk }), null);
  assert.equal(visitEnd(v, { now: now + 5_000, fresh: false, parentMode: false, live: liveOk }), 'offline');
  assert.equal(visitEnd(v, { now: now + 5_000, fresh: true, parentMode: true, live: liveOk }), 'parent-mode');
  const liveRevoked = liveFrom({ pages: [] }, now + 5_000);
  assert.equal(visitEnd(v, { now: now + 5_000, fresh: true, parentMode: false, live: liveRevoked }), 'revoked');
});
