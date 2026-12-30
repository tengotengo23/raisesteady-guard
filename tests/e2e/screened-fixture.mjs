import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A channel can be removed at review. Require a real positive fixture in
// the current age-specific list and fail if the lists no longer intersect.
export function screenedFixture(ext, choices) {
  const {channels} = JSON.parse(readFileSync(join(ext, 'data', 'videos.json'), 'utf8'));
  const allowed = new Set(choices.videos.filter(id => !choices.blocked.includes(id)));
  if (!choices.screenedOnly || !allowed.size) throw Error('Screening inactive or empty');
  for (const {id} of choices.channels) {
    const video = channels[id]?.find(v => allowed.has(v.id));
    if (video) return {channel:id, video};
  }
  throw Error('Missing screened search fixture');
}
