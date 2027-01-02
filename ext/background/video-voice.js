// Permission for a short-lived local tool. Check Guard's own view of this tab,
// not any URL, transcript or player identifier supplied by the content script.
import { hostOf, inDomains, isLocalHost } from './domains.js';
import { reasonFor } from './guard.js';
import { sensitiveRoute } from './searches.js';

export function voiceAllowed(sender, state, helplines, ready) {
  if (!ready || !state || sender.frameId !== 0 || !sender.tab?.active || sender.tab.incognito ||
      sender.tab.url !== sender.url || state.bedtime || state.paused || state.timeOver || state.videoOver ||
      state.homework || state.finish?.until || state.setup) return false;
  try {
    const u = new URL(sender.url), host = hostOf(sender.url);
    if (u.protocol !== 'https:' || u.username || u.password || !host || isLocalHost(host) ||
        !host.includes('.') || /(?:\.local|\.internal|\.localhost|\.\d+)\.?$/i.test(host) ||
        inDomains(host, helplines || []) || sensitiveRoute(sender.url)) return false;
    if (/(?:^|\.)(?:youtube\.com|youtube-nocookie\.com)$/i.test(host) &&
        !/^\/(?:watch|live)(?:\/|$)/.test(u.pathname)) return false;
    return !reasonFor(host, state, sender.url);
  } catch { return false; }
}

const labels = ['Title','Source','Target','Input','CC','Audio','Original','Voice','Start','Stop',
  'Close','Starting','Ready','Listen','Error','Pack','Wait','NoVoice','NoAudio','NoPair','Note',
  'Read','Captions','Preparing','Install','Publisher','Show','Done','Quiet','Local','Back'];
export function voiceLabels(t) {
  return Object.fromEntries(labels.map(k => [k, t('dub' + k)]));
}
