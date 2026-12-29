import type { SupabaseClient } from "@supabase/supabase-js";
import { transitionArticle } from "@/lib/domain/lifecycle";
import { enqueueJob } from "@/lib/jobs/queue";
import { readAllRows } from "@/lib/supabase/read-all";
import { countOverlapClusters, loadSiteTopics, MERGED_KEYWORD_STATUS, totalsOf, type SiteTopics } from "./overlap";
import {
  FIX_OVERLAP,
  fixSentence,
  planOverlapFixes,
  type ArticleStrength,
  type OverlapFixAction,
  type OverlapFixStatus,
  type PageQuery,
  type PlannedFix,
  type PriorFix,
} from "./overlap-fixes";
import { applyOverlapResolution, planOverlapResolution, topicsAfterResolution } from "./resolve-overlaps";

/**
 * The overlap fixes' reads and writes (the rule is lib/keywords/
 * overlap-fixes.ts): the daily sweep for one site, and the status the
 * Content screen, get_content and list_duplicate_keywords report.
 *
 * Every read and write names the site. The sweep runs on the service role
 * (cron); the status read runs on the caller's client, and a site whose
 * `overlap_fixes` cannot be read (the migration not applied yet) reports
 * no fixes rather than failing the page.
 */

/** How far back earlier fixes are read: the retarget cooldown and the screens' "what was done". */
export const PRIOR_FIX_DAYS = 60;
/** Fixes the status shows. */
export const STATUS_FIXES = 20;

const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const num = (value: unknown): number | null => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value));

function dayStart(day: string): string {
  return `${day}T00:00:00.000Z`;
}

function daysAgo(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

/**
 * What Search Console measured for each article: content_metrics over every
 * stored day, else the 28-day searches. Throws when either cannot be read:
 * which page is kept is never decided on part of the numbers.
 */
export async function loadArticleStrength(
  supabase: SupabaseClient,
  businessId: string,
  articleIds: readonly string[]
): Promise<Map<string, ArticleStrength>> {
  const strength = new Map<string, ArticleStrength>();
  if (articleIds.length === 0) return strength;
  const [metrics, searches] = await Promise.all([
    readAllRows(
      (from, to) =>
        supabase
          .from("content_metrics")
          .select("article_id, position, impressions, clicks")
          .in("article_id", [...articleIds])
          .eq("source", "search_console")
          .order("captured_on", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to),
      { label: "content metrics" }
    ),
    readAllRows(
      (from, to) =>
        supabase
          .from("search_queries")
          .select("article_id, impressions, clicks, position")
          .eq("business_id", businessId)
          .eq("window_days", 28)
          .in("article_id", [...articleIds])
          .order("page", { ascending: true })
          .order("query", { ascending: true })
          .range(from, to),
      { label: "search queries" }
    ),
  ]);
  const rowsBy = new Map<string, Array<{ position: number | null; impressions: number | null; clicks: number | null }>>();
  for (const row of metrics) {
    const id = str(row.article_id);
    if (!id) continue;
    rowsBy.set(id, [...(rowsBy.get(id) ?? []), { position: num(row.position), impressions: num(row.impressions), clicks: num(row.clicks) }]);
  }
  for (const [id, rows] of rowsBy) {
    const totals = totalsOf(rows);
    strength.set(id, { clicks: totals.clicks, impressions: totals.impressions, position: totals.position });
  }
  // An article Search Console has no daily row for, but whose searches are
  // stored: the 28 days' sums. Never a zero for "not measured".
  const fromSearches = new Map<string, Array<{ position: number | null; impressions: number | null; clicks: number | null }>>();
  for (const row of searches) {
    const id = str(row.article_id);
    if (!id || strength.has(id)) continue;
    fromSearches.set(id, [...(fromSearches.get(id) ?? []), { position: num(row.position), impressions: num(row.impressions), clicks: num(row.clicks) }]);
  }
  for (const [id, rows] of fromSearches) {
    const totals = totalsOf(rows);
    strength.set(id, { clicks: totals.clicks, impressions: totals.impressions, position: totals.position });
  }
  return strength;
}

/** The searches Google showed each article for, over the newest 28 (or 7) days, every one stored. Throws when they cannot be read. */
export async function loadPageQueries(supabase: SupabaseClient, businessId: string, windowDays: 7 | 28 = 28): Promise<Map<string, PageQuery[]>> {
  const rows = await readAllRows(
    (from, to) =>
      supabase
        .from("search_queries")
        .select("article_id, query, impressions, clicks, position")
        .eq("business_id", businessId)
        .eq("window_days", windowDays)
        .not("article_id", "is", null)
        .gt("impressions", 0)
        .order("impressions", { ascending: false })
        .order("page", { ascending: true })
        .order("query", { ascending: true })
        .range(from, to),
    { label: "search queries" }
  );
  // One article can have rows under several addresses (before and after a
  // move, lib/analytics/url.ts articleUrlMatcher): one search is summed
  // across them, the position weighted by impressions.
  const sums = new Map<string, Map<string, { impressions: number; clicks: number; weighted: number; weight: number }>>();
  for (const row of rows) {
    const id = str(row.article_id);
    const query = str(row.query);
    if (!id || !query) continue;
    const impressions = num(row.impressions) ?? 0;
    const position = num(row.position);
    const perArticle = sums.get(id) ?? new Map();
    const sum = perArticle.get(query) ?? { impressions: 0, clicks: 0, weighted: 0, weight: 0 };
    sum.impressions += impressions;
    sum.clicks += num(row.clicks) ?? 0;
    if (position !== null) {
      sum.weighted += position * impressions;
      sum.weight += impressions;
    }
    perArticle.set(query, sum);
    sums.set(id, perArticle);
  }
  const byArticle = new Map<string, PageQuery[]>();
  for (const [id, perArticle] of sums) {
    byArticle.set(
      id,
      [...perArticle.entries()]
        .map(([query, sum]) => ({ query, impressions: sum.impressions, clicks: sum.clicks, position: sum.weight > 0 ? sum.weighted / sum.weight : null }))
        .sort((a, b) => b.impressions - a.impressions)
    );
  }
  return byArticle;
}

export interface OverlapFixRow {
  id: string;
  articleId: string | null;
  keeperArticleId: string | null;
  keyword: string;
  keeperKeyword: string | null;
  action: OverlapFixAction;
  status: OverlapFixStatus;
  query: string | null;
  detail: string | null;
  oldTitle: string | null;
  newTitle: string | null;
  createdAt: string;
}

function fixRow(row: Record<string, unknown>): OverlapFixRow {
  return {
    id: String(row.id),
    articleId: str(row.article_id),
    keeperArticleId: str(row.keeper_article_id),
    keyword: str(row.keyword) ?? "",
    keeperKeyword: str(row.keeper_keyword),
    action: row.action as OverlapFixAction,
    status: row.status as OverlapFixStatus,
    query: str(row.query),
    detail: str(row.detail),
    oldTitle: str(row.old_title),
    newTitle: str(row.new_title),
    createdAt: str(row.created_at) ?? "",
  };
}

const FIX_COLUMNS = "id, article_id, keeper_article_id, keyword, keeper_keyword, action, status, query, detail, old_title, new_title, created_at";

/** The site's fixes of the last `days` days, newest first; `ok: false` when the table cannot be read. */
export async function loadOverlapFixes(
  supabase: SupabaseClient,
  businessId: string,
  options: { now?: Date; days?: number; limit?: number } = {}
): Promise<{ ok: true; fixes: OverlapFixRow[] } | { ok: false; error: unknown }> {
  const { data, error } = await supabase
    .from("overlap_fixes")
    .select(FIX_COLUMNS)
    .eq("business_id", businessId)
    .gte("created_at", daysAgo(options.now ?? new Date(), options.days ?? PRIOR_FIX_DAYS))
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 500);
  if (error) return { ok: false, error };
  return { ok: true, fixes: ((data ?? []) as Array<Record<string, unknown>>).map(fixRow) };
}

export interface OverlapSweepResult {
  /** Pool topics merged and queued duplicates taken off the calendar (lib/keywords/resolve-overlaps.ts). */
  resolved: number;
  /** Live pages queued for a retarget or a consolidation. */
  queued: number;
  held: number;
  removed: number;
  /** Live pages left for a later day (the daily cap). */
  deferred: number;
  errors: string[];
}

async function recordFix(
  admin: SupabaseClient,
  base: { userId: string; businessId: string; now: Date },
  fix: PlannedFix,
  status: OverlapFixStatus,
  extra: Record<string, unknown> = {}
) {
  return admin
    .from("overlap_fixes")
    .insert({
      user_id: base.userId,
      business_id: base.businessId,
      article_id: fix.articleId,
      keyword_id: fix.keywordId,
      keeper_article_id: fix.keeperArticleId,
      keyword: fix.keyword,
      keeper_keyword: fix.keeperKeyword,
      action: fix.action,
      status,
      query: fix.query,
      reason: fix.why,
      created_at: base.now.toISOString(),
      updated_at: base.now.toISOString(),
      ...extra,
    })
    .select("id")
    .single();
}

/** The sentence a held draft carries: what the calendar and publish_article show. */
export function holdText(keeperKeyword: string | null): string {
  return `Overlaps ${keeperKeyword ? `"${keeperKeyword}"` : "an article already on your site"}: publishing it would compete with it, so it is held and never published while it overlaps.`;
}

/**
 * One site's daily sweep. Free work first (the pool and the calendar,
 * drafts held, failed articles removed), then the live pages, each as a
 * `fix-overlap` job, at most `MAX_LIVE_FIXES_PER_DAY` a day, and only when
 * `liveFixes` is true (the owner pays and is under the spend ceiling: a
 * retarget is a model call).
 */
export async function sweepSiteOverlaps(input: {
  admin: SupabaseClient;
  businessId: string;
  userId: string;
  liveFixes: boolean;
  now?: Date;
}): Promise<OverlapSweepResult> {
  const { admin, businessId, userId } = input;
  const now = input.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const result: OverlapSweepResult = { resolved: 0, queued: 0, held: 0, removed: 0, deferred: 0, errors: [] };

  const prior = await loadOverlapFixes(admin, businessId, { now });
  if (!prior.ok) {
    result.errors.push("overlap fixes unreadable (is migration 20261205120000 applied?)");
    return result;
  }
  const read = await loadSiteTopics(admin, businessId, { serp: true });
  if (!read.ok) {
    result.errors.push("could not read the site's topics");
    return result;
  }

  // The pool and the calendar, as Autopilot resolves them: free.
  const resolution = await applyOverlapResolution({
    supabase: admin,
    businessId,
    today,
    plan: planOverlapResolution({ topics: read, today }),
  });
  result.errors.push(...resolution.errors);
  result.resolved = resolution.merged.length + resolution.unscheduled.length;
  const topics: SiteTopics = topicsAfterResolution(read, resolution);

  const live = topics.articles.filter((a) => a.status === "published" && a.publishedUrl).map((a) => a.id);
  const [strength, queries] = await Promise.all([loadArticleStrength(admin, businessId, live), loadPageQueries(admin, businessId)]);
  const priorFixes: PriorFix[] = prior.fixes.flatMap((f) => (f.articleId ? [{ articleId: f.articleId, action: f.action, status: f.status, createdAt: f.createdAt }] : []));
  const liveFixesToday = prior.fixes.filter(
    (f) => (f.action === "retarget" || f.action === "consolidate") && f.createdAt >= dayStart(today) && f.status !== "skipped"
  ).length;

  const plan = planOverlapFixes({ topics, strength, queries, prior: priorFixes, liveFixesToday: input.liveFixes ? liveFixesToday : Number.POSITIVE_INFINITY, today });
  result.deferred = plan.deferred;
  const base = { userId, businessId, now };

  for (const fix of plan.fixes) {
    if (fix.action === "hold") {
      const article = topics.articles.find((a) => a.id === fix.articleId);
      const reason = holdText(fix.keeperKeyword);
      try {
        if (article?.status === "generated") {
          await transitionArticle({
            supabase: admin,
            articleId: fix.articleId,
            userId,
            businessId,
            from: "generated",
            to: "needs_review",
            cause: reason,
            actor: "cron",
            patch: { last_error: reason },
          });
        } else {
          await admin.from("articles").update({ last_error: reason }).eq("id", fix.articleId).eq("business_id", businessId).eq("status", "needs_review");
        }
        await admin.from("keywords").update({ status: MERGED_KEYWORD_STATUS }).eq("id", fix.keywordId).eq("business_id", businessId);
        await recordFix(admin, base, fix, "applied", { detail: reason });
        result.held += 1;
      } catch (err) {
        result.errors.push(`draft not held (${err instanceof Error ? err.message : String(err)})`);
      }
      continue;
    }
    if (fix.action === "remove") {
      const { count, error } = await admin
        .from("articles")
        .delete({ count: "exact" })
        .eq("id", fix.articleId)
        .eq("business_id", businessId)
        .eq("status", "failed");
      if (error) {
        result.errors.push(`failed article not removed (${error.message})`);
        continue;
      }
      if (!count) continue;
      await admin.from("keywords").update({ status: MERGED_KEYWORD_STATUS, article_id: null }).eq("id", fix.keywordId).eq("business_id", businessId);
      await recordFix(admin, base, { ...fix }, "applied", { article_id: null });
      result.removed += 1;
      continue;
    }
    // A live page: recorded, then a job does the work (one model call for a retarget).
    const { data: row, error } = await recordFix(admin, base, fix, "queued");
    if (error || !row) {
      result.errors.push(`fix not recorded (${error?.message ?? "no row"})`);
      continue;
    }
    try {
      await enqueueJob({ supabase: admin, userId, businessId, type: FIX_OVERLAP, input: { fixId: row.id }, articleId: fix.articleId, maxAttempts: 2 });
      result.queued += 1;
    } catch (err) {
      await admin.from("overlap_fixes").update({ status: "failed", detail: "could not be queued" }).eq("id", row.id);
      result.errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return result;
}

// ── Status, for the screens and the tools ──────────────────────────────────

export interface OverlapFixView {
  action: OverlapFixAction;
  status: OverlapFixStatus;
  articleId: string | null;
  keeperArticleId: string | null;
  keyword: string;
  keeperKeyword: string | null;
  query: string | null;
  detail: string | null;
  /** What was done, in words. */
  sentence: string;
  createdAt: string;
}

export interface OverlapStatus {
  /** Groups of overlapping topics left now. */
  groups: number;
  /** Fixes waiting or running. */
  pending: number;
  /** The newest fixes, newest first. */
  recent: OverlapFixView[];
  /** False when the fixes could not be read: `recent` is then empty for that reason, not because nothing was done. */
  fixesReadable: boolean;
  /** The status in one sentence, for a screen or an agent to repeat as is. */
  summary: string;
}

/**
 * The line every surface says. It never asks the person to act: the daily
 * sweep resolves every group on its own (the owner's rule, 2026-12-05).
 */
export function overlapSummary(groups: number, pending: number, applied: number): string {
  if (groups === 0) {
    return applied > 0
      ? `No overlapping topics left. GetTrafficFast fixed ${applied} overlap${applied === 1 ? "" : "s"} in the last ${PRIOR_FIX_DAYS} days.`
      : "No overlapping topics.";
  }
  const groupsText = `${groups} group${groups === 1 ? "" : "s"} of overlapping topics`;
  return `Fixing ${groupsText}${pending > 0 ? ` (${pending} change${pending === 1 ? "" : "s"} in progress)` : ""}. GetTrafficFast resolves them on its own, a few pages a day: each weaker page is retargeted on a search it already gets, or folded into the stronger one with a link. Nothing needs doing on the site.`;
}

export async function loadOverlapStatus(supabase: SupabaseClient, businessId: string, options: { topics?: SiteTopics; now?: Date } = {}): Promise<OverlapStatus> {
  let groups = 0;
  if (options.topics) groups = countOverlapClusters(options.topics);
  else {
    const topics = await loadSiteTopics(supabase, businessId, { serp: true });
    if (topics.ok) groups = countOverlapClusters(topics);
  }
  const fixes = await loadOverlapFixes(supabase, businessId, { now: options.now, limit: 200 });
  const rows = fixes.ok ? fixes.fixes : [];
  const pending = rows.filter((f) => f.status === "queued").length;
  const applied = rows.filter((f) => f.status === "applied" || f.status === "stored").length;
  return {
    groups,
    pending,
    recent: rows.slice(0, STATUS_FIXES).map((f) => ({
      action: f.action,
      status: f.status,
      articleId: f.articleId,
      keeperArticleId: f.keeperArticleId,
      keyword: f.keyword,
      keeperKeyword: f.keeperKeyword,
      query: f.query,
      detail: f.detail,
      sentence: fixSentence(f),
      createdAt: f.createdAt,
    })),
    fixesReadable: fixes.ok,
    summary: overlapSummary(groups, pending, applied),
  };
}
