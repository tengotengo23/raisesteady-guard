// Safe search and YouTube Restricted Mode, done with static rulesets (rules/safesearch.json,
// rules/yt-strict.json, rules/yt-moderate.json), plus which static rulesets are on for the band.

/** Which static rulesets should be on. Pure (unit-tested). */
export function wantedRulesets(cfg) {
  return {
    adult: true, gambling: true, bypass: true, safesearch: true,
    suggest: true, // P2-282: no search suggestions while typing, every band (rules/suggest.json)
    social: cfg.band.social !== 'feedfree', // the band comes only from the bundled bands, which all say 'block' since P2-294; the check stays for a band file that says 'feedfree'
    shortvideo: true, // P2-294: short-form video, every band, above the parent's Allow list (rules/shortvideo.json)
    ads: !!cfg.adblock, yt_ads: !!cfg.adblock,
    yt_strict: cfg.band.youtube !== 'moderate',
    yt_moderate: cfg.band.youtube === 'moderate',
  };
}

/** A Google search URL with SafeSearch on (the rules add it anyway). */
export function safeSearchUrl(q) {
  return 'https://www.google.com/search?' + new URLSearchParams({ q, safe: 'active' });
}

/** Enable and disable the static rulesets for the band and switches. */
export async function applyRulesets(api, cfg, manifestIds) {
  const want = wantedRulesets(cfg);
  let enabled = [];
  try { enabled = await api.declarativeNetRequest.getEnabledRulesets(); } catch { return; }
  const enable = [], disable = [];
  for (const [id, on] of Object.entries(want)) {
    if (!manifestIds.includes(id)) continue;
    if (on && !enabled.includes(id)) enable.push(id);
    if (!on && enabled.includes(id)) disable.push(id);
  }
  if (enable.length || disable.length) {
    await api.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });
  }
}
