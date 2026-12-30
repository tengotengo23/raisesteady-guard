import test from 'node:test';
import assert from 'node:assert/strict';
import { browserRegion } from '../../ext/ui/emergency.js';

test('A language without a region leaves the emergency country unselected', () => {
  const numbers = { US: 'test', GB: 'test', GE: 'test', RU: 'test' };
  for (const tags of [['ka'], ['en'], ['ru'], ['ka', 'en', 'ru'], ['en-Latn'], ['en-XX', 'ru']]) {
    assert.equal(browserRegion(tags, numbers, 'Etc/UTC', {}), '');
  }
  assert.equal(browserRegion(['ka', 'en-GB'], numbers), 'GB');
  assert.equal(browserRegion(['en-US'], numbers, 'Asia/Tbilisi', { 'Asia/Tbilisi': 'GE' }), 'GE');
});
