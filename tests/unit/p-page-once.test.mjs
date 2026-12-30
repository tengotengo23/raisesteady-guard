// P2-418: a page allowed once and a site allowed for a while. Pure parts of guard.js and page-once.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRules, buildRules, reasonFor, effectiveLists, sweepTabs, RULE_ID } from '../../ext/background/guard.js';
import { inDomains } from '../../ext/background/domains.js';
import {
  pageTarget, docKey, sameDoc, isRoot, pageHostOk, visitRules, freeIds, liveFrom, liveSitesAt, nextExpiry, visitEnd,
  withoutBlockFor, heldUnder, hostSuffixes, inCategoryText, newKeyHex, importPageKey, pageRef,
  PAGE_PRIORITY, VISIT_RULE_BASE, LIVE_MAX_MS,
} from '../../ext/background/page-once.js';

const SITE = 'games.kgtest.example';
const PAGE = `https://${SITE}/science/levers`;

test('a restored browser enforces the saved block before the worker starts, even under a broader allow', async () => {
  const disk = new Map(), session = new Map([[5000, { id: 5000 }]]);
  const update = (map) => async ({ removeRuleIds = [], addRules = [] }) => {
    for (const id of removeRuleIds) map.delete(id);
    for (const r of addRules) map.set(r.id, r);
  };
  const api = { declarativeNetRequest: {
    getDynamicRules: async () => [...disk.values()], updateDynamicRules: update(disk),
    getSessionRules: async () => [...session.values()], updateSessionRules: update(session),
  } };
  const top = (host, rules) => rules.filter(({condition:c}) => c?.resourceTypes.includes('main_frame') &&
    inDomains(host, c.requestDomains) && !inDomains(host, c.excludedRequestDomains)).sort((a, b) => b.priority - a.priority)[0];
  const sub = 'chat.' + SITE;
  for (const block of [[SITE, sub], ['kgtest.example', sub]]) {
    const base = { block, allow: ['kgtest.example'], content: ['other.example'] };
    await applyRules(api, { ...base, live: [SITE, 'other.example'] });
    const both = [...disk.values(), ...session.values()];
    assert.equal(top(SITE, both).action.type, 'allow');
    assert.equal(top(SITE, both).priority, 100, 'search and video rules must still win');
    assert.equal(top(sub, both).action.type, 'redirect');
    assert.equal(top(SITE, [...disk.values()])?.action.type, 'redirect', 'saved block at startup');
    assert.equal(top('other.example', [...disk.values()])?.action.type, 'redirect', 'saved content check at startup');
    await applyRules(api, base);
    assert.deepEqual([...session.keys()], [5000], 'revoke just the site rules, leaving visits intact');
  }
});

test('page visits admit read-only page loads and static resources from the exact host', () => {
  const url = `https://www.${SITE}/science/levers`;
  const [https, http, assets] = visitRules([5000, 5001, 5002], 7, url, SITE);
  for (const rule of [https, http, assets]) assert.deepEqual(rule.condition.requestMethods, ['get']);
  assert.deepEqual(assets.condition.initiatorDomains, ['www.' + SITE]);
  assert.equal(assets.condition.urlFilter, '|https://www.' + SITE + '/');
  for (const type of ['object', 'xmlhttprequest', 'websocket', 'other', 'sub_frame']) {
    assert.ok(!assets.condition.resourceTypes.includes(type), type);
  }
});

test('page requests reject hidden ports and hosts carrying Restricted Mode headers', () => {
  for (const u of [`https://${SITE}:8443/science/levers`, 'https://youtube.googleapis.com/play',
    'https://youtubei.googleapis.com/play']) assert.equal(pageTarget(u), null);
});

test('learning paths cannot reopen a blocked host when homework or a time limit ends a visit', () => {
  for (const rule of ['homework', 'timeOver']) {
    const s = { [rule]: true, block: [SITE], learningPaths: [{ host: SITE, path: '/science' }] };
    assert.equal(reasonFor(SITE, s, PAGE), 'parent');
    const learn = buildRules(s).find(x => x.id === RULE_ID.learnPath);
    assert.ok(!learn || inDomains(SITE, learn.condition.excludedRequestDomains));
  }
});

test('an active visit must still be used, for its own host, and within the latest deadline', () => {
  const v = { ref: 'a'.repeat(32), host: SITE, at: 1000, until: 99999 };
  const grant = { ref: v.ref, domain: SITE, used: true, until: 6000 };
  const end = (page, now = 5000) => visitEnd(v, { now, fresh: true, live: { at: 2000, pages: [page] } });
  assert.equal(end(grant), null);
  assert.equal(end({ ...grant, used: false }), 'revoked');
  assert.equal(end({ ...grant, domain: 'other.example' }), 'revoked');
  assert.equal(end(grant, 6000), 'expired');
});

test('effectiveLists: without live sites the saved lists stay as they are', () => {
  const l = effectiveLists({ allow: ['ok.example', 'bad.example'], block: ['bad.example', SITE] });
  assert.deepEqual(l, { rest: ['bad.example', SITE], lifted: [], held: [], allow: ['ok.example'] });
});

test('effectiveLists: a live site leaves the block list, and only that site of a broader entry', () => {
  assert.deepEqual(effectiveLists({ block: [SITE], live: [SITE] }), { rest: [], lifted: [], held: [], allow: [SITE] });
  const broad = effectiveLists({ block: ['kgtest.example'], live: [SITE] });
  assert.deepEqual(broad.rest, ['kgtest.example']);
  assert.deepEqual(broad.lifted, [SITE]);
  const inside = effectiveLists({ block: ['chat.kgtest.example', 'kgtest.example'], live: ['kgtest.example'] });
  assert.deepEqual(inside.held, ['chat.kgtest.example'], 'an entry strictly inside a live site still holds');
  assert.deepEqual(inside.rest, []);
  assert.deepEqual(effectiveLists({ live: ['nodot', '', null, 'localhost', SITE, SITE] }).allow, [SITE], 'invalid and duplicate entries are ignored');
});

test('buildRules: no live sites means exactly the rules from before', () => {
  const s = { allow: ['ok.example'], block: [SITE, 'kgtest.example'], learning: ['khanacademy.org'], homework: true, timeOver: true };
  assert.deepEqual(buildRules({ ...s, live: [] }), buildRules(s));
});

test('buildRules: a site open for a while joins the allow rule at 100 and leaves the block rule', () => {
  const r = buildRules({ block: ['kgtest.example', 'chat.games.kgtest.example'], live: [SITE] });
  const allow = r.find((x) => x.id === RULE_ID.allow);
  assert.equal(allow.priority, 100);
  assert.ok(allow.condition.requestDomains.includes(SITE));
  assert.ok(!r.some((x) => x.priority > 100 && x.action.type === 'allow' && (x.condition.requestDomains || []).includes(SITE)), 'never above safe search (110) or Restricted Mode (120)');
  const main = r.find((x) => x.id === RULE_ID.blockMain);
  assert.deepEqual(main.condition.requestDomains, ['kgtest.example']);
  assert.deepEqual(main.condition.excludedRequestDomains, [SITE]);
  const held = r.find((x) => x.id === RULE_ID.heldMain);
  assert.deepEqual(held.condition.requestDomains, ['chat.games.kgtest.example'], 'a page blocked inside the site stays blocked');
  assert.equal(held.priority, 160);
  const same = buildRules({ block: [SITE], live: [SITE] });
  assert.ok(!same.some((x) => x.id === RULE_ID.blockMain || x.id === RULE_ID.blockSub), 'nothing left to block');
});

test('buildRules: homework time, the daily limit and the video limit still win over a live site', () => {
  const hw = buildRules({ block: [SITE], live: [SITE], homework: true, learning: ['khanacademy.org'] }).find((x) => x.id === RULE_ID.homework);
  assert.ok(!hw.condition.excludedRequestDomains.includes(SITE), 'homework looks at the saved lists only');
  const time = buildRules({ block: [SITE], live: [SITE], timeOver: true }).find((x) => x.id === RULE_ID.time);
  assert.ok(time && time.priority > 100 && !time.condition.excludedRequestDomains.includes(SITE));
  const video = buildRules({ live: ['youtube.com'], videoOver: true }).find((x) => x.id === RULE_ID.videoMain);
  assert.ok(video.priority > 100 && video.condition.requestDomains.includes('youtube.com'));
});

test('reasonFor mirrors the rules for live sites', () => {
  assert.equal(reasonFor(SITE, { block: [SITE] }), 'parent');
  assert.equal(reasonFor(SITE, { block: [SITE], live: [SITE] }), null);
  assert.equal(reasonFor(SITE, { block: ['kgtest.example'], live: [SITE] }), null);
  assert.equal(reasonFor('other.kgtest.example', { block: ['kgtest.example'], live: [SITE] }), 'parent', 'another host stays blocked');
  assert.equal(reasonFor('chat.' + SITE, { block: ['chat.' + SITE, SITE], live: [SITE] }), 'parent');
  assert.equal(reasonFor(SITE, { block: [SITE], live: [SITE], homework: true }), 'homework');
  assert.equal(reasonFor(SITE, { block: [SITE], live: [SITE], timeOver: true }), 'time');
  assert.equal(reasonFor('youtube.com', { live: ['youtube.com'], videoOver: true }), 'video');
  assert.equal(reasonFor(SITE, { block: [SITE], live: [SITE], content: [SITE] }), null, 'an allowed site skips the content list, as the allow rule does');
});

test('sweepTabs: keep() spares a tab, never when a page is shown to everyone (as)', async () => {
  const tabs = [{ id: 1, url: PAGE }, { id: 2, url: `https://${SITE}/games` }];
  const moved = [];
  const api = { tabs: { query: async () => tabs, update: async (id, { url }) => { moved.push([id, url]); } }, runtime: { getURL: (p) => 'ext://' + p } };
  const host = (u) => new URL(u).hostname;
  await sweepTabs(api, { block: [SITE] }, host, null, null, (t, why) => t.id === 1 && why === 'parent');
  assert.deepEqual(moved.map((m) => m[0]), [2]);
  moved.length = 0;
  await sweepTabs(api, { block: [SITE] }, host, null, 'handoff', () => true);
  assert.deepEqual(moved.map((m) => m[0]), [1, 2]);
});

test('pageTarget: one exact page, without tracking, never a root, a query or a guarded host', () => {
  assert.deepEqual(pageTarget(`https://www.${SITE}/science/levers?utm_source=x&fbclid=y#top`),
    { url: `https://www.${SITE}/science/levers`, host: SITE, path: '/science/levers' });
  assert.deepEqual(pageTarget(`http://${SITE}/science/levers`), { url: `http://${SITE}/science/levers`, host: SITE, path: '/science/levers' });
  for (const bad of [
    `https://${SITE}/`, `https://${SITE}`, `https://${SITE}/search?q=levers`, `https://ana:pw@${SITE}/science/levers`,
    `ftp://${SITE}/science/levers`, `https://${SITE}/a*b`, `https://${SITE}/` + 'x'.repeat(200), 'not a url', '', null,
    'https://www.youtube.com/watch', 'https://chatgpt.com/c/1', 'https://www.bing.com/maps/levers', 'https://googleapis.com/x',
  ]) assert.equal(pageTarget(bad), null, String(bad).slice(0, 60));
});

test('docKey and sameDoc: one document over http or https, without its fragment or tracking', () => {
  assert.equal(docKey(`${PAGE}?utm_campaign=a#x`), PAGE);
  assert.ok(sameDoc(PAGE, `http://${SITE}/science/levers#part`));
  assert.ok(sameDoc(`${PAGE}?gclid=1`, PAGE));
  assert.ok(!sameDoc(PAGE, `https://${SITE}/science/levers2`));
  assert.ok(!sameDoc(PAGE, `https://${SITE}/science/levers?page=2`));
  assert.ok(!sameDoc(PAGE, `https://other.kgtest.example/science/levers`));
  assert.ok(!sameDoc(null, null), 'nothing is never the same page');
  assert.ok(!sameDoc('chrome-extension://abc/pages/blocked.html', PAGE));
});

test('isRoot: a home page asks for the whole site; any path or real query does not', () => {
  for (const u of [`https://${SITE}/`, `http://${SITE}`, `https://${SITE}/?utm_source=x#top`, `https://www.${SITE}/`]) assert.equal(isRoot(u), true, u);
  for (const u of [PAGE, `https://${SITE}/?q=levers`, `https://${SITE}/index.html`, 'chrome-extension://abc/', 'not a url', null]) assert.equal(isRoot(u), false, String(u));
});

test('pageHostOk: no video, AI or search host, and no host above one', () => {
  for (const h of ['youtube.com', 'm.youtube.com', 'chatgpt.com', 'google.com', 'www.google.co.uk', 'bing.com', 'googleapis.com']) assert.equal(pageHostOk(h), false, h);
  for (const h of [SITE, 'kgtest.example', 'bbc.co.uk']) assert.equal(pageHostOk(h), true, h);
});

test('visitRules: the exact page in one tab, at 165, and only what it loads from its own host', () => {
  const r = visitRules([5000, 5001, 5002], 7, `https://www.${SITE}/science/levers`, SITE, ['chat.' + SITE]);
  assert.equal(r.length, 3);
  assert.ok(r.every((x) => x.priority === PAGE_PRIORITY && x.action.type === 'allow' && x.condition.tabIds.length === 1 && x.condition.tabIds[0] === 7));
  assert.deepEqual(r.slice(0, 2).map((x) => x.condition.urlFilter), [`|https://www.${SITE}/science/levers|`, `|http://www.${SITE}/science/levers|`]);
  assert.ok(r.slice(0, 2).every((x) => x.condition.isUrlFilterCaseSensitive === true && x.condition.resourceTypes.join() === 'main_frame'));
  assert.deepEqual(r[2].condition.requestDomains, [SITE]);
  assert.deepEqual(r[2].condition.excludedRequestDomains, ['chat.' + SITE]);
  assert.ok(!r[2].condition.resourceTypes.includes('main_frame') && !r[2].condition.resourceTypes.includes('sub_frame'), 'never another document');
  assert.ok(!r.some((x) => x.action.type === 'allowAllRequests'));
  assert.ok(!('excludedRequestDomains' in visitRules([1, 2, 3], 7, PAGE, SITE)[2].condition));
  assert.ok(PAGE_PRIORITY > 160 && PAGE_PRIORITY < 200, 'above the parent block, below the daily limit');
});

test('freeIds: three free ids in a row from the base', () => {
  assert.deepEqual(freeIds([]), [VISIT_RULE_BASE, VISIT_RULE_BASE + 1, VISIT_RULE_BASE + 2]);
  assert.deepEqual(freeIds([5000, 5001, 5002]), [5003, 5004, 5005]);
  assert.deepEqual(freeIds([5001]), [5003, 5004, 5005]);
  assert.deepEqual(freeIds([1, 2, 5003]), [5000, 5001, 5002]);
});

test('liveFrom: checked grants, at most an hour from the agent answer', () => {
  const now = 1_000_000;
  const ref = 'a'.repeat(32);
  const l = liveFrom({
    sites: [{ site: SITE, remainingMs: 60000 }, { site: 'nodot', remainingMs: 60000 }, { site: 'x.example', remainingMs: 0 },
      { site: 'y.example', remainingMs: -5 }, { site: 'long.example', remainingMs: 7200000 }, null],
    pages: [{ ref, domain: SITE, remainingMs: 1000, used: true }, { ref: 'XYZ', domain: SITE, remainingMs: 1000 }, { ref, domain: '', remainingMs: 1000 }],
  }, now);
  assert.deepEqual(l.sites, [{ site: SITE, until: now + 60000 }, { site: 'long.example', until: now + LIVE_MAX_MS }]);
  assert.deepEqual(l.pages, [{ ref, domain: SITE, until: now + 1000, used: true }]);
  assert.equal(l.at, now);
  assert.deepEqual(liveFrom({}, now), { sites: [], pages: [], at: now }, 'an older agent sends neither');
  assert.deepEqual(liveFrom(null, now), { sites: [], pages: [], at: now });
});

test('liveSitesAt: a site ends with its time, and every site ends when the clock goes back', () => {
  const live = { sites: [{ site: SITE, until: 10_000_000 }, { site: 'old.example', until: 5_000_000 }], pages: [], at: 4_000_000 };
  assert.deepEqual(liveSitesAt(live, 6_000_000), [SITE]);
  assert.deepEqual(liveSitesAt(live, 10_000_000), []);
  assert.deepEqual(liveSitesAt(live, 4_000_000 - 30_000), [SITE, 'old.example'], 'a small clock step is fine');
  assert.deepEqual(liveSitesAt(live, 4_000_000 - 120_000), []);
  assert.deepEqual(liveSitesAt(null, 1), []);
});

test('nextExpiry: the earliest end still ahead', () => {
  const live = { sites: [{ site: SITE, until: 900 }, { site: 'b.example', until: 300 }], pages: [], at: 0 };
  assert.equal(nextExpiry(live, [{ until: 500 }, { until: 100 }], 200), 300);
  assert.equal(nextExpiry(live, [], 1000), 0);
  assert.equal(nextExpiry(null, null, 0), 0);
});

test('visitEnd: an adult, a silent agent, the end of time, a clock set back and a parent taking it back', () => {
  const ref = 'b'.repeat(32);
  const v = { ref, at: 1000, until: 100_000 };
  const live = { at: 2000, pages: [{ ref }] };
  assert.equal(visitEnd(v, { now: 5000, fresh: true, parentMode: false, live }), null);
  assert.equal(visitEnd(v, { now: 5000, fresh: true, parentMode: true, live }), 'parent-mode');
  assert.equal(visitEnd(v, { now: 5000, fresh: false, parentMode: false, live }), 'offline');
  assert.equal(visitEnd(v, { now: 100_000, fresh: true, parentMode: false, live }), 'expired');
  assert.equal(visitEnd({ ...v, at: 500_000 }, { now: 1000, fresh: true, parentMode: false, live }), 'expired', 'the clock went back');
  assert.equal(visitEnd(v, { now: 5000, fresh: true, parentMode: false, live: { at: 2000, pages: [] } }), 'revoked');
  assert.equal(visitEnd(v, { now: 5000, fresh: true, parentMode: false, live: { at: 900, pages: [] } }), null, 'an answer from before the visit says nothing');
});

test('withoutBlockFor and heldUnder: only the parent block for this host is set aside', () => {
  const s = { block: [SITE, 'kgtest.example', 'chat.' + SITE, 'other.example'], allow: ['a.example'] };
  assert.deepEqual(withoutBlockFor(s, SITE).block, ['chat.' + SITE, 'other.example']);
  assert.deepEqual(withoutBlockFor(s, SITE).allow, ['a.example']);
  assert.deepEqual(s.block.length, 4, 'the state itself is unchanged');
  assert.deepEqual(heldUnder(s.block, SITE), ['chat.' + SITE]);
  assert.deepEqual(heldUnder(undefined, SITE), []);
  assert.equal(reasonFor(SITE, withoutBlockFor({ block: [SITE], content: [SITE] }, SITE)), 'content', 'the page check still counts');
});

test('inCategoryText: the host or a domain above it, as a whole quoted name', () => {
  assert.deepEqual(hostSuffixes(SITE), [SITE, 'kgtest.example']);
  const text = '[{"condition":{"requestDomains":["kgtest.example","casino.example"]}}]';
  assert.equal(inCategoryText(text, SITE), true);
  assert.equal(inCategoryText(text, 'xkgtest.example'), false);
  assert.equal(inCategoryText(text, 'example'), false);
  assert.equal(inCategoryText('', SITE), false);
});

test('pageRef: the same page gives the same reference under one key, and nothing about the address', async () => {
  const raw = newKeyHex();
  assert.match(raw, /^[0-9a-f]{64}$/);
  const key = await importPageKey(raw);
  const a = await pageRef(key, PAGE);
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(await pageRef(key, PAGE), a);
  assert.notEqual(await pageRef(key, PAGE + '2'), a);
  assert.notEqual(await pageRef(await importPageKey(newKeyHex()), PAGE), a, 'a new browser session gives new references');
  assert.ok(!a.includes('levers'));
});
