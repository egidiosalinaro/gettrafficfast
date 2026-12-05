import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeUrl, type ArticleUrlTarget } from "./url";

/**
 * Every address an article has been live at (`article_urls`, migration
 * `20261205130000_article_urls.sql`; docs/ANALYTICS.md "Moved pages").
 *
 * Written by the database (a trigger keeps every `published_url` an article
 * has had) and by the redirect follower (lib/lifecycle/url-check.ts: the
 * address a permanent redirect moved the page to, and each check's answer).
 * Read by the Search Console matcher (`loadArticleUrlTargets` →
 * `articleUrlMatcher`), the article view and `get_article`
 * (`loadArticleLiveUrl`), and `get_business` (`loadSiteUrlHealth`).
 *
 * The table may not exist yet where the migration has not been applied:
 * every reader then answers as if no alias were known (the current
 * `published_url` still matches), and logs it once per call.
 */

export const ARTICLE_URLS_TABLE = "article_urls";

export const ARTICLE_URL_SOURCES = ["published", "redirect", "canonical", "manual"] as const;
export type ArticleUrlSource = (typeof ARTICLE_URL_SOURCES)[number];

export const URL_CHECK_RESULTS = [
  "ok",
  "moved",
  "temporary_redirect",
  "other_domain",
  "not_found",
  "gone",
  "too_many_redirects",
  "error",
] as const;
export type UrlCheckResult = (typeof URL_CHECK_RESULTS)[number];

export interface ArticleUrlRow {
  articleId: string;
  url: string;
  source: ArticleUrlSource;
  firstSeen: string | null;
  lastSeen: string | null;
  checkedAt: string | null;
  checkResult: UrlCheckResult | null;
  httpStatus: number | null;
  redirectTo: string | null;
}

type Row = Record<string, unknown>;
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

export const ARTICLE_URL_COLUMNS = "article_id, url, source, first_seen, last_seen, checked_at, check_result, http_status, redirect_to";

export function mapArticleUrlRow(row: Row): ArticleUrlRow {
  const source = str(row.source);
  const result = str(row.check_result);
  return {
    articleId: row.article_id as string,
    url: str(row.url) ?? "",
    source: (ARTICLE_URL_SOURCES as readonly string[]).includes(source ?? "") ? (source as ArticleUrlSource) : "published",
    firstSeen: str(row.first_seen),
    lastSeen: str(row.last_seen),
    checkedAt: str(row.checked_at),
    checkResult: (URL_CHECK_RESULTS as readonly string[]).includes(result ?? "") ? (result as UrlCheckResult) : null,
    httpStatus: num(row.http_status),
    redirectTo: str(row.redirect_to),
  };
}

const PAGE = 1000;
/** A site's alias rows read at most: far above any site's article count. */
const MAX_ROWS = 20_000;

/** A site's alias rows (optionally some articles' only); `ok: false` when the table cannot be read. */
export async function loadArticleUrlRows(
  supabase: SupabaseClient,
  businessId: string,
  articleIds?: string[]
): Promise<{ ok: true; rows: ArticleUrlRow[] } | { ok: false; error: string }> {
  const rows: ArticleUrlRow[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    let query = supabase.from(ARTICLE_URLS_TABLE).select(ARTICLE_URL_COLUMNS).eq("business_id", businessId);
    if (articleIds) query = query.in("article_id", articleIds);
    const { data, error } = await query.order("first_seen", { ascending: true }).range(from, from + PAGE - 1);
    if (error) return { ok: false, error: error.message };
    const page = (data ?? []) as Row[];
    rows.push(...page.map(mapArticleUrlRow));
    if (page.length < PAGE) break;
  }
  return { ok: true, rows };
}

function warnUnreadable(businessId: string, error: string) {
  console.warn(JSON.stringify({ level: "warn", event: "article_urls.unreadable", business_id: businessId, error: error.slice(0, 300) }));
}

/**
 * The site's published articles as the Search Console matcher needs them:
 * the current address and every alias. Without the alias table (migration
 * not applied, a read error) the current addresses alone, as before.
 */
export async function loadArticleUrlTargets(supabase: SupabaseClient, businessId: string): Promise<ArticleUrlTarget[]> {
  const { data } = await supabase
    .from("articles")
    .select("id, published_url")
    .eq("business_id", businessId)
    .eq("status", "published");
  const published = ((data ?? []) as Row[])
    .map((row) => ({ id: row.id as string, publishedUrl: str(row.published_url)?.trim() ?? "" }))
    .filter((row) => row.publishedUrl);
  if (published.length === 0) return [];

  const read = await loadArticleUrlRows(supabase, businessId);
  if (!read.ok) {
    warnUnreadable(businessId, read.error);
    return published;
  }
  const aliases = new Map<string, string[]>();
  for (const row of read.rows) {
    if (!row.url) continue;
    aliases.set(row.articleId, [...(aliases.get(row.articleId) ?? []), row.url]);
  }
  return published.map((article) => {
    const own = normalizeUrl(article.publishedUrl);
    const others = (aliases.get(article.id) ?? []).filter((url) => normalizeUrl(url) !== own);
    return others.length ? { ...article, aliases: others } : article;
  });
}

// ── One article: what the article view and get_article show ─────────────────

export interface ArticleLiveUrl {
  /** The redirect follower's latest answer for the current address; null when never checked. */
  check: {
    checkedAt: string;
    result: UrlCheckResult;
    httpStatus: number | null;
    redirectTo: string | null;
  } | null;
  /** Earlier addresses of this article, newest first; Search Console rows for them count for it. */
  previousUrls: Array<{ url: string; source: ArticleUrlSource; lastSeen: string | null }>;
  /** One sentence for a person; null when there is nothing worth saying. */
  note: string | null;
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** The sentence the article view shows. Pure. */
export function liveUrlNote(check: ArticleLiveUrl["check"], previous: ArticleLiveUrl["previousUrls"]): string | null {
  const when = check ? ` (checked ${day(check.checkedAt)})` : "";
  switch (check?.result) {
    case "not_found":
      return `This page answered 404 Not Found${when}. The article is kept here; check the post on your site.`;
    case "gone":
      return `This page answered 410 Gone${when}. The article is kept here; check the post on your site.`;
    case "temporary_redirect":
      return `This page redirects temporarily (${check.httpStatus ?? "302"}) to ${check.redirectTo ?? "another address"}${when}. The live link is unchanged: only a permanent redirect moves it.`;
    case "other_domain":
      return `This page redirects to another site, ${check.redirectTo ?? "elsewhere"}${when}. The live link is unchanged.`;
    case "too_many_redirects":
      return `This page redirects more than 3 times${when}. The live link is unchanged.`;
    default:
      break;
  }
  if (previous.length > 0) {
    const list = previous.slice(0, 3).map((p) => p.url).join(", ");
    return `Also counted for this article on Google: ${list}${previous.length > 3 ? ` and ${previous.length - 3} more` : ""}, earlier addresses of this page.`;
  }
  return null;
}

/** An article's current-address check and earlier addresses, through the caller's client. */
export async function loadArticleLiveUrl(
  supabase: SupabaseClient,
  businessId: string,
  article: { id: string; publishedUrl: string | null }
): Promise<ArticleLiveUrl | null> {
  const current = (article.publishedUrl ?? "").trim();
  if (!current) return null;
  const read = await loadArticleUrlRows(supabase, businessId, [article.id]);
  if (!read.ok) return null;
  const own = normalizeUrl(current);
  const mine = read.rows.filter((row) => row.articleId === article.id);
  const row = mine.find((r) => r.url === current) ?? mine.find((r) => normalizeUrl(r.url) === own);
  const check =
    row?.checkedAt && row.checkResult
      ? { checkedAt: row.checkedAt, result: row.checkResult, httpStatus: row.httpStatus, redirectTo: row.redirectTo }
      : null;
  const seen = new Set([own]);
  const previousUrls: ArticleLiveUrl["previousUrls"] = [];
  for (const r of [...mine].sort((a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""))) {
    const key = normalizeUrl(r.url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    previousUrls.push({ url: r.url, source: r.source, lastSeen: r.lastSeen });
  }
  return { check, previousUrls, note: liveUrlNote(check, previousUrls) };
}

// ── The site: what get_business reports ────────────────────────────────────

export interface UrlSettingSuggestion {
  field: "blogUrl" | "websiteUrl";
  current: string;
  suggested: string;
  /** How many moved articles agree. */
  basedOn: number;
  reason: string;
}

export interface SiteUrlHealth {
  /** Published articles whose current address has been checked at least once. */
  checked: number;
  /** Articles moved by a permanent redirect in the last 30 days. */
  movedRecently: number;
  /** Current addresses that answered 404 or 410 at their last check. */
  notFound: number;
  /** Current addresses that redirect temporarily or to another site (link left unchanged). */
  redirecting: number;
  /** Settings that look out of date after the moves; never applied on their own. */
  suggestions: UrlSettingSuggestion[];
}

const MIN_AGREEING_MOVES = 2;

function withScheme(original: string, normalized: string): string {
  const scheme = /^https?:\/\//i.exec(original.trim())?.[0]?.toLowerCase() ?? "https://";
  return `${scheme}${normalized}`;
}

/**
 * Whether the site's blog or website address looks out of date, from the
 * moves the redirect follower saw (old address → new address). A blog at
 * `acme.test/blog` whose articles moved from `acme.test/blog/<slug>` to
 * `acme.test/en/blog/<slug>` suggests `https://acme.test/en/blog`. Only when
 * at least two moves agree and they are the majority; a suggestion, never a
 * change. Pure.
 */
export function suggestUrlSettings(
  settings: { blogUrl: string | null; websiteUrl: string | null },
  moves: Array<{ from: string; to: string }>
): UrlSettingSuggestion[] {
  const out: UrlSettingSuggestion[] = [];
  const blog = settings.blogUrl ? normalizeUrl(settings.blogUrl) : "";
  if (blog && settings.blogUrl) {
    const votes = new Map<string, number>();
    let under = 0;
    for (const move of moves) {
      const from = normalizeUrl(move.from);
      const to = normalizeUrl(move.to);
      if (!from.startsWith(`${blog}/`)) continue;
      under += 1;
      const rest = from.slice(blog.length);
      if (!to.endsWith(rest)) continue;
      const prefix = to.slice(0, to.length - rest.length);
      if (prefix && prefix !== blog) votes.set(prefix, (votes.get(prefix) ?? 0) + 1);
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= MIN_AGREEING_MOVES && best[1] * 2 > under) {
      out.push({
        field: "blogUrl",
        current: settings.blogUrl,
        suggested: withScheme(settings.blogUrl, best[0]),
        basedOn: best[1],
        reason: `${best[1]} of the blog's articles moved there with a permanent redirect.`,
      });
    }
  }
  const site = settings.websiteUrl ? normalizeUrl(settings.websiteUrl).split("/")[0] : "";
  if (site && settings.websiteUrl) {
    const votes = new Map<string, number>();
    let on = 0;
    for (const move of moves) {
      const fromHost = normalizeUrl(move.from).split("/")[0];
      const toHost = normalizeUrl(move.to).split("/")[0];
      if (fromHost !== site) continue;
      on += 1;
      if (toHost && toHost !== site) votes.set(toHost, (votes.get(toHost) ?? 0) + 1);
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= MIN_AGREEING_MOVES && best[1] * 2 > on) {
      out.push({
        field: "websiteUrl",
        current: settings.websiteUrl,
        suggested: withScheme(settings.websiteUrl, best[0]),
        basedOn: best[1],
        reason: `${best[1]} articles moved to that host with a permanent redirect.`,
      });
    }
  }
  return out;
}

const RECENT_MOVE_DAYS = 30;

/** The site's address health, through the caller's client; null without the alias table. */
export async function loadSiteUrlHealth(
  supabase: SupabaseClient,
  businessId: string,
  settings: { blogUrl: string | null; websiteUrl: string | null },
  now: Date = new Date()
): Promise<SiteUrlHealth | null> {
  const { data } = await supabase
    .from("articles")
    .select("id, published_url")
    .eq("business_id", businessId)
    .eq("status", "published");
  const current = new Map<string, string>();
  for (const row of (data ?? []) as Row[]) {
    const url = str(row.published_url)?.trim();
    if (url) current.set(row.id as string, normalizeUrl(url));
  }
  const read = await loadArticleUrlRows(supabase, businessId);
  if (!read.ok) return null;
  const since = new Date(now.getTime() - RECENT_MOVE_DAYS * 86_400_000).toISOString();
  const health: SiteUrlHealth = { checked: 0, movedRecently: 0, notFound: 0, redirecting: 0, suggestions: [] };
  const moves: Array<{ from: string; to: string }> = [];
  const counted = new Set<string>();
  for (const row of read.rows) {
    if (row.checkResult === "moved" && row.redirectTo && row.checkedAt && row.checkedAt >= since) {
      moves.push({ from: row.url, to: row.redirectTo });
      health.movedRecently += 1;
    }
    if (current.get(row.articleId) !== normalizeUrl(row.url) || !row.checkedAt || counted.has(row.articleId)) continue;
    counted.add(row.articleId);
    health.checked += 1;
    if (row.checkResult === "not_found" || row.checkResult === "gone") health.notFound += 1;
    if (row.checkResult === "temporary_redirect" || row.checkResult === "other_domain") health.redirecting += 1;
  }
  health.suggestions = suggestUrlSettings(settings, moves);
  return health;
}
