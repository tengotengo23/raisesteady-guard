import assert from 'node:assert/strict';
import test from 'node:test';
import { videoUntil, watchID } from '../../ext/background/video-pass.js';

const videoId = 'A0bc-def_G1', other = 'A0bc-def_G2';
const watch = 'https://www.youtube.com/watch?v=' + videoId;
const remainingMs = 420000;
const st = { videoRequests: true, videoPass: { videoId, remainingMs }, limits: { browseMin: 15, videoMin: 10 }, used: { browseSec: 150, videoSec: 60 } };
const now = 1_500_000;

test('an approved video can run only to the earlier of its own expiry and the finish timer',()=>{
  const finish = {until:now+60000};
  const timed = {...st, used:{browseSec:1200,videoSec:700}, finish};
  assert.equal(videoUntil(videoId, watch, timed, {finish}, now), finish.until);
  assert.equal(videoUntil(videoId, watch, {...timed,videoPass:{videoId,remainingMs:9000}}, {finish}, now), now+9000);
  assert.equal(videoUntil(videoId, watch, timed, {}, now), 0);
  assert.equal(videoUntil(videoId, watch, {...timed,finish:null}, {finish}, now), 0);
  assert.equal(videoUntil(other, watch, timed, {finish}, now), 0);
  assert.equal(videoUntil(videoId, watch, {...timed,bedtimeActive:true}, {finish}, now), 0);
});

test('the watch URL selects one unambiguous ID without a playlist', () => {
  assert.equal(watchID(watch), videoId);
  assert.equal(watchID('https://m.youtube.com/watch?v=' + videoId + '&t=31'), videoId);
  for (const url of [
    'https://youtube.com.example.org/watch?v=' + videoId,
    'http://www.youtube.com/watch?v=' + videoId,
    'https://www.youtube.com/shorts/' + videoId,
    watch + '&v=' + other, watch + '&list=abc', watch + '1',
    'https://www.youtube.com/embed/' + videoId, 'https://www.youtube.com/watch?v=invalid',
  ]) assert.equal(watchID(url), null, url);
});

test('a temporary video never turns into a site grant and missing or stale state cannot approve it', () => {
  assert.equal(videoUntil(videoId, watch, st, {}, now), now + remainingMs);
  assert.equal(videoUntil(other, watch, st, {}, now), 0);
  assert.equal(videoUntil(videoId, watch + '&list=abc', st, {}, now), 0);
  for (const bad of [0, -1, 900001, null, undefined, '20000', 1.5]) {
    assert.equal(videoUntil(videoId, watch, { ...st, videoPass: { videoId, remainingMs: bad } }, {}, now), 0);
  }
  for (const stale of [null, {}, { videoRequests: true }, { ...st, videoPass: { videoId: other, remainingMs } }]) {
    assert.equal(videoUntil(videoId, watch, stale, {}, now), 0);
  }
  assert.equal(st.allow, undefined);
});

test('all unrelated restrictions remain in force for the approved video', () => {
  for (const guard of [
    { paused: true }, { bedtime: true }, { homework: true }, { timeOver: true },
    { videoOver: true }, { topicDomains: ['youtube.com'] }, { block: ['youtube.com'] },
    { content: ['youtube.com'] }, { contentUrls: ['https://www.youtube.com/watch'] },
    { content: ['youtube.com'], allow: ['youtube.com'] }, { topicDomains: ['youtube.com'], allow: ['youtube.com'] },
  ]) assert.equal(videoUntil(videoId, watch, st, guard, now), 0, JSON.stringify(guard));
  for (const state of [{ paused: true }, { bedtimeActive: true }, { homework: true }, { setup: true }, { block: ['youtube.com'] }]) {
    assert.equal(videoUntil(videoId, watch, { ...st, ...state }, {}, now), 0, JSON.stringify(state));
  }
});

test('a new limit from the agent wins even before local rules refresh', () => {
  for (const latest of [{ limits: { browseMin: 1 } }, { used: { videoSec: 600 } }, { limits: null }, { used: null }]) {
    assert.equal(videoUntil(videoId, watch, { ...st, ...latest }, {}, now), 0);
  }
});
