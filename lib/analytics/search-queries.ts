import type { SupabaseClient } from "@supabase/supabase-js";
import type { AnalyticsQueryRow } from "@/lib/providers/analytics/types";
import { articleUrlMatcher, type ArticleUrlTarget } from "./url";

/**
 * Which Google searches showed the site, and on which page: the per-query
 * detail behind the Search Console totals (docs/ANALYTICS.md "Searches per
 * page").
 *
 * Written by the Search Console ingest (lib/analytics/search-console.ts):
 * one snapshot per site and window (7 and 28 settled days), every
 * (page, query) row Google returned, whether or not the page is one of our
 * articles, with the article it lands on when it is. A new pull REPLACES the
 * window's snapshot: rows are upserted with the pull's time, then the rows
 * of an older pull are deleted, so a query that stopped appearing goes away
 * instead of piling up.
 *
 * Read by Growth → Google ("Top searches"), the article modal ("Searches
 * that show this article"), GET /api/search-queries and the
 * `get_search_queries` tool, through `loadSearchQueries` below.
 *
 * Google's data, with Google's limits, and every reader says so: the newest
 * two or three days are not in yet, and rare queries are anonymised and
 * never listed, so a page's query rows add up to fewer impressions than its
 * page total.
 */

/** The windows a snapshot is kept for, in settled days. */
export const QUERY_WINDOWS = [7, 28] as const;
export type QueryWindowDays = (typeof QUERY_WINDOWS)[number];

export const SEARCH_QUERIES_TABLE = "search_queries";

/** What every reader tells the person about where these rows come from. */
export const SEARCH_QUERIES_NOTE =
  "Google's own numbers from Search Console, per search and page: Google settles its data about 2 to 3 days late, and it never lists rare searches it anonymises for privacy, so the searches here add up to fewer impressions and clicks than the page totals.";

export interface QuerySnapshotRow {
  page: string;
  query: string;
  articleId: string | null;
  impressions: number;
  clicks: number;
  /** clicks / impressions; null with no impression. */
  ctr: number | null;
  /** Impression-weighted average position; null with no impression. */
  position: number | null;
}

/**
 * Google's (page, query) rows as the snapshot stores them: one row per page
 * and query (the query trimmed, lowercased, spaces collapsed; duplicates
 * that this makes are summed, the position weighted by impressions), the
 * article id when the page is a published article of the site (any address
 * it has had, `articleUrlMatcher`), the CTR
 * computed from the counts. Pure. Largest first.
 */
export function buildQuerySnapshot(
  rows: AnalyticsQueryRow[],
  articles: ArticleUrlTarget[]
): QuerySnapshotRow[] {
  const match = articleUrlMatcher(articles);
  const buckets = new Map<string, { page: string; query: string; impressions: number; clicks: number; weighted: number }>();
  for (const row of rows) {
    const page = row.page.trim();
    const query = row.query.trim().toLowerCase().replace(/\s+/g, " ");
    if (!page || !query) continue;
    const key = `${page}\u0000${query}`;
    const bucket = buckets.get(key) ?? { page, query, impressions: 0, clicks: 0, weighted: 0 };
    bucket.impressions += row.impressions;
    bucket.clicks += row.clicks;
    bucket.weighted += row.position * row.impressions;
    buckets.set(key, bucket);
  }
  return [...buckets.values()]
    .map((b) => ({
      page: b.page,
      query: b.query,
      articleId: match(b.page),
      impressions: b.impressions,
      clicks: b.clicks,
      ctr: b.impressions > 0 ? b.clicks / b.impressions : null,
      position: b.impressions > 0 ? b.weighted / b.impressions : null,
    }))
    .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks || a.query.localeCompare(b.query));
}

/** The `days` settled days ending on `endDate`, inclusive. */
export function settledWindow(endDate: string, days: number): { startDate: string; endDate: string } {
  const start = new Date(new Date(`${endDate}T00:00:00Z`).getTime() - (days - 1) * 86_400_000);
  return { startDate: start.toISOString().slice(0, 10), endDate };
}

const WRITE_CHUNK = 1000;

/**
 * Replaces a site's snapshot for one window. Upsert first, then delete what
 * an older pull left: a failure halfway leaves the previous pull's rows (and
 * the ones already refreshed), never an empty list read as "no searches".
 * Service role.
 */
export async function replaceQuerySnapshot(params: {
  supabase: SupabaseClient;
  userId: string;
  businessId: string;
  days: QueryWindowDays;
  window: { startDate: string; endDate: string };
  rows: QuerySnapshotRow[];
  now?: Date;
}): Promise<number> {
  const { supabase, userId, businessId, days, window, rows } = params;
  const capturedAt = (params.now ?? new Date()).toISOString();
  for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
    const { error } = await supabase.from(SEARCH_QUERIES_TABLE).upsert(
      rows.slice(i, i + WRITE_CHUNK).map((row) => ({
        user_id: userId,
        business_id: businessId,
        window_days: days,
        period_start: window.startDate,
        period_end: window.endDate,
        page: row.page,
        query: row.query,
        article_id: row.articleId,
        impressions: row.impressions,
        clicks: row.clicks,
        ctr: row.ctr === null ? null : Number(row.ctr.toFixed(4)),
        position: row.position === null ? null : Number(row.position.toFixed(2)),
        captured_at: capturedAt,
      })),
      { onConflict: "business_id,window_days,page,query" }
    );
    if (error) throw new Error(`search_queries upsert failed: ${error.message}`);
  }
  const { error } = await supabase
    .from(SEARCH_QUERIES_TABLE)
    .delete()
    .eq("business_id", businessId)
    .eq("window_days", days)
    .lt("captured_at", capturedAt);
  if (error) throw new Error(`search_queries cleanup failed: ${error.message}`);
  return rows.length;
}

// ── Reading ─────────────────────────────────────────────────────────────────

export type SearchQuerySort = "impressions" | "clicks" | "position";

export const DEFAULT_QUERY_LIMIT = 50;
export const MAX_QUERY_LIMIT = 200;
/** Rows read per snapshot at most: Google's own page size. */
const MAX_READ_ROWS = 25_000;
const READ_PAGE = 1000;

export interface SearchQueryFilter {
  days?: QueryWindowDays;
  articleId?: string;
  /** Part of the page URL, any case. */
  page?: string;
  /** Part of the search, any case. */
  query?: string;
  limit?: number;
  sort?: SearchQuerySort;
  /** Leave out the per-page aggregates (one article's list has one page). */
  pages?: boolean;
}

export interface SearchQueryView {
  query: string;
  page: string;
  articleId: string | null;
  articleTitle: string | null;
  impressions: number;
  clicks: number;
  ctr: number | null;
  position: number | null;
}

export interface SearchPageView {
  page: string;
  articleId: string | null;
  articleTitle: string | null;
  /** Listed searches for this page (anonymised ones are not counted). */
  queries: number;
  impressions: number;
  clicks: number;
  ctr: number | null;
  position: number | null;
  /** The page's biggest searches by impressions, at most three. */
  topQueries: string[];
}

export type SearchQueriesState = "not_connected" | "no_property" | "no_snapshot" | "ready";

export interface SearchQueriesListing {
  state: SearchQueriesState;
  /** Why the list is empty, or what it is, in one sentence for a person. */
  message: string;
  connected: boolean;
  siteUrl: string | null;
  days: QueryWindowDays;
  /** The settled days the snapshot covers; null without one. */
  window: { from: string; to: string } | null;
  /** When the snapshot was pulled from Google; null without one. */
  capturedAt: string | null;
  /** Rows matching the filters, before `limit`; null without a snapshot (not 0). */
  matching: number | null;
  /** Sums over the matching listed searches; null without a snapshot. */
  totals: { impressions: number; clicks: number; ctr: number | null } | null;
  rows: SearchQueryView[];
  /** Per page, over the matching rows, by impressions; [] when asked for one article. */
  pages: SearchPageView[];
  note: string;
}

interface StoredRow {
  page: string;
  query: string;
  article_id: string | null;
  impressions: number | null;
  clicks: number | null;
  ctr: number | string | null;
  position: number | string | null;
  period_start: string;
  period_end: string;
  captured_at: string;
}

const num = (value: unknown): number | null => (value === null || value === undefined || value === "" ? null : Number(value));

const SORTERS: Record<SearchQuerySort, (a: SearchQueryView, b: SearchQueryView) => number> = {
  impressions: (a, b) => b.impressions - a.impressions || b.clicks - a.clicks || a.query.localeCompare(b.query),
  clicks: (a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.query.localeCompare(b.query),
  // Best position first; a row with no position last.
  position: (a, b) =>
    (a.position ?? Number.POSITIVE_INFINITY) - (b.position ?? Number.POSITIVE_INFINITY) ||
    b.impressions - a.impressions ||
    a.query.localeCompare(b.query),
};

/** Per page, over the given rows: counts summed, the position weighted by impressions. Pure. */
export function aggregateByPage(rows: SearchQueryView[]): SearchPageView[] {
  const pages = new Map<string, { view: SearchPageView; weighted: number; ranked: SearchQueryView[] }>();
  for (const row of rows) {
    const entry = pages.get(row.page) ?? {
      view: { page: row.page, articleId: row.articleId, articleTitle: row.articleTitle, queries: 0, impressions: 0, clicks: 0, ctr: null, position: null, topQueries: [] },
      weighted: 0,
      ranked: [],
    };
    entry.view.queries += 1;
    entry.view.impressions += row.impressions;
    entry.view.clicks += row.clicks;
    if (row.position !== null) entry.weighted += row.position * row.impressions;
    entry.ranked.push(row);
    pages.set(row.page, entry);
  }
  return [...pages.values()]
    .map(({ view, weighted, ranked }) => ({
      ...view,
      ctr: view.impressions > 0 ? view.clicks / view.impressions : null,
      position: view.impressions > 0 ? Number((weighted / view.impressions).toFixed(2)) : null,
      topQueries: [...ranked].sort(SORTERS.impressions).slice(0, 3).map((row) => row.query),
    }))
    .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks || a.page.localeCompare(b.page));
}

/** Filters, sorts, limits and aggregates a snapshot's rows. Pure. */
export function summarizeSearchQueries(
  rows: SearchQueryView[],
  filter: Pick<SearchQueryFilter, "articleId" | "page" | "query" | "limit" | "sort" | "pages">
): Pick<SearchQueriesListing, "matching" | "totals" | "rows" | "pages"> {
  const page = filter.page?.trim().toLowerCase();
  const query = filter.query?.trim().toLowerCase();
  const matching = rows
    .filter((row) => !filter.articleId || row.articleId === filter.articleId)
    .filter((row) => !page || row.page.toLowerCase().includes(page))
    .filter((row) => !query || row.query.includes(query));
  const limit = Math.min(Math.max(filter.limit ?? DEFAULT_QUERY_LIMIT, 1), MAX_QUERY_LIMIT);
  const impressions = matching.reduce((sum, row) => sum + row.impressions, 0);
  const clicks = matching.reduce((sum, row) => sum + row.clicks, 0);
  const withPages = filter.pages ?? !filter.articleId;
  return {
    matching: matching.length,
    totals: { impressions, clicks, ctr: impressions > 0 ? clicks / impressions : null },
    rows: [...matching].sort(SORTERS[filter.sort ?? "impressions"]).slice(0, limit),
    pages: withPages ? aggregateByPage(matching).slice(0, limit) : [],
  };
}

function emptyListing(
  state: Exclude<SearchQueriesState, "ready">,
  days: QueryWindowDays,
  siteUrl: string | null
): SearchQueriesListing {
  const message =
    state === "not_connected"
      ? "Search Console is not connected, so there are no searches to show. Connect it in Settings, Connections (read-only)."
      : state === "no_property"
        ? "Search Console is connected, but no property is chosen yet."
        : "No search report yet: it arrives with the next Search Console sync (daily, about 07:00 UTC, or when Growth is opened and Google has a new day). Not zero searches: not read yet.";
  return {
    state,
    message,
    connected: state !== "not_connected",
    siteUrl,
    days,
    window: null,
    capturedAt: null,
    matching: null,
    totals: null,
    rows: [],
    pages: [],
    note: SEARCH_QUERIES_NOTE,
  };
}

/**
 * The site's searches over the last 7 or 28 settled days, from the stored
 * snapshot: per search and page, and per page when not asked for one
 * article. Stored rows only, asks Google nothing. Through the caller's
 * client (RLS, or the owner-scoped service role).
 */
export async function loadSearchQueries(
  client: SupabaseClient,
  businessId: string,
  filter: SearchQueryFilter = {}
): Promise<SearchQueriesListing> {
  const days: QueryWindowDays = filter.days ?? 28;
  const { data: connection } = await client
    .from("analytics_connections")
    .select("site_url, status")
    .eq("business_id", businessId)
    .eq("provider", "search_console")
    .maybeSingle();
  if (!connection || connection.status === "disconnected") return emptyListing("not_connected", days, null);
  const siteUrl = (connection.site_url as string | null) ?? null;
  if (!siteUrl) return emptyListing("no_property", days, null);

  const stored: StoredRow[] = [];
  for (let from = 0; from < MAX_READ_ROWS; from += READ_PAGE) {
    let request = client
      .from(SEARCH_QUERIES_TABLE)
      .select("page, query, article_id, impressions, clicks, ctr, position, period_start, period_end, captured_at")
      .eq("business_id", businessId)
      .eq("window_days", days);
    if (filter.articleId) request = request.eq("article_id", filter.articleId);
    // The page and the query settle ties, so no row is read twice or missed between two pages.
    const { data, error } = await request
      .order("impressions", { ascending: false })
      .order("page", { ascending: true })
      .order("query", { ascending: true })
      .range(from, from + READ_PAGE - 1);
    if (error) throw new Error(`search queries: ${error.message}`);
    stored.push(...((data ?? []) as StoredRow[]));
    if ((data ?? []).length < READ_PAGE) break;
  }
  if (stored.length === 0) {
    // One article with no row in a snapshot that exists is "no search
    // listed for this article", not "no report yet".
    if (filter.articleId) {
      const { data: existing } = await client
        .from(SEARCH_QUERIES_TABLE)
        .select("period_start, period_end, captured_at")
        .eq("business_id", businessId)
        .eq("window_days", days)
        .limit(1);
      const first = (existing ?? [])[0] as Pick<StoredRow, "period_start" | "period_end" | "captured_at"> | undefined;
      if (first) {
        return {
          state: "ready",
          message: "Google listed no search for this page in these days.",
          connected: true,
          siteUrl,
          days,
          window: { from: String(first.period_start), to: String(first.period_end) },
          capturedAt: String(first.captured_at),
          matching: 0,
          totals: { impressions: 0, clicks: 0, ctr: null },
          rows: [],
          pages: [],
          note: SEARCH_QUERIES_NOTE,
        };
      }
    }
    return emptyListing("no_snapshot", days, siteUrl);
  }

  const articleIds = [...new Set(stored.map((row) => row.article_id).filter((id): id is string => Boolean(id)))];
  const titles = new Map<string, string>();
  if (articleIds.length > 0) {
    const { data: articles } = await client
      .from("articles")
      .select("id, title:canonical->>title, keyword:canonical->>keyword")
      .eq("business_id", businessId)
      .in("id", articleIds);
    for (const article of (articles ?? []) as Array<{ id: string; title?: string | null; keyword?: string | null }>) {
      const title = (article.title ?? "").trim() || (article.keyword ?? "").trim();
      if (title) titles.set(article.id, title);
    }
  }

  // A pull interrupted halfway can leave two pulls' rows: name the newest.
  let newest = stored[0];
  for (const row of stored) if (String(row.captured_at) > String(newest.captured_at)) newest = row;

  const views: SearchQueryView[] = stored.map((row) => ({
    query: String(row.query),
    page: String(row.page),
    articleId: row.article_id ?? null,
    articleTitle: row.article_id ? (titles.get(row.article_id) ?? null) : null,
    impressions: Number(row.impressions ?? 0),
    clicks: Number(row.clicks ?? 0),
    ctr: num(row.ctr),
    position: num(row.position),
  }));
  const summary = summarizeSearchQueries(views, filter);
  return {
    state: "ready",
    message:
      summary.matching === 0
        ? "No listed search matches these filters."
        : `The searches that showed the site on Google, ${String(newest.period_start)} to ${String(newest.period_end)}.`,
    connected: true,
    siteUrl,
    days,
    window: { from: String(newest.period_start), to: String(newest.period_end) },
    capturedAt: String(newest.captured_at),
    ...summary,
    note: SEARCH_QUERIES_NOTE,
  };
}
