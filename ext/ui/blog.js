// Parent-only, public blog index. Extract structured data without executing, inserting or loading the remote HTML.
import { readCapped, validDate, localToday, isStale, MAX_ITEMS, TIMEOUT, RETRY } from './news.js';

const MAX_INDEX = 256 * 1024;
export const blogURL = lang => 'https://raisesteady.com' + (['ka','ru'].includes(lang) ? '/' + lang : '') + '/blogs';

function validPost(it, base, today) {
  return typeof it?.title === 'string' && it.title.trim() && [...it.title].length <= 180 &&
    !/[\u0000-\u001f\u007f-\u009f<>\u2028\u2029]/.test(it.title) &&
    validDate(it.date) && it.date <= today && typeof it.link === 'string' && it.link.startsWith(base) &&
    /^[a-z0-9][a-z0-9-]{0,139}$/.test(it.link.slice(base.length));
}

export function cachedPosts(lang, cache, today = localToday()) {
  if (cache?.lang !== lang || !Array.isArray(cache.articles)) return [];
  return cache.articles.filter(it => validPost(it, blogURL(lang) + '/', today) &&
    typeof it.id === 'string' && /^post-[0-9a-f]{24}$/.test(it.id)).slice(0, MAX_ITEMS);
}

export async function parsePosts(html, lang, today = localToday()) {
  if (typeof html !== 'string' || new TextEncoder().encode(html).length > MAX_INDEX) return null;
  const base = blogURL(lang) + '/';
  for (const [, script] of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let list;
    try { list = JSON.parse(script); } catch { continue; }
    if (list?.['@type'] !== 'CollectionPage' || !Array.isArray(list.hasPart)) continue;
    const seen = new Set(), articles = [];
    for (const post of list.hasPart) {
      if (post?.['@type'] !== 'BlogPosting') continue;
      const item = { title: post.headline, link: post.url, date: post.datePublished };
      if (!validPost(item, base, today) || seen.has(item.link)) continue;
      seen.add(item.link);
      articles.push(item);
    }
    if (!articles.length && list.hasPart.length) continue;
    articles.sort((a, b) => b.date.localeCompare(a.date));
    return Promise.all(articles.slice(0, MAX_ITEMS).map(async (it) => {
      const slug = it.link.slice(base.length);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(slug));
      const id = 'post-' + Array.from(new Uint8Array(digest).slice(0, 12), b => b.toString(16).padStart(2, '0')).join('');
      return { ...it, id };
    }));
  }
  return null;
}

export async function refreshBlog(lang, cache, storage, fetchFn = globalThis.fetch) {
  const now = Date.now();
  if (cache?.lang === lang && (!isStale(cache, now) || (now >= cache.tried && now - cache.tried < RETRY))) return false;
  const old = cache?.lang === lang ? cache : {};
  if ((await storage.get('newsChoice')).newsChoice !== 'on') return false;
  await storage.set({ blogCache: { ...old, lang, tried: now } });
  try {
    const res = await fetchFn(blogURL(lang), {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT)
    });
    if (res.status !== 200 || Number(res.headers?.get('content-length')) > MAX_INDEX) return false;
    const articles = await parsePosts(await readCapped(res, MAX_INDEX), lang);
    if (!articles || (await storage.get('newsChoice')).newsChoice !== 'on') return false;
    await storage.set({ blogCache: { lang, articles, fetched: Date.now() } });
    return true;
  } catch { return false; }
}
