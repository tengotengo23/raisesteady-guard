// rules/suggest.json: real search-suggestion addresses are blocked, search result pages are not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rules = JSON.parse(readFileSync(new URL('../../ext/rules/suggest.json', import.meta.url), 'utf8'));

// declarativeNetRequest urlFilter as Chrome reads it: '||' anchors at the start of the host or a
// subdomain, '|' at the start or end, '^' is a separator (not a letter, digit, _ - . %) or the end,
// '*' is anything. Both urlFilter and regexFilter are case-insensitive by default.
function filterRegex(f) {
  let src = '';
  let i = 0;
  if (f.startsWith('||')) { src = '^[a-z][a-z0-9+.-]*://([^/?#]*\\.)?'; i = 2; }
  else if (f.startsWith('|')) { src = '^'; i = 1; }
  let end = '';
  let body = f.slice(i);
  if (body.endsWith('|')) { body = body.slice(0, -1); end = '$'; }
  for (const c of body) {
    if (c === '*') src += '.*';
    else if (c === '^') src += '([^a-z0-9_.%-]|$)';
    else src += c.replace(/[.+?${}()[\]\\/]/g, '\\$&');
  }
  return new RegExp(src + end, 'i');
}
const matchers = rules.map((r) => (r.condition.regexFilter ? new RegExp(r.condition.regexFilter, 'i') : filterRegex(r.condition.urlFilter)));
const blocked = (url) => matchers.some((m) => m.test(url));

test('suggest rules: block, priority 110, endpoints and pages', () => {
  const ids = new Set();
  for (const r of rules) {
    assert.equal(r.action.type, 'block');
    assert.equal(r.priority, 110, 'must beat the parent allow rule (100)');
    assert.ok(!ids.has(r.id), `duplicate id ${r.id}`);
    ids.add(r.id);
    for (const t of ['main_frame', 'sub_frame', 'xmlhttprequest', 'script', 'other', 'ping']) {
      assert.ok(r.condition.resourceTypes.includes(t), `rule ${r.id} misses ${t}`);
    }
  }
});

test('real suggestion addresses are blocked', () => {
  for (const u of [
    'https://www.google.com/complete/search?client=chrome-omni&q=ca',
    'https://www.google.ge/complete/search?q=ca&client=gws-wiz',
    'https://www.google.co.uk/complete/search?q=ca',
    'https://suggestqueries.google.com/complete/search?client=firefox&q=ca',
    'https://suggestqueries-clients6.youtube.com/complete/search?client=youtube&q=ca',
    'https://www.bing.com/AS/Suggestions?qry=ca&cvid=1',
    'https://api.bing.com/osjson.aspx?query=ca',
    'https://www.bing.com/osjson.aspx?query=ca',
    'https://duckduckgo.com/ac/?q=ca&type=list',
    'https://search.yahoo.com/sugg/gossip/gossip-us-ura/?command=ca',
    'https://ac.ecosia.org/autocomplete?q=ca&type=list',
    'https://suggest.yandex.ru/suggest-ff.cgi?part=ca',
    'https://yandex.ru/suggest/suggest-ya.cgi?part=ca',
    'https://search.brave.com/api/suggest?q=ca&rich=true&source=desktop',
    'https://www.startpage.com/suggestions?partner=apex&format=opensearch&q=ca',
    'https://www.startpage.com/cgi-bin/csuggest?query=ca&limit=10&format=json',
    'https://api.qwant.com/api/suggest/?q=ca&client=opensearch',
    'https://api.qwant.com/egp/suggest/?q=ca&client=opensearch',
  ]) assert.ok(blocked(u), `not blocked: ${u}`);
});

test('search result pages and look-alikes are not blocked', () => {
  for (const u of [
    'https://www.google.com/search?q=cats',
    'https://www.google.ge/search?q=cats',
    'https://www.bing.com/search?q=cats',
    'https://duckduckgo.com/?q=cats',
    'https://yandex.ru/search/?text=cats',
    'https://search.yahoo.com/search?p=cats',
    'https://www.ecosia.org/search?q=cats',
    'https://search.brave.com/search?q=cats',
    'https://www.startpage.com/do/search?q=cats',
    'https://www.qwant.com/?q=cats',
    'https://www.youtube.com/results?search_query=cats',
    'https://example.com/complete/search?q=x',
    'https://notbing.com/AS/Suggestions?qry=x',
    'https://myac.ecosia.org.example.com/',
  ]) assert.ok(!blocked(u), `blocked by mistake: ${u}`);
});
