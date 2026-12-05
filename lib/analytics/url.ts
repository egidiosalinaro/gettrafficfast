/**
 * Comparable form of a page URL: no scheme, no port, no `www.`, no trailing
 * slash, no query, no fragment, lowercased. How Google's page rows are
 * matched to articles (`articleUrlMatcher` below), and the form
 * `public.normalize_article_url` stores in `article_urls.normalized_url`.
 */
export function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.hostname.toLowerCase().replace(/^www\./, "")}${path}`.toLowerCase();
  } catch {
    return trimmed.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  }
}

/**
 * ISO 639-1 language codes: what a locale segment (`/en/`, `/pt-br/`) may
 * start with. A two-letter folder that is not a language (`/go/`, `/qa/`
 * is one: Quechua is `qu`) is never treated as a locale.
 */
const LANGUAGES = new Set(
  (
    "aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy " +
    "da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz " +
    "ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt " +
    "lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu " +
    "rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts " +
    "tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu"
  ).split(" ")
);

/** A locale path segment: a language, optionally a region (`en`, `en-us`, `pt_br`, `zh-hans`). */
export function isLocaleSegment(segment: string): boolean {
  const match = /^([a-z]{2})(?:[-_]([a-z]{2}|[a-z]{4}))?$/.exec(segment.toLowerCase());
  return Boolean(match && LANGUAGES.has(match[1]));
}

/**
 * A normalised URL split around its locale segment: `acme.test/en/blog/x` is
 * `{ locale: "en", unlocalized: "acme.test/blog/x" }`; a URL with no locale
 * segment has `locale: null` and is its own unlocalized form. Pure.
 */
export function splitLocale(normalized: string): { locale: string | null; unlocalized: string } {
  const slash = normalized.indexOf("/");
  if (slash < 0) return { locale: null, unlocalized: normalized };
  const host = normalized.slice(0, slash);
  const segments = normalized.slice(slash + 1).split("/");
  if (segments.length < 2 || !isLocaleSegment(segments[0])) return { locale: null, unlocalized: normalized };
  return { locale: segments[0], unlocalized: `${host}/${segments.slice(1).join("/")}` };
}

/** An article as the matcher sees it: its current address and every earlier one. */
export interface ArticleUrlTarget {
  id: string;
  publishedUrl: string;
  /** Every other address it has been live at (`article_urls`). */
  aliases?: string[];
}

/** Which article a page belongs to, or null. */
export type ArticleUrlMatch = (page: string) => string | null;

/**
 * THE matcher from a page URL to an article of one site. Every reader of
 * Search Console pages goes through it: the daily page rows
 * (`groupRowsByArticle`), Push page 3's queries (`groupQueriesByArticle`),
 * the searches-per-page snapshot (`buildQuerySnapshot`).
 *
 * 1. Exact, normalised (`normalizeUrl`): an article's current address, then
 *    any of its aliases. A current address wins over another article's
 *    alias; an alias two articles share matches neither.
 * 2. Locale fallback, for a site that moved to (or from) locale-prefixed
 *    paths: a page `/<locale>/<rest>` matches an article known at `/<rest>`
 *    on the same host, and a page `/<rest>` matches an article known at
 *    `/<locale>/<rest>`, so Search Console's days before and after an i18n
 *    move land on one article. Never locale to a DIFFERENT locale
 *    (`/it/blog/x` is a translation, not `/en/blog/x`), and when the
 *    fallback finds two articles it matches neither: a click on the wrong
 *    article is worse than a missing one.
 *
 * Pure.
 */
export function articleUrlMatcher(articles: ArticleUrlTarget[]): ArticleUrlMatch {
  const current = new Map<string, string | null>();
  const alias = new Map<string, string | null>();
  // unlocalized key → article, for the article addresses WITH a locale; and
  // the plain key → article for the ones without.
  const localized = new Map<string, string | null>();
  const plain = new Map<string, string | null>();

  const put = (map: Map<string, string | null>, key: string, id: string) => {
    if (!key) return;
    const known = map.get(key);
    if (known === undefined) map.set(key, id);
    else if (known !== id) map.set(key, null); // ambiguous: matches nobody
  };

  for (const article of articles) {
    const keys = new Set<string>();
    const main = normalizeUrl(article.publishedUrl);
    if (main) {
      put(current, main, article.id);
      keys.add(main);
    }
    for (const raw of article.aliases ?? []) {
      const key = normalizeUrl(raw);
      if (!key || key === main) continue;
      put(alias, key, article.id);
      keys.add(key);
    }
    for (const key of keys) {
      const split = splitLocale(key);
      if (split.locale) put(localized, split.unlocalized, article.id);
      else put(plain, key, article.id);
    }
  }

  return (page: string) => {
    const key = normalizeUrl(page);
    if (!key) return null;
    const exact = current.get(key);
    if (exact !== undefined) return exact;
    const old = alias.get(key);
    if (old !== undefined) return old;
    const split = splitLocale(key);
    const fallback = split.locale ? plain.get(split.unlocalized) : localized.get(key);
    return fallback ?? null;
  };
}
