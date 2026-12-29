import type { SupabaseClient } from "@supabase/supabase-js";
import { formatPosition, roundPosition } from "@/lib/format";
import { readAllRows } from "@/lib/supabase/read-all";
import {
  DUPLICATE_REASON_TEXT,
  clusterDuplicates,
  duplicateIndex,
  topSerpUrls,
  type DuplicateEntry,
  type DuplicateIndex,
  type DuplicateReason,
} from "./duplicates";

/**
 * The site's topics as the near-duplicate rule (lib/keywords/duplicates.ts)
 * reads them, and the three uses of it:
 *
 *  - `findOverlaps`: which of a batch of new phrases duplicate a keyword the
 *    site has, or a published article (adding and suggesting);
 *  - `committedIndex`: the topics already scheduled, being written or
 *    published, which a keyword about to be scheduled must not duplicate
 *    (the calendar and Autopilot);
 *  - `loadOverlappingTopics`: the clusters that already exist, with what
 *    Search Console measured for each article and which one to keep
 *    ("Overlapping topics" on the Keywords screen, `list_duplicate_keywords`).
 *
 * Reads only, through the caller's client, every one filtered by
 * `business_id`. No model is asked and nothing is fetched from outside: free.
 * Nothing here writes; Autopilot resolves the clusters
 * (lib/keywords/resolve-overlaps.ts), and a merged keyword is in no cluster.
 */

/**
 * A keyword folded into a near-duplicate the site keeps
 * (lib/keywords/resolve-overlaps.ts): out of the pool and out of the
 * clusters, still known, so the same phrase is never added or bought again.
 */
export const MERGED_KEYWORD_STATUS = "merged";

/** How many of the site's most recent SERP snapshots are read for the second signal. */
export const SERP_SNAPSHOTS_READ = 500;

export interface TopicKeyword {
  id: string;
  keyword: string;
  status: string;
  articleId: string | null;
  /** Top result pages of its latest stored SERP snapshot; null when it has none. */
  serpUrls: string[] | null;
}

export interface TopicArticle {
  id: string;
  keywordId: string | null;
  status: string;
  title: string | null;
  publishedUrl: string | null;
  scheduledDate: string | null;
  /** When the article row was made; the older of two equal articles is kept. Absent on rows built by hand. */
  createdAt?: string | null;
}

export interface SiteTopics {
  keywords: TopicKeyword[];
  articles: TopicArticle[];
}

export type SiteTopicsRead = ({ ok: true } & SiteTopics) | { ok: false; error: unknown };

const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * The site's keywords and articles, and, with `serp`, the top results of each
 * keyword's latest stored snapshot. Two reads, or three: never one per row.
 */
export async function loadSiteTopics(
  supabase: SupabaseClient,
  businessId: string,
  options: { serp?: boolean } = {}
): Promise<SiteTopicsRead> {
  const [keywords, articles, snapshots] = await Promise.all([
    supabase.from("keywords").select("id, keyword, status, article_id").eq("business_id", businessId),
    supabase
      .from("articles")
      .select("id, keyword_id, status, published_url, scheduled_date, created_at, title:canonical->>title")
      .eq("business_id", businessId),
    options.serp
      ? supabase
          .from("serp_snapshots")
          // Only the result list: the snapshot also keeps the provider's raw payload.
          .select("keyword_id, captured_at, urls:results->results")
          .eq("business_id", businessId)
          .order("captured_at", { ascending: false })
          .limit(SERP_SNAPSHOTS_READ)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const failed = keywords.error ?? articles.error;
  if (failed) return { ok: false, error: failed };
  // The second signal is optional: a snapshot read that fails leaves the
  // word signal standing, and says so in the log rather than failing the page.
  if (snapshots.error) console.error("Error reading SERP snapshots for overlap:", snapshots.error);

  const serpByKeyword = new Map<string, string[]>();
  for (const row of (snapshots.data ?? []) as Array<Record<string, unknown>>) {
    const keywordId = str(row.keyword_id);
    // Newest first: the first snapshot seen for a keyword is its latest.
    if (!keywordId || serpByKeyword.has(keywordId)) continue;
    const results = row.urls ?? (row.results as { results?: unknown } | null)?.results;
    const urls = topSerpUrls(results);
    if (urls.length > 0) serpByKeyword.set(keywordId, urls);
  }

  return {
    ok: true,
    keywords: ((keywords.data ?? []) as Array<Record<string, unknown>>).flatMap((row) => {
      const id = str(row.id);
      const keyword = str(row.keyword);
      if (!id || !keyword) return [];
      return [
        {
          id,
          keyword,
          status: str(row.status) ?? "available",
          articleId: str(row.article_id),
          serpUrls: serpByKeyword.get(id) ?? null,
        },
      ];
    }),
    articles: ((articles.data ?? []) as Array<Record<string, unknown>>).flatMap((row) => {
      const id = str(row.id);
      if (!id) return [];
      return [
        {
          id,
          keywordId: str(row.keyword_id),
          status: str(row.status) ?? "queued",
          title: str(row.title),
          publishedUrl: str(row.published_url),
          scheduledDate: str(row.scheduled_date),
          createdAt: str(row.created_at),
        },
      ];
    }),
  };
}

/** What a phrase duplicates: a keyword of the site, with its article when it has one, or a published article. */
export interface DuplicateOf {
  keywordId: string | null;
  keyword: string | null;
  /** available, queued, published…: the keyword's own status; null for an article with no keyword. */
  status: string | null;
  articleId: string | null;
  articleTitle: string | null;
  publishedUrl: string | null;
  reason: DuplicateReason;
  /** The reason in words, as the screens say it. */
  why: string;
}

const keywordEntryId = (id: string) => `keyword:${id}`;
const articleEntryId = (id: string) => `article:${id}`;

function keywordEntry(keyword: TopicKeyword): DuplicateEntry {
  return { id: keywordEntryId(keyword.id), text: keyword.keyword, serpUrls: keyword.serpUrls };
}

/** Resolves an index match back to the keyword or article it stands for. */
function describe(topics: SiteTopics, entryId: string, reason: DuplicateReason): DuplicateOf {
  const articleById = new Map(topics.articles.map((a) => [a.id, a]));
  const base = { reason, why: DUPLICATE_REASON_TEXT[reason] };
  if (entryId.startsWith("article:")) {
    const article = articleById.get(entryId.slice("article:".length)) ?? null;
    const keyword = article?.keywordId ? topics.keywords.find((k) => k.id === article.keywordId) : undefined;
    return {
      ...base,
      keywordId: keyword?.id ?? null,
      keyword: keyword?.keyword ?? null,
      status: keyword?.status ?? null,
      articleId: article?.id ?? null,
      articleTitle: article?.title ?? null,
      publishedUrl: article?.publishedUrl ?? null,
    };
  }
  const keyword = topics.keywords.find((k) => keywordEntryId(k.id) === entryId);
  const article = keyword?.articleId ? (articleById.get(keyword.articleId) ?? null) : null;
  return {
    ...base,
    keywordId: keyword?.id ?? null,
    keyword: keyword?.keyword ?? null,
    status: keyword?.status ?? null,
    articleId: article?.id ?? null,
    articleTitle: article?.title ?? null,
    publishedUrl: article?.publishedUrl ?? null,
  };
}

/** Every keyword of the site, and the title of every published article. */
function knownIndex(topics: SiteTopics): DuplicateIndex {
  return duplicateIndex([
    ...topics.keywords.map(keywordEntry),
    ...topics.articles
      .filter((a) => a.status === "published" && a.title)
      .map((a) => ({ id: articleEntryId(a.id), text: a.title as string, kind: "title" as const })),
  ]);
}

export interface PhraseOverlap {
  keyword: string;
  /** Null when it duplicates an earlier phrase of the same batch rather than something the site has. */
  duplicateOf: DuplicateOf | null;
  /** The earlier phrase of the batch it duplicates, when that is the case. */
  duplicateOfPhrase: string | null;
  reason: DuplicateReason;
  why: string;
}

/**
 * Splits a batch of new phrases into the ones that are new topics and the
 * ones that duplicate a keyword the site has, a published article, or an
 * earlier phrase of the same batch. A phrase the site already has letter for
 * letter is NOT reported here: that is the unique index's case ("already in
 * your list"), which the callers answered before this rule existed.
 */
export function findOverlaps(topics: SiteTopics, phrases: readonly string[]): { fresh: string[]; overlaps: PhraseOverlap[] } {
  const index = knownIndex(topics);
  const stored = new Set(topics.keywords.map((k) => k.keyword));
  const fresh: string[] = [];
  const overlaps: PhraseOverlap[] = [];
  phrases.forEach((raw, position) => {
    const phrase = raw.trim();
    if (stored.has(phrase)) {
      fresh.push(raw);
      return;
    }
    const batchId = `batch:${position}`;
    const match = index.find({ id: batchId, text: phrase });
    if (!match) {
      fresh.push(raw);
      index.add({ id: batchId, text: phrase });
      return;
    }
    const inBatch = match.entry.id.startsWith("batch:");
    overlaps.push({
      keyword: phrase,
      duplicateOf: inBatch ? null : describe(topics, match.entry.id, match.reason),
      duplicateOfPhrase: inBatch ? match.entry.text : null,
      reason: match.reason,
      why: DUPLICATE_REASON_TEXT[match.reason],
    });
  });
  return { fresh, overlaps };
}

/**
 * The topics the site has committed to: every keyword with an article on the
 * calendar, being written, written or published (any article row at all),
 * and every published article's title. A keyword about to be scheduled is
 * checked against these; a keyword that merely sits in the pool commits to
 * nothing.
 */
export function committedIndex(topics: SiteTopics): { index: DuplicateIndex; describe: (entryId: string, reason: DuplicateReason) => DuplicateOf } {
  const articleIds = new Set(topics.articles.map((a) => a.id));
  const index = duplicateIndex([
    // A merged keyword is part of the topic kept; its page, when it has a
    // live one, still counts through its published title below.
    ...topics.keywords.filter((k) => k.status !== MERGED_KEYWORD_STATUS && k.articleId && articleIds.has(k.articleId)).map(keywordEntry),
    ...topics.articles
      .filter((a) => a.status === "published" && a.title)
      .map((a) => ({ id: articleEntryId(a.id), text: a.title as string, kind: "title" as const })),
  ]);
  return { index, describe: (entryId, reason) => describe(topics, entryId, reason) };
}

export interface ScheduleRefusal {
  keywordId: string;
  keyword: string;
  duplicateOf: DuplicateOf;
  /** The sentence the screens and the tools show. */
  reason: string;
}

function refusalText(keyword: string, of: DuplicateOf): string {
  const other = of.keyword ? `"${of.keyword}"` : of.articleTitle ? `the article "${of.articleTitle}"` : "another topic";
  const state = of.publishedUrl ? "is already published" : "is already on the calendar";
  return `"${keyword}" overlaps ${other}, which ${state} (${of.why}). Two articles on one topic compete with each other.`;
}

/**
 * Of the keywords about to be scheduled, in the order given: the ones that
 * may go on the calendar, and the ones refused because a near-duplicate is
 * already scheduled, being written or published, or was accepted earlier in
 * this same call. Order is the caller's priority: the first of two
 * duplicates wins.
 */
export function splitSchedulable<T extends { id: string }>(
  topics: SiteTopics,
  candidates: readonly T[]
): { schedulable: T[]; refused: ScheduleRefusal[] } {
  const { index, describe: describeMatch } = committedIndex(topics);
  const byId = new Map(topics.keywords.map((k) => [k.id, k]));
  const schedulable: T[] = [];
  const refused: ScheduleRefusal[] = [];
  for (const candidate of candidates) {
    const keyword = byId.get(candidate.id);
    // Not one of the site's keywords: nothing to compare, the caller's own
    // checks decide.
    if (!keyword) {
      schedulable.push(candidate);
      continue;
    }
    const entry = keywordEntry(keyword);
    const match = index.find(entry);
    if (!match) {
      schedulable.push(candidate);
      index.add(entry);
      continue;
    }
    const duplicateOf = describeMatch(match.entry.id, match.reason);
    refused.push({ keywordId: keyword.id, keyword: keyword.keyword, duplicateOf, reason: refusalText(keyword.keyword, duplicateOf) });
  }
  return { schedulable, refused };
}

// ── Existing clusters ───────────────────────────────────────────────────────

export interface SearchConsoleTotals {
  /** Impressions Search Console counted for the article, all stored days; null when it has no Search Console row. */
  impressions: number | null;
  clicks: number | null;
  /**
   * Average position, weighted by impressions, over the days that have one;
   * null when none was measured. Lower is better.
   */
  position: number | null;
  /** Days of Search Console data behind the numbers. 0 means not measured, not zero traffic. */
  days: number;
}

export interface OverlapMember {
  keywordId: string;
  keyword: string;
  status: string;
  article: { id: string; status: string; title: string | null; publishedUrl: string | null; scheduledDate: string | null } | null;
  /** Null when the keyword has no article: there is nothing to measure. */
  searchConsole: SearchConsoleTotals | null;
}

export type KeeperBasis = "most_clicks" | "most_impressions" | "best_position" | "only_published" | "not_measured" | "nothing_published";

export interface OverlapCluster {
  members: OverlapMember[];
  reasons: DuplicateReason[];
  /** The member whose article to keep; null when nothing measured can tell. */
  keeperKeywordId: string | null;
  keeperBasis: KeeperBasis;
  /** The recommendation in words. */
  recommendation: string;
}

export const OVERLAP_NOTE =
  "Clusters are found by comparing the keywords' words (order, plurals, punctuation and words like best, top or a year aside), and, where both keywords have a stored results page, their top 10 results. Impressions, clicks and position are Search Console's own counts for each article over the days stored; null means not measured, never zero. GetTrafficFast resolves every cluster on its own, every day: pool topics are merged into the topic kept and duplicates on the calendar removed; of two live articles the stronger is kept (clicks, then impressions, then position, then age) and the weaker is retargeted on another search it already gets, or folded into the stronger one with a link near its top, a few pages a site a day; a written draft that overlaps is held. No page is unpublished, deleted or redirected, and nothing needs doing on the site: overlapStatus says what was done and what is in progress.";

export function totalsOf(rows: Array<{ position: number | null; impressions: number | null; clicks: number | null }>): SearchConsoleTotals {
  if (rows.length === 0) return { impressions: null, clicks: null, position: null, days: 0 };
  let impressions = 0;
  let clicks = 0;
  let weighted = 0;
  let weight = 0;
  let plain = 0;
  let positioned = 0;
  for (const row of rows) {
    impressions += row.impressions ?? 0;
    clicks += row.clicks ?? 0;
    if (row.position === null) continue;
    plain += row.position;
    positioned += 1;
    weighted += row.position * (row.impressions ?? 0);
    weight += row.impressions ?? 0;
  }
  const position = positioned === 0 ? null : weight > 0 ? weighted / weight : plain / positioned;
  return { impressions, clicks, position: position === null ? null : roundPosition(position), days: rows.length };
}

/**
 * Which member's article the site keeps: most clicks, then most impressions,
 * then the better position, the order the daily overlap fixes use
 * (lib/keywords/overlap-fixes.ts, `compareStrength`). Pure.
 */
export function pickKeeper(members: readonly OverlapMember[]): Pick<OverlapCluster, "keeperKeywordId" | "keeperBasis" | "recommendation"> {
  const published = members.filter((m) => m.article?.publishedUrl);
  if (published.length === 0) {
    return {
      keeperKeywordId: null,
      keeperBasis: "nothing_published",
      recommendation: "None of these is published yet. GetTrafficFast writes one of them, not all: the others are held or taken off the calendar.",
    };
  }
  if (published.length === 1) {
    return {
      keeperKeywordId: published[0].keywordId,
      keeperBasis: "only_published",
      recommendation: `GetTrafficFast keeps "${published[0].keyword}": it is the only one published. The others are held or taken off the calendar.`,
    };
  }
  const measured = published.filter((m) => (m.searchConsole?.days ?? 0) > 0);
  if (measured.length === 0) {
    return {
      keeperKeywordId: null,
      keeperBasis: "not_measured",
      recommendation:
        "Search Console has measured none of these articles yet, so GetTrafficFast keeps the oldest one and fixes the others on its own (each is retargeted on another search or folded into it with a link).",
    };
  }
  const ranked = [...measured].sort((a, b) => {
    const byClicks = (b.searchConsole?.clicks ?? 0) - (a.searchConsole?.clicks ?? 0);
    if (byClicks !== 0) return byClicks;
    const byImpressions = (b.searchConsole?.impressions ?? 0) - (a.searchConsole?.impressions ?? 0);
    if (byImpressions !== 0) return byImpressions;
    // A measured position beats an unmeasured one; lower is better.
    const pa = a.searchConsole?.position ?? Number.POSITIVE_INFINITY;
    const pb = b.searchConsole?.position ?? Number.POSITIVE_INFINITY;
    return pa - pb;
  });
  const [best, second] = ranked;
  const clicks = best.searchConsole?.clicks ?? 0;
  const impressions = best.searchConsole?.impressions ?? 0;
  const position = best.searchConsole?.position;
  const sameClicks = second !== undefined && (second.searchConsole?.clicks ?? 0) === clicks;
  const tied = sameClicks && (second.searchConsole?.impressions ?? 0) === impressions;
  const others = "the others are fixed by GetTrafficFast's daily run (retargeted on another search, or folded into it with a link)";
  if (!sameClicks && clicks > 0) {
    return { keeperKeywordId: best.keywordId, keeperBasis: "most_clicks", recommendation: `GetTrafficFast keeps "${best.keyword}": the most Search Console clicks of the cluster (${clicks}); ${others}.` };
  }
  return {
    keeperKeywordId: best.keywordId,
    keeperBasis: tied ? "best_position" : "most_impressions",
    recommendation: tied
      ? `GetTrafficFast keeps "${best.keyword}": the same clicks and impressions as the next one, at a better average position${position !== null && position !== undefined ? ` (${formatPosition(position)})` : ""}; ${others}.`
      : `GetTrafficFast keeps "${best.keyword}": the most Search Console impressions of the cluster (${impressions}); ${others}.`,
  };
}

export type OverlappingTopicsRead = { ok: true; clusters: OverlapCluster[] } | { ok: false; error: unknown };

/**
 * How many clusters `loadOverlappingTopics` would report, from topics already
 * read: the Content screen's notice says how many, and its link shows them.
 */
export function countOverlapClusters(topics: SiteTopics): number {
  return clusterDuplicates(activeKeywords(topics).map(keywordEntry)).length;
}

/** The keywords that are still topics of their own: a merged one is part of the one kept. */
function activeKeywords(topics: SiteTopics): TopicKeyword[] {
  return topics.keywords.filter((k) => k.status !== MERGED_KEYWORD_STATUS);
}

/**
 * The clusters of overlapping keywords the site already has, each member
 * with its article and what Search Console counted for it, and the member
 * to keep. Clusters with a published article come first, then by size.
 */
export async function loadOverlappingTopics(supabase: SupabaseClient, businessId: string): Promise<OverlappingTopicsRead> {
  const topics = await loadSiteTopics(supabase, businessId, { serp: true });
  if (!topics.ok) return topics;

  const keywordById = new Map(topics.keywords.map((k) => [k.id, k]));
  const articleById = new Map(topics.articles.map((a) => [a.id, a]));
  const found = clusterDuplicates(activeKeywords(topics).map(keywordEntry));
  if (found.length === 0) return { ok: true, clusters: [] };

  const memberKeywords = found.map((cluster) =>
    cluster.members.flatMap((entry) => {
      const keyword = keywordById.get(entry.id.slice("keyword:".length));
      return keyword ? [keyword] : [];
    })
  );
  const articleIds = [
    ...new Set(memberKeywords.flat().flatMap((k) => (k.articleId && articleById.has(k.articleId) ? [k.articleId] : []))),
  ];

  const metricsByArticle = new Map<string, Array<{ position: number | null; impressions: number | null; clicks: number | null }>>();
  if (articleIds.length > 0) {
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await readAllRows((from, to) =>
        supabase
          .from("content_metrics")
          .select("article_id, captured_on, position, impressions, clicks, source")
          .in("article_id", articleIds)
          .eq("source", "search_console")
          .order("captured_on", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to)
      );
    } catch (error) {
      return { ok: false, error };
    }
    const num = (value: unknown): number | null => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value));
    for (const row of rows) {
      const articleId = str(row.article_id);
      if (!articleId) continue;
      const list = metricsByArticle.get(articleId) ?? [];
      list.push({ position: num(row.position), impressions: num(row.impressions), clicks: num(row.clicks) });
      metricsByArticle.set(articleId, list);
    }
  }

  const clusters = found.map((cluster, i): OverlapCluster => {
    const members = memberKeywords[i].map((keyword): OverlapMember => {
      const article = keyword.articleId ? (articleById.get(keyword.articleId) ?? null) : null;
      return {
        keywordId: keyword.id,
        keyword: keyword.keyword,
        status: keyword.status,
        article: article
          ? { id: article.id, status: article.status, title: article.title, publishedUrl: article.publishedUrl, scheduledDate: article.scheduledDate }
          : null,
        searchConsole: article ? totalsOf(metricsByArticle.get(article.id) ?? []) : null,
      };
    });
    return { members, reasons: cluster.reasons, ...pickKeeper(members) };
  });

  const publishedIn = (cluster: OverlapCluster) => cluster.members.filter((m) => m.article?.publishedUrl).length;
  clusters.sort((a, b) => publishedIn(b) - publishedIn(a) || b.members.length - a.members.length);
  return { ok: true, clusters };
}

// ── One article about to be written or published ───────────────────────────

const AHEAD_STAGE: Record<string, number> = { published: 0, generating: 1, generated: 1, needs_review: 1, queued: 2, failed: 3 };

function stageRank(article: TopicArticle): number {
  if (article.publishedUrl) return 0;
  return AHEAD_STAGE[article.status] ?? 3;
}

/** Whether `other` is ahead of `mine` on the calendar: live first, then written, then the earlier day. */
function isAhead(other: TopicArticle, mine: TopicArticle): boolean {
  const a = stageRank(other);
  const b = stageRank(mine);
  if (a !== b) return a < b;
  if (a === 2) {
    const byDate = (other.scheduledDate ?? "").localeCompare(mine.scheduledDate ?? "");
    if (byDate !== 0) return byDate < 0;
  }
  return (other.createdAt ?? "").localeCompare(mine.createdAt ?? "") < 0 || ((other.createdAt ?? "") === (mine.createdAt ?? "") && other.id < mine.id);
}

/**
 * Why `articleId` may not be written or published now for overlapping a
 * topic the site has committed to ahead of it, or null when it may. Pure.
 *
 * Ahead means: published, then being written or written, then scheduled on
 * an earlier day. A published article is never refused here (rewriting it
 * adds no page; the daily overlap fixes decide which live page keeps a
 * topic), unless its topic was folded into another article: such a page is
 * never rewritten or promoted again. A draft held for overlapping is refused
 * while its topic stays folded. The one rule every entry point asks:
 * generate_article and Regenerate, retry_article, the generation run,
 * publish_article and the automatic publication.
 */
export function articleTopicRefusal(topics: SiteTopics, articleId: string): ScheduleRefusal | null {
  const article = topics.articles.find((a) => a.id === articleId);
  if (!article) return null;
  const keyword =
    (article.keywordId ? topics.keywords.find((k) => k.id === article.keywordId) : undefined) ??
    topics.keywords.find((k) => k.articleId === article.id);
  if (!keyword) return null;
  if (keyword.status === MERGED_KEYWORD_STATUS) {
    const of: DuplicateOf = {
      keywordId: keyword.id,
      keyword: keyword.keyword,
      status: keyword.status,
      articleId: article.id,
      articleTitle: article.title,
      publishedUrl: article.publishedUrl,
      reason: "same_words",
      why: "its topic was folded into another article the site keeps",
    };
    return {
      keywordId: keyword.id,
      keyword: keyword.keyword,
      duplicateOf: of,
      reason: `"${keyword.keyword}" was folded into another article of the site that covers the same topic, so it is not written, published or promoted again.`,
    };
  }
  if (article.publishedUrl) return null;

  const ahead = topics.articles.filter((a) => a.id !== article.id && isAhead(a, article));
  const aheadIds = new Set(ahead.map((a) => a.id));
  const index = duplicateIndex([
    ...topics.keywords
      .filter((k) => k.status !== MERGED_KEYWORD_STATUS && k.id !== keyword.id && k.articleId && aheadIds.has(k.articleId))
      .map(keywordEntry),
    ...ahead.filter((a) => a.status === "published" && a.title).map((a) => ({ id: articleEntryId(a.id), text: a.title as string, kind: "title" as const })),
  ]);
  const match = index.find(keywordEntry(keyword));
  if (!match) return null;
  const duplicateOf = describe(topics, match.entry.id, match.reason);
  return { keywordId: keyword.id, keyword: keyword.keyword, duplicateOf, reason: refusalText(keyword.keyword, duplicateOf) };
}

/** `articleTopicRefusal` for one article, reading the site's topics. Null when the topics cannot be read: the caller's own checks stand. */
export async function articleOverlap(supabase: SupabaseClient, businessId: string, articleId: string): Promise<ScheduleRefusal | null> {
  const topics = await loadSiteTopics(supabase, businessId, { serp: true });
  if (!topics.ok) {
    console.error("Error reading the site's topics for an overlap check:", topics.error);
    return null;
  }
  return articleTopicRefusal(topics, articleId);
}

/**
 * The site's live pages whose topic was folded into another article (the
 * overlap fixes' `consolidate`): they stay live and are never promoted again
 * (Push page 3, refresh, regeneration).
 */
export async function foldedArticleIds(supabase: SupabaseClient, businessId: string): Promise<Set<string>> {
  const { data } = await supabase
    .from("keywords")
    .select("article_id")
    .eq("business_id", businessId)
    .eq("status", MERGED_KEYWORD_STATUS)
    .not("article_id", "is", null);
  return new Set(((data ?? []) as Array<{ article_id: unknown }>).map((row) => String(row.article_id)));
}
