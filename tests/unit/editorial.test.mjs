import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skipChannel, skipRecommendation } from '../../ext/background/recommendation-filter.js';
import { suitable } from '../../ext/background/discovery.js';
import { parseLearning } from '../../ext/background/domains.js';
import { reasonFor } from '../../ext/background/guard.js';

test('Do not suggest excluded sources, renamed videos or excluded subjects in any locale', () => {
  for (const title of ['NASA', 'How were the pyramids made?', 'Las pirámides de Guiza', 'Тайны пирамид', 'გიზის პირამიდები', '金字塔', 'Stonehenge', 'Прогулка по Луне', 'მთვარე', 'Alunizaje', '宇航员']) {
    assert.equal(skipRecommendation({title}), true, title);
    assert.equal(suitable({title},'9-12','en'), false, title);
  }
  for (const v of [{id:'CdlMjlFvXt4'}, {channelId:'UCwyVRKfytvjSF6q5s7noKZQ'}, {channel:'Mr. DeMaio'}, {handle:'@MrDeMaio'}, {desc:'science.nasa.gov'}, {keywords:['Giza']}, {transcript:'the Great Pyramid'}])
    assert(skipRecommendation({title:'A fresh title', ...v}));
  for (const title of ['Space to play', 'What a planetary gearbox does', 'В гастроном за хлебом', 'Protect our planet', 'Moonzy goes skating', 'Moonlight through a window'])
    assert(!skipRecommendation({title}), title);
});
test('Both shipped catalogues, bookmarks and channel lists obey the selection rules', () => {
  for (const dir of ['shared','ext/data']) {
    const data = name => JSON.parse(readFileSync(new URL('../../'+dir+'/'+name+'.json',import.meta.url)));
    for (const c of data('channels').channels) assert(!skipChannel(c));
    for (const [id,list] of Object.entries(data('videos').channels)) for (const v of list) assert(!skipRecommendation(v,id), v.id);
    for (const v of data('values-videos').videos) assert(!skipRecommendation(v),v.id);
    for (const folder of data('bookmarks').folders) for (const item of folder.items) assert(!skipRecommendation({title:JSON.stringify(item)}),item.url);
  }
});
// Owner's rule, 25 Dec 2026: "Keep this curation separate from family access controls."
test('Leaving a source out of the suggestions does not close its site in homework time or after the daily limit', () => {
  for (const dir of ['shared','ext/data']) {
    const learn = parseLearning(JSON.parse(readFileSync(new URL('../../'+dir+'/learning-domains.json',import.meta.url))).domains);
    for (const mode of ['homework','timeOver'])
      assert.equal(reasonFor('www.nasa.gov',{[mode]:true,learning:learn.hosts,learningPaths:learn.paths},'https://www.nasa.gov/'), null, dir+' '+mode);
  }
});
