// Our own small i18n: loads i18n/<area>.<lang>.json, falls back to English per key.
// Language = the browser UI language when we have it, else en. Works in pages and the background.

import { APP_NAME } from './brand.js';

export const LANGS = ['en', 'ka', 'ru']; // add 'es', 'zh' here once their files exist

const api = globalThis.browser ?? globalThis.chrome;
const shortLang = (l) => String(l || '').toLowerCase().split(/[-_]/)[0];

/** Resolve app language from browser UI language, acceptLanguages, and navigator languages. */
export function resolveUiLang({ uiLanguage, acceptLanguages, navLanguages, navLanguage } = {}) {
  const ui = shortLang(uiLanguage);
  if (ui && ui !== 'en' && LANGS.includes(ui)) return ui;
  for (const list of [acceptLanguages, navLanguages]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const s = shortLang(raw);
      if (LANGS.includes(s)) return s;
    }
  }
  const nav = shortLang(navLanguage);
  if (LANGS.includes(nav)) return nav;
  if (LANGS.includes(ui)) return ui;
  return 'en';
}

export function uiLang() {
  let uiLanguage = '';
  try { uiLanguage = api.i18n.getUILanguage(); } catch { uiLanguage = ''; }
  const nav = globalThis.navigator;
  return resolveUiLang({
    uiLanguage,
    navLanguages: nav && nav.languages,
    navLanguage: nav && nav.language,
  });
}

async function readAcceptLanguages() {
  try {
    const fn = api?.i18n?.getAcceptLanguages;
    if (typeof fn !== 'function') return null;
    return await new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(Array.isArray(v) ? v : null); } };
      const timer = setTimeout(() => done(null), 250);
      const finish = (v) => { clearTimeout(timer); done(v); };
      try {
        const ret = fn.call(api.i18n, finish);
        if (ret && typeof ret.then === 'function') ret.then(finish, () => finish(null));
      } catch {
        try {
          const ret = fn.call(api.i18n);
          if (ret && typeof ret.then === 'function') ret.then(finish, () => finish(null));
          else finish(ret);
        } catch { finish(null); }
      }
    });
  } catch { return null; }
}

export async function detectUiLang() {
  let uiLanguage = '';
  try { uiLanguage = api.i18n.getUILanguage(); } catch { uiLanguage = ''; }
  const acceptLanguages = await readAcceptLanguages();
  const nav = globalThis.navigator;
  return resolveUiLang({
    uiLanguage,
    acceptLanguages,
    navLanguages: nav && nav.languages,
    navLanguage: nav && nav.language,
  });
}

async function load(area, lang) {
  try {
    const r = await fetch(api.runtime.getURL(`i18n/${area}.${lang}.json`));
    return r.ok ? await r.json() : {};
  } catch { return {}; }
}

/** Returns t(key, vars). {name} in a string is replaced by vars.name; {app} by the display name. */
export async function loadI18n(area = 'core', lang = null) {
  const chosen = lang || await detectUiLang();
  const resolved = LANGS.includes(chosen) ? chosen : 'en';
  const [en, own] = await Promise.all([load(area, 'en'), resolved === 'en' ? null : load(area, resolved)]);
  const dict = { ...en, ...(own || {}) };
  const t = (key, vars = {}) => {
    const s = dict[key] ?? key;
    return String(s).replace(/\{(\w+)\}/g, (m, k) => (k === 'app' ? APP_NAME : vars[k] != null ? String(vars[k]) : m));
  };
  t.lang = resolved;
  t.has = (key) => key in dict;
  return t;
}

/** Fill [data-i18n] text, [data-i18n-attr="placeholder:key;aria-label:key"] and the page lang. */
export function applyI18n(t, root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of el.dataset.i18nAttr.split(';')) {
      const [attr, key] = pair.split(':').map((x) => x.trim());
      if (attr && key) el.setAttribute(attr, t(key));
    }
  }
  if (root === document) document.documentElement.lang = t.lang;
}

/** "1 h 5 min" / "45 min" in the page language. */
export function fmtMinutes(t, sec) {
  const m = Math.max(0, Math.ceil(sec / 60));
  if (m < 60) return t('minShort', { n: m });
  const h = Math.floor(m / 60), r = m % 60;
  return r ? t('hourMinShort', { h, m: r }) : t('hourShort', { h });
}
