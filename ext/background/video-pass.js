// Parent video permissions are ephemeral. Never mix them into the site's
// Allow list, the recommendation pool, browser rules or persistent storage.
import { reasonFor } from './guard.js';
import { hostOf, inDomains } from './domains.js';
import { limitStatus } from './usage.js';

export const validVideoID = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id);

export function watchID(url) {
  try {
    const u = new URL(url);
    if (!['https://www.youtube.com', 'https://youtube.com', 'https://m.youtube.com'].includes(u.origin)
      || u.pathname !== '/watch' || u.username || u.password || u.searchParams.has('list')) return null;
    const ids = u.searchParams.getAll('v');
    return ids.length === 1 && validVideoID(ids[0]) ? ids[0] : null;
  } catch { return null; }
}

// The pass lifts only the age catalogue gate for a single video. Recheck an
// authenticated agent response every time. Missing, stale and wrong IDs fail.
export function videoUntil(videoId, url, st, guard, now = Date.now()) {
  const pass = st?.videoPass;
  if (st?.videoRequests !== true || !pass || pass.videoId !== videoId || !validVideoID(videoId) || watchID(url) !== videoId) return 0;
  if (!Number.isInteger(pass.remainingMs) || pass.remainingMs <= 0 || pass.remainingMs > 900000) return 0;
  if (!guard || guard.timeOver || guard.videoOver || guard.homework || st.setup || st.bedtimeActive || st.paused || st.homework) return 0;
  // A parent may have changed limits since the last sync, or another
  // browser may have used the remaining minutes.
  if (!st.used || !st.limits) return 0;
  const limits = limitStatus(st.used, { ...st.limits, extraMin: st.extraMin });
  let end = now + pass.remainingMs;
  if (limits.timeOver || limits.videoOver) {
    // A parent-approved video still needs both a live ID pass and time.
    const until = st.finish?.until;
    if (!Number.isSafeInteger(until) || until <= now || until > now + 300000 ||
        !guard.finish?.until || guard.finish.until <= now ||
        (limits.timeOver && !st.limits.browseMin) || (limits.videoOver && !st.limits.videoMin)) return 0;
    end = Math.min(end,until,guard.finish.until);
  }
  const host = hostOf(url);
  if (inDomains(host, st.block) || reasonFor(host, { ...guard, allow: [] }, url)) return 0;
  return end;
}
