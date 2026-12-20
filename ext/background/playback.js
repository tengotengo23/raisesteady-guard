// Only in-memory observations, never included in persisted browsing counters.
import { watchID } from './video-pass.js';

export function observePlayer(previous, sender, now, enabled) {
  if (!enabled || sender.frameId !== 0 || !sender.tab?.active) return null;
  const id = watchID(sender.tab.url);
  if (!id || id !== watchID(sender.url)) return null;
  const same = previous?.id === id && now >= previous.at && now - previous.at <= 22000;
  return { id, since: same ? previous.since : now, at: now };
}

export function playedID(sample, now) {
  return sample && now >= sample.at && now - sample.at <= 20000 && sample.at - sample.since >= 10000 ? sample.id : null;
}
