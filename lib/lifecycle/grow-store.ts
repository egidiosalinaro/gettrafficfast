import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueJob } from "@/lib/jobs/queue";
import { foldedArticleIds } from "@/lib/keywords/overlap";
import { loadPageQueries } from "@/lib/keywords/overlap-fix-store";
import {
  autopilotCadenceDays,
  ctrOf,
  GROW_EXCLUSION_TEXT,
  GROWS_PER_SITE_PER_DAY,
  growEligibility,
  selectGrowCandidates,
  type GrowArticleInput,
  type GrowExclusion,
  type GrowOpportunity,
  type PageQuery,
} from "./grow";
import { baselineWindow, dayOf, windowStats } from "./push";
import { GROW_ARTICLE, loadPushInputs, loadWatermark, PUSH_COLUMNS, toPushView, type ArticlePushView, type SiteArticle } from "./push-store";

/**
 * Grow what Google already shows, the I/O half (docs/LIFECYCLE.md): what
 * the pure rules in ./grow.ts decide from, the daily sweep's records and
 * jobs, the on-demand request, and the reads Growth, Today, Autopilot and
 * the tools share.
 *
 * The record is `article_pushes` with `program` 'grow': one record for
 * Push page 3's rows and this system's (./push-store.ts reads both, measures
 * both). Every read is narrowed by site; writes go through the service role
 * with the verified user and site.
 */

export { GROW_ARTICLE };

type Row = Record<string, unknown>;

export interface SiteGrowth {
  watermark: string;
  articles: SiteArticle[];
  inputs: GrowArticleInput[];
  /** Search Console days per article since the baseline's start. */
  metrics: Awaited<ReturnType<typeof loadPushInputs>>["metrics"];
  /** Rows of growth recorded today (UTC) for the site, by the sweep. */
  grownToday: number;
}

/** Everything `selectGrowCandidates` reads for a site, in a fixed number of reads; null without Search Console. */
export async function loadGrowInputs(
  supabase: SupabaseClient,
  businessId: string,
  now: Date,
  onlyArticleId?: string
): Promise<SiteGrowth | null> {
  const watermark = await loadWatermark(supabase, businessId);
  if (!watermark) return null;
  const dayStart = `${dayOf(now.toISOString())}T00:00:00.000Z`;
  const [{ articles, inputs, metrics }, folded, queries, today] = await Promise.all([
    loadPushInputs(supabase, businessId, watermark, now, onlyArticleId),
    foldedArticleIds(supabase, businessId),
    loadPageQueries(supabase, businessId, 28),
    supabase
      .from("article_pushes")
      .select("id")
      .eq("business_id", businessId)
      .eq("program", "grow")
      .eq("origin", "sweep")
      .gte("created_at", dayStart),
  ]);
  return {
    watermark,
    articles,
    metrics,
    inputs: inputs.map((input) => ({
      articleId: input.articleId,
      publishedUrl: input.publishedUrl,
      folded: folded.has(input.articleId),
      busy: input.busy,
      lastGrowAt: input.lastPushAt,
      lastEditedAt: input.lastEditedAt,
      queries: (queries.get(input.articleId) ?? []) as PageQuery[],
    })),
    grownToday: (today.data ?? []).length,
  };
}

/** Records one growth (`selected`) and queues its job. */
async function recordAndStartGrowth(params: {
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  articleId: string;
  origin: "sweep" | "on_demand";
  opportunity: GrowOpportunity;
  metrics: Awaited<ReturnType<typeof loadPushInputs>>["metrics"];
  watermark: string;
  now: Date;
}): Promise<ArticlePushView> {
  const { admin, opportunity: o } = params;
  const window = baselineWindow(params.watermark);
  const before = windowStats(params.metrics.get(params.articleId) ?? [], window.start, window.end);
  const { data, error } = await admin
    .from("article_pushes")
    .insert({
      user_id: params.userId,
      business_id: params.businessId,
      article_id: params.articleId,
      program: "grow",
      origin: params.origin,
      status: "selected",
      main_query: o.query,
      query_impressions: o.impressions,
      query_clicks: o.clicks,
      query_position: o.position,
      before_start: before.start,
      before_end: before.end,
      before_position: before.position,
      before_impressions: before.impressions,
      before_clicks: before.clicks,
      opportunity: {
        impressions: o.impressions,
        clicks: o.clicks,
        ctr: ctrOf(o.clicks, o.impressions),
        position: o.position,
        expectedCtr: o.expectedCtr,
        missedClicks: o.missedClicks,
        score: o.score,
        otherQueries: o.otherQueries,
      },
      created_at: params.now.toISOString(),
    })
    .select(PUSH_COLUMNS)
    .single();
  if (error || !data) throw new Error(`article_pushes insert failed: ${error?.message ?? "no row"}`);
  const jobId = await enqueueJob({
    supabase: admin,
    userId: params.userId,
    businessId: params.businessId,
    type: GROW_ARTICLE,
    articleId: params.articleId,
    input: { pushId: data.id, articleId: params.articleId },
    maxAttempts: 2,
  });
  await admin.from("article_pushes").update({ job_id: jobId }).eq("id", data.id);
  return toPushView(data as Row, params.now);
}

/**
 * The daily sweep for one site (whose owner pays and did not turn growth
 * off: the cron checks): at most `GROWS_PER_SITE_PER_DAY` articles a UTC
 * day, the largest opportunity first, each recorded and its job queued.
 * Choosing is free (stored rows).
 */
export async function sweepSiteGrowth(params: {
  admin: SupabaseClient;
  businessId: string;
  userId: string;
  now?: Date;
}): Promise<{ status: "no_search_console" } | { status: "swept"; selected: number; waiting: number; excluded: number }> {
  const now = params.now ?? new Date();
  const site = await loadGrowInputs(params.admin, params.businessId, now);
  if (!site) return { status: "no_search_console" };
  const { candidates, waiting, excluded } = selectGrowCandidates({ articles: site.inputs, now, grownToday: site.grownToday });
  let selected = 0;
  for (const candidate of candidates) {
    await recordAndStartGrowth({
      admin: params.admin,
      userId: params.userId,
      businessId: params.businessId,
      articleId: candidate.articleId,
      origin: "sweep",
      opportunity: candidate.opportunity,
      metrics: site.metrics,
      watermark: site.watermark,
      now,
    });
    selected += 1;
  }
  return { status: "swept", selected, waiting: Math.max(0, waiting - selected), excluded: excluded.length };
}

export type GrowRequestResult =
  | { ok: true; push: ArticlePushView }
  | { ok: false; status: 404 | 409; code: "not_found" | "not_eligible" | "conflict"; error: string };

/**
 * `push_article` and the article modal's "Push this article": grow one
 * article now. The band and the minimum impressions do not apply (the
 * person decides); the rules that keep the measurement clean do (live, not
 * folded, nothing running, not changed by growth in 21 days or at all in
 * 14, Search Console lists a search for it). The paywall and the spend
 * ceiling are the caller's; the worker checks them again.
 */
export async function requestArticleGrowth(params: {
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  articleId: string;
  now?: Date;
}): Promise<GrowRequestResult> {
  const now = params.now ?? new Date();
  const { data: article } = await params.admin
    .from("articles")
    .select("id, status")
    .eq("id", params.articleId)
    .eq("business_id", params.businessId)
    .eq("user_id", params.userId)
    .maybeSingle();
  if (!article) return { ok: false, status: 404, code: "not_found", error: "No such article on this site." };
  if (article.status !== "published") return { ok: false, status: 409, code: "not_eligible", error: "Only a published article can be improved." };
  const site = await loadGrowInputs(params.admin, params.businessId, now, params.articleId);
  if (!site) {
    return { ok: false, status: 409, code: "not_eligible", error: "Connect Search Console first: what to improve is chosen and measured from its numbers." };
  }
  const input = site.inputs[0];
  if (!input) return { ok: false, status: 404, code: "not_found", error: "No such article on this site." };
  const verdict = growEligibility(input, { now, ignoreBand: true });
  if (!verdict.ok) {
    return {
      ok: false,
      status: 409,
      code: verdict.reason === "busy" ? "conflict" : "not_eligible",
      error: `This article cannot be improved now: ${GROW_EXCLUSION_TEXT[verdict.reason]}.`,
    };
  }
  const push = await recordAndStartGrowth({
    admin: params.admin,
    userId: params.userId,
    businessId: params.businessId,
    articleId: params.articleId,
    origin: "on_demand",
    opportunity: verdict.opportunity,
    metrics: site.metrics,
    watermark: site.watermark,
    now,
  });
  return { ok: true, push };
}

// ── Reads ──────────────────────────────────────────────────────────────────

/**
 * How many opportunities wait on a site: what the Autopilot cadence reads
 * (`autopilotCadenceDays`). Null without Search Console (not measured: the
 * cadence stays daily). Free: stored rows.
 */
export async function countGrowthOpportunities(supabase: SupabaseClient, businessId: string, now: Date = new Date()): Promise<number | null> {
  const site = await loadGrowInputs(supabase, businessId, now);
  if (!site) return null;
  return selectGrowCandidates({ articles: site.inputs, now, cap: 0 }).waiting;
}

/** The Autopilot cadence for a site: one new article every N days (docs/AUTOPILOT.md, "Fewer new articles while growth waits"). */
export async function growthCadence(supabase: SupabaseClient, businessId: string, now: Date = new Date()): Promise<{ everyDays: number; waiting: number | null }> {
  const waiting = await countGrowthOpportunities(supabase, businessId, now).catch(() => null);
  return { everyDays: autopilotCadenceDays(waiting), waiting };
}

export interface GrowthOpportunityView {
  articleId: string;
  title: string;
  keyword: string;
  publishedUrl: string | null;
  /**
   * waiting: an opportunity GTF will grow (today or a next day);
   * growing: changed by growth in the last 21 days, being measured;
   * not_eligible: left out, `reason` says why (top 3, too few impressions,
   * not measured…).
   */
  state: "waiting" | "growing" | "not_eligible";
  reason: string | null;
  /** The search the page gets most impressions for; null when Search Console lists none (not measured). */
  query: string | null;
  impressions: number | null;
  clicks: number | null;
  /** null with no impression: never 0 for "not measured". */
  ctr: number | null;
  position: number | null;
  expectedCtr: number | null;
  missedClicks: number | null;
  score: number | null;
  /** The newest growth (or push) of the article, with what changed and the outcome. */
  latest: ArticlePushView | null;
}

export interface GrowthListing {
  state: "no_search_console" | "ready";
  /** Opportunities waiting (the rules passed), the ones over today's cap included. */
  waiting: number | null;
  /** One new article every N days while growth waits (docs/AUTOPILOT.md). */
  cadenceDays: number;
  /** Articles growth changed today (UTC): applied or proposed. */
  improvedToday: number;
  /** What one site may get per day. */
  dailyCap: number;
  items: GrowthOpportunityView[];
}

/**
 * Growth's "Growing" section and `list_growth_opportunities`: every
 * published article with its main search, click-through rate against what
 * its position should earn, and its state; the newest growth of each with
 * its changes and outcome. Waiting first (largest opportunity first), then
 * growing (newest first), then the rest.
 */
export async function listGrowthOpportunities(
  supabase: SupabaseClient,
  businessId: string,
  options: { now?: Date; limit?: number } = {}
): Promise<GrowthListing> {
  const now = options.now ?? new Date();
  const site = await loadGrowInputs(supabase, businessId, now);
  const today = await growthToday(supabase, businessId, now);
  if (!site) return { state: "no_search_console", waiting: null, cadenceDays: 1, improvedToday: today.improved, dailyCap: GROWS_PER_SITE_PER_DAY, items: [] };
  const ids = site.articles.map((a) => a.id);
  const latest = new Map<string, ArticlePushView>();
  if (ids.length > 0) {
    const { data } = await supabase
      .from("article_pushes")
      .select(PUSH_COLUMNS)
      .eq("business_id", businessId)
      .in("article_id", ids)
      .in("status", ["selected", "applied", "proposed"])
      .order("created_at", { ascending: false })
      .limit(500);
    for (const row of (data ?? []) as Row[]) {
      const id = String(row.article_id);
      if (!latest.has(id)) latest.set(id, toPushView(row, now));
    }
  }
  const byId = new Map(site.articles.map((a) => [a.id, a]));
  const items: GrowthOpportunityView[] = site.inputs.map((input) => {
    const article = byId.get(input.articleId) as SiteArticle;
    const verdict = growEligibility(input, { now });
    const top = [...input.queries].sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)[0] ?? null;
    const reason: GrowExclusion | null = verdict.ok ? null : verdict.reason;
    const base = {
      articleId: input.articleId,
      title: article.title,
      keyword: article.keyword,
      publishedUrl: article.publishedUrl,
      latest: latest.get(input.articleId) ?? null,
    };
    if (verdict.ok) {
      const o = verdict.opportunity;
      return {
        ...base,
        state: "waiting" as const,
        reason: null,
        query: o.query,
        impressions: o.impressions,
        clicks: o.clicks,
        ctr: ctrOf(o.clicks, o.impressions),
        position: o.position,
        expectedCtr: o.expectedCtr,
        missedClicks: o.missedClicks,
        score: o.score,
      };
    }
    const growing = reason === "grown_recently" || reason === "busy";
    return {
      ...base,
      state: growing && base.latest ? ("growing" as const) : ("not_eligible" as const),
      reason: reason ? GROW_EXCLUSION_TEXT[reason] : null,
      query: top?.query ?? null,
      impressions: top?.impressions ?? null,
      clicks: top?.clicks ?? null,
      ctr: top ? ctrOf(top.clicks, top.impressions) : null,
      position: top?.position === null || top?.position === undefined ? null : Math.round(top.position * 10) / 10,
      expectedCtr: null,
      missedClicks: null,
      score: null,
    };
  });
  const rank = { waiting: 0, growing: 1, not_eligible: 2 } as const;
  items.sort(
    (a, b) =>
      rank[a.state] - rank[b.state] ||
      (b.score ?? -1) - (a.score ?? -1) ||
      (b.latest?.createdAt ?? "").localeCompare(a.latest?.createdAt ?? "") ||
      (b.impressions ?? -1) - (a.impressions ?? -1) ||
      a.articleId.localeCompare(b.articleId)
  );
  const waiting = items.filter((i) => i.state === "waiting").length;
  return {
    state: "ready",
    waiting,
    cadenceDays: autopilotCadenceDays(waiting),
    improvedToday: today.improved,
    dailyCap: GROWS_PER_SITE_PER_DAY,
    items: items.slice(0, options.limit ?? 200),
  };
}

/**
 * What growth did today on a site (UTC day): the articles it changed
 * (applied or proposed). Today's line "GTF improved N articles today" reads
 * this (get_today-compatible: `{ improved, articleIds }`).
 */
export async function growthToday(supabase: SupabaseClient, businessId: string, now: Date = new Date()): Promise<{ improved: number; articleIds: string[] }> {
  const dayStart = `${dayOf(now.toISOString())}T00:00:00.000Z`;
  const { data } = await supabase
    .from("article_pushes")
    .select("article_id, status, applied_at, updated_at")
    .eq("business_id", businessId)
    .eq("program", "grow")
    .in("status", ["applied", "proposed"])
    .gte("updated_at", dayStart);
  const ids = [...new Set(((data ?? []) as Row[]).map((row) => String(row.article_id)))];
  return { improved: ids.length, articleIds: ids };
}
