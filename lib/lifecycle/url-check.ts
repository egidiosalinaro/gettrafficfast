import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchHop as defaultFetchHop, type FetchHop } from "@/lib/providers/http-status";
import {
  ARTICLE_URLS_TABLE,
  loadArticleUrlRows,
  type ArticleUrlRow,
  type UrlCheckResult,
} from "@/lib/analytics/article-urls";
import { normalizeUrl } from "@/lib/analytics/url";

/**
 * The redirect follower: is each published article still at its address?
 * (docs/ANALYTICS.md "Moved pages: URL aliases and redirects").
 *
 * For an article's current `published_url` it asks the site (HEAD, GET when
 * HEAD errs; lib/providers/http-status.ts) and walks the redirects itself:
 *
 * - 301 or 308, at most MAX_HOPS, every hop on the same registrable domain,
 *   ending on a 200: the page MOVED. `published_url` becomes the final
 *   address; the old one stays in `article_urls` (the database trigger, and
 *   the row this check writes), so Search Console rows for either address
 *   land on the article.
 * - 302, 303 or 307 anywhere in the chain: a temporary redirect, recorded,
 *   the link left alone.
 * - a redirect to another registrable domain: recorded, left alone.
 * - 404 or 410: recorded and shown on the article (`liveUrlNote`); the
 *   article is never deleted or unpublished for it.
 * - anything else (5xx, a timeout, a refused address): `error`, asked again
 *   on a later day; never shown as a broken page.
 *
 * Bounded and polite: at most URL_CHECK_DAILY_CAP addresses per site per UTC
 * day (the daily sweep and the ingest's own checks together), each address
 * at most every URL_RECHECK_DAYS days, the never-checked first then the
 * oldest check, one request at a time, an 8-second deadline per request,
 * a user agent that names the platform. Free: requests to the customer's own
 * site, no paid provider.
 */

export const MAX_HOPS = 3;
export const URL_CHECK_DAILY_CAP = 25;
export const URL_RECHECK_DAYS = 7;

/**
 * Suffixes under which every name is a different owner (a GitHub Pages
 * user, a Vercel project): `a.github.io` and `b.github.io` are two sites.
 */
const SHARED_SUFFIXES = [
  "github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "herokuapp.com",
  "wordpress.com", "blogspot.com", "myshopify.com", "webflow.io", "wixsite.com", "substack.com",
  "ghost.io", "framer.website", "framer.app", "squarespace.com", "azurewebsites.net", "cloudfront.net",
  "appspot.com", "firebaseapp.com", "web.app", "onrender.com", "fly.dev", "medium.com", "hashnode.dev",
];
/** Second-level labels that ccTLDs sell under (`acme.co.uk`, `acme.com.au`). */
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "edu", "ac", "ne", "or", "go", "gob", "nom", "ltd", "plc"]);

/**
 * The registrable domain of a host, without a public-suffix list: the last
 * two labels, three under a ccTLD's second level (`co.uk`) or a shared
 * hosting suffix (`github.io`). An approximation that errs on the side of
 * "different site", which only means a move is recorded and not followed.
 */
export function registrableDomain(host: string): string {
  const name = host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  if (/^[\d.]+$/.test(name) || name.includes(":")) return name;
  const labels = name.split(".");
  if (labels.length <= 2) return name;
  const shared = SHARED_SUFFIXES.find((suffix) => name === suffix || name.endsWith(`.${suffix}`));
  if (shared) return labels.slice(-(shared.split(".").length + 1)).join(".");
  const tld = labels[labels.length - 1];
  const second = labels[labels.length - 2];
  if (tld.length === 2 && SECOND_LEVEL.has(second)) return labels.slice(-3).join(".");
  return labels.slice(-2).join(".");
}

export interface TraceOutcome {
  result: UrlCheckResult;
  /** The last status seen; null when no answer came. */
  httpStatus: number | null;
  /** Where the chain pointed: the final address for `moved`, the redirect's target otherwise. */
  redirectTo: string | null;
  /** A short reason for `error`. */
  detail?: string;
}

/** Walks an address's redirects, one hop at a time. Never throws. */
export async function traceUrl(start: string, fetchHop: FetchHop, maxHops = MAX_HOPS): Promise<TraceOutcome> {
  let url: URL;
  try {
    url = new URL(start.trim());
  } catch {
    return { result: "error", httpStatus: null, redirectTo: null, detail: "not a valid URL" };
  }
  const site = registrableDomain(url.hostname);
  for (let hop = 0; ; hop++) {
    let answer;
    try {
      answer = await fetchHop(url.toString());
    } catch (err) {
      return { result: "error", httpStatus: null, redirectTo: hop > 0 ? url.toString() : null, detail: err instanceof Error ? err.message : String(err) };
    }
    const { status, location } = answer;
    if (status >= 200 && status < 300) {
      return hop === 0 ? { result: "ok", httpStatus: status, redirectTo: null } : { result: "moved", httpStatus: status, redirectTo: url.toString() };
    }
    if (status >= 300 && status < 400 && status !== 304 && location) {
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        return { result: "error", httpStatus: status, redirectTo: null, detail: "a redirect to an invalid address" };
      }
      if (registrableDomain(next.hostname) !== site) return { result: "other_domain", httpStatus: status, redirectTo: next.toString() };
      if (status !== 301 && status !== 308) return { result: "temporary_redirect", httpStatus: status, redirectTo: next.toString() };
      if (hop + 1 > maxHops) return { result: "too_many_redirects", httpStatus: status, redirectTo: next.toString() };
      url = next;
      continue;
    }
    const redirectTo = hop > 0 ? url.toString() : null;
    if (status === 404) return { result: "not_found", httpStatus: status, redirectTo };
    if (status === 410) return { result: "gone", httpStatus: status, redirectTo };
    return { result: "error", httpStatus: status, redirectTo, detail: `HTTP ${status}` };
  }
}

export interface UrlCheckSweepResult {
  status: "checked" | "skipped";
  reason?: "no_published_articles" | "alias_table_unreadable" | "daily_cap_reached";
  checked: number;
  moved: number;
  notFound: number;
  redirecting: number;
  errors: number;
  /** Why the run ended before its candidates did. */
  stopped?: "deadline" | "write_failed";
}

const startOfUtcDay = (now: Date) => `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;

type Row = Record<string, unknown>;

/**
 * Checks one site's published addresses, within the day's cap. `articleIds`
 * narrows the candidates (the Search Console ingest's articles with no row);
 * `recheckDays` lets that caller re-ask sooner. Service role.
 */
export async function checkSiteArticleUrls(params: {
  admin: SupabaseClient;
  businessId: string;
  now?: Date;
  cap?: number;
  recheckDays?: number;
  articleIds?: string[];
  fetchHop?: FetchHop;
  /** Epoch ms after which no new address is asked. */
  deadline?: number;
}): Promise<UrlCheckSweepResult> {
  const { admin, businessId } = params;
  const now = params.now ?? new Date();
  const cap = params.cap ?? URL_CHECK_DAILY_CAP;
  const recheckDays = params.recheckDays ?? URL_RECHECK_DAYS;
  const fetchHop = params.fetchHop ?? defaultFetchHop;
  const result: UrlCheckSweepResult = { status: "checked", checked: 0, moved: 0, notFound: 0, redirecting: 0, errors: 0 };

  let query = admin.from("articles").select("id, user_id, published_url").eq("business_id", businessId).eq("status", "published");
  if (params.articleIds) query = query.in("id", params.articleIds);
  const { data } = await query;
  const articles = ((data ?? []) as Row[])
    .map((row) => ({ id: row.id as string, userId: row.user_id as string, url: typeof row.published_url === "string" ? row.published_url.trim() : "" }))
    .filter((a) => a.url && a.userId);
  if (articles.length === 0) return { ...result, status: "skipped", reason: "no_published_articles" };

  // Every site's rows, not only the candidates': the day's cap counts them all.
  const read = await loadArticleUrlRows(admin, businessId);
  // Without the alias table a move could not keep its old address: do nothing.
  if (!read.ok) return { ...result, status: "skipped", reason: "alias_table_unreadable" };

  const today = startOfUtcDay(now);
  const usedToday = read.rows.filter((row) => row.checkedAt && row.checkedAt >= today).length;
  let remaining = cap - usedToday;
  if (remaining <= 0) return { ...result, status: "skipped", reason: "daily_cap_reached" };

  const recheckAfter = new Date(now.getTime() - recheckDays * 86_400_000).toISOString();
  const currentRow = (article: { id: string; url: string }): ArticleUrlRow | undefined => {
    const mine = read.rows.filter((row) => row.articleId === article.id);
    return mine.find((row) => row.url === article.url) ?? mine.find((row) => normalizeUrl(row.url) === normalizeUrl(article.url));
  };
  const candidates = articles
    .map((article) => ({ article, row: currentRow(article) }))
    .filter(({ row }) => !row?.checkedAt || row.checkedAt < recheckAfter)
    .sort((a, b) => (a.row?.checkedAt ?? "").localeCompare(b.row?.checkedAt ?? "") || a.article.id.localeCompare(b.article.id));

  for (const { article, row } of candidates) {
    if (remaining <= 0) break;
    if (params.deadline !== undefined && Date.now() >= params.deadline) {
      result.stopped = "deadline";
      break;
    }
    remaining -= 1;
    const outcome = await traceUrl(article.url, fetchHop);
    const checkedAt = new Date().toISOString();
    const { error } = await admin.from(ARTICLE_URLS_TABLE).upsert(
      {
        article_id: article.id,
        business_id: businessId,
        user_id: article.userId,
        url: row?.url ?? article.url,
        normalized_url: normalizeUrl(row?.url ?? article.url),
        source: row?.source ?? "published",
        checked_at: checkedAt,
        check_result: outcome.result,
        http_status: outcome.httpStatus,
        redirect_to: outcome.redirectTo,
      },
      { onConflict: "article_id,url" }
    );
    if (error) {
      result.stopped = "write_failed";
      break;
    }
    result.checked += 1;
    if (outcome.result === "not_found" || outcome.result === "gone") result.notFound += 1;
    else if (outcome.result === "temporary_redirect" || outcome.result === "other_domain" || outcome.result === "too_many_redirects") result.redirecting += 1;
    else if (outcome.result === "error") result.errors += 1;
    if (outcome.result !== "moved" || !outcome.redirectTo) continue;

    // The new address first, so the move never loses the old one: if this
    // write fails, published_url stays where it was.
    const { error: aliasError } = await admin.from(ARTICLE_URLS_TABLE).upsert(
      {
        article_id: article.id,
        business_id: businessId,
        user_id: article.userId,
        url: outcome.redirectTo,
        normalized_url: normalizeUrl(outcome.redirectTo),
        source: "redirect",
        first_seen: checkedAt,
        last_seen: checkedAt,
        checked_at: checkedAt,
        check_result: "ok",
        http_status: outcome.httpStatus,
        redirect_to: null,
      },
      { onConflict: "article_id,url" }
    );
    if (aliasError) {
      result.stopped = "write_failed";
      break;
    }
    // Only if nobody changed the address meanwhile.
    const { error: moveError } = await admin
      .from("articles")
      .update({ published_url: outcome.redirectTo })
      .eq("id", article.id)
      .eq("published_url", article.url);
    if (moveError) {
      result.stopped = "write_failed";
      break;
    }
    result.moved += 1;
    console.info(
      JSON.stringify({ level: "info", event: "article_url.moved", business_id: businessId, article_id: article.id, from: article.url, to: outcome.redirectTo })
    );
  }
  return result;
}
