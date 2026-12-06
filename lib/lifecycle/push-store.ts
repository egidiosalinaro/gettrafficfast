import type { SupabaseClient } from "@supabase/supabase-js";
import { SEARCH_CONSOLE } from "@/lib/analytics/search-console";
import {
  afterWindow,
  baselineWindow,
  dayOf,
  measurementDue,
  PUSH_COOLDOWN_DAYS,
  PUSH_MEASURE_DAYS,
  PUSH_QUIET_DAYS,
  pushLine,
  windowStats,
  type MetricDay,
  type PushCandidateInput,
} from "./push";
import { ctrOf, GROW_OUTCOME_DAYS, growLine, type GrowAction, type GrowOutcome } from "./grow";
import { loadPageQueries } from "@/lib/keywords/overlap-fix-store";

/**
 * Push page 3, the I/O half (docs/LIFECYCLE.md, "Push page 3"): reading
 * what the pure rules in ./push.ts decide from, writing `article_pushes`,
 * enqueueing the `push-article` job, measuring after-values, and the reads
 * the screens and the tools share.
 *
 * Every read is narrowed by site; writes go through the service role with
 * the verified user and site, because `article_pushes` has no client write
 * policy.
 */

/** The job type; the workflow lives in lib/jobs/workflows/push-article.ts. */
export const PUSH_ARTICLE = "push-article";
/** Grow what Google already shows (lib/lifecycle/grow-store.ts): the job that replaced Push page 3's. */
export const GROW_ARTICLE = "grow-article";
const REFRESH_ARTICLE = "refresh-article";
const FIX_OVERLAP = "fix-overlap";

const DAY_MS = 86_400_000;

export interface PushLink {
  fromArticleId: string;
  fromUrl: string;
  fromTitle: string;
  anchor: string | null;
  mode: "existing" | "sentence" | null;
  sentence: string | null;
  /** applied: live on the site; proposed: for the customer to add; not_delivered: stored, the site refused the update; skipped: nothing fitted. */
  status: "applied" | "proposed" | "not_delivered" | "skipped";
  reason: string | null;
}

export interface PushAfter {
  start: string;
  end: string;
  days: number;
  position: number | null;
  impressions: number;
  clicks: number;
  measuredAt: string;
}

/** One action of a growth, as recorded (lib/jobs/workflows/grow-article.ts). */
export interface GrowActionRecord {
  action: GrowAction;
  /** applied: live; proposed: for the person to add; not_delivered: stored, the site refused; held: the fact gate refused it; skipped: nothing acceptable; not_needed: the article already does it. */
  status: "applied" | "proposed" | "not_delivered" | "held" | "skipped" | "not_needed";
  reason: string | null;
  before: string | null;
  after: string | null;
}

/** The main search's numbers when the growth was chosen (`article_pushes.opportunity`). */
export interface GrowOpportunityRecord {
  impressions: number;
  clicks: number;
  /** null with no impression. */
  ctr: number | null;
  position: number | null;
  expectedCtr: number | null;
  missedClicks: number | null;
  score: number | null;
  otherQueries: Array<{ query: string; impressions: number; clicks: number; position: number | null }>;
}

export interface ArticlePushView {
  id: string;
  articleId: string;
  /** push: Push page 3's rows (before 2026-12-06); grow: Grow what Google already shows. */
  program: "push" | "grow";
  origin: "sweep" | "on_demand";
  status: "selected" | "proposed" | "applied" | "skipped" | "failed" | "dismissed";
  skipReason: string | null;
  mainQuery: string | null;
  query: { impressions: number | null; clicks: number | null; position: number | null };
  before: { start: string | null; end: string | null; position: number | null; impressions: number | null; clicks: number | null };
  links: PushLink[];
  title: { old: string | null; new: string | null };
  metaDescription: { old: string | null; new: string | null };
  appliedBy: "platform" | "customer" | null;
  appliedAt: string | null;
  after14: PushAfter | null;
  after28: PushAfter | null;
  /** Growth only: the opportunity when chosen; null on push rows. */
  opportunity: GrowOpportunityRecord | null;
  /** Growth only: each action, in order; empty on push rows. */
  actions: GrowActionRecord[];
  /** The headline (H1) before and after; new is null when unchanged. */
  headline: { old: string | null; new: string | null };
  /** Growth only: the outcome 21 days after it went live; null until measured. */
  after21: GrowOutcome | null;
  /** "Pushed Nov 16: 37 → 29", "Improved Dec 6: CTR 0% → 2.1%, position 7 → 6", or null for one that changed nothing. */
  line: string | null;
  createdAt: string;
}

type Row = Record<string, unknown>;
const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

export const PUSH_COLUMNS =
  "id, article_id, program, origin, status, skip_reason, main_query, query_impressions, query_clicks, query_position, before_start, before_end, before_position, before_impressions, before_clicks, links, old_title, new_title, old_meta_description, new_meta_description, old_headline, new_headline, opportunity, actions, applied_by, applied_at, after_14, after_28, after_21, created_at";

export function toPushView(row: Row, now: Date = new Date()): ArticlePushView {
  const after14 = (row.after_14 as PushAfter | null) ?? null;
  const after28 = (row.after_28 as PushAfter | null) ?? null;
  const view: ArticlePushView = {
    id: String(row.id),
    articleId: String(row.article_id),
    program: row.program === "grow" ? "grow" : "push",
    origin: row.origin === "on_demand" ? "on_demand" : "sweep",
    status: String(row.status) as ArticlePushView["status"],
    skipReason: str(row.skip_reason),
    mainQuery: str(row.main_query),
    query: { impressions: num(row.query_impressions), clicks: num(row.query_clicks), position: num(row.query_position) },
    before: {
      start: str(row.before_start),
      end: str(row.before_end),
      position: num(row.before_position),
      impressions: num(row.before_impressions),
      clicks: num(row.before_clicks),
    },
    links: Array.isArray(row.links) ? (row.links as PushLink[]) : [],
    title: { old: str(row.old_title), new: str(row.new_title) },
    metaDescription: { old: str(row.old_meta_description), new: str(row.new_meta_description) },
    appliedBy: row.applied_by === "platform" || row.applied_by === "customer" ? row.applied_by : null,
    appliedAt: str(row.applied_at),
    after14,
    after28,
    opportunity: (row.opportunity as GrowOpportunityRecord | null) ?? null,
    actions: Array.isArray(row.actions) ? (row.actions as GrowActionRecord[]) : [],
    headline: { old: str(row.old_headline), new: str(row.new_headline) },
    after21: (row.after_21 as GrowOutcome | null) ?? null,
    line: null,
    createdAt: String(row.created_at),
  };
  if (view.program === "grow") {
    view.line = growLine(
      {
        status: view.status,
        createdAt: view.createdAt,
        appliedAt: view.appliedAt,
        before: { ctr: view.opportunity?.ctr ?? null, position: view.query.position },
        outcome: view.after21,
      },
      now
    );
    return view;
  }
  view.line = pushLine(
    {
      status: view.status,
      createdAt: view.createdAt,
      appliedAt: view.appliedAt,
      beforePosition: view.before.position,
      after14: after14 ? { position: after14.position } : null,
      after28: after28 ? { position: after28.position } : null,
    },
    now
  );
  return view;
}

// ── What selection reads ───────────────────────────────────────────────────

/** The newest day Search Console data is settled through for this site; null when nothing was ingested. */
export async function loadWatermark(supabase: SupabaseClient, businessId: string): Promise<string | null> {
  const { data } = await supabase
    .from("analytics_connections")
    .select("last_synced_on, status, site_url")
    .eq("business_id", businessId)
    .eq("provider", SEARCH_CONSOLE)
    .maybeSingle();
  if (!data || data.status === "disconnected" || !data.site_url) return null;
  return (data.last_synced_on as string | null) ?? null;
}

/** Search Console days per article of the site since `since`, every page of them. */
export async function loadSiteMetrics(supabase: SupabaseClient, businessId: string, since: string): Promise<Map<string, MetricDay[]>> {
  const byArticle = new Map<string, MetricDay[]>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("content_metrics")
      .select("article_id, captured_on, impressions, clicks, position")
      .eq("business_id", businessId)
      .eq("source", SEARCH_CONSOLE)
      .gte("captured_on", since)
      .order("captured_on", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`content_metrics: ${error.message}`);
    for (const row of (data ?? []) as Row[]) {
      const id = String(row.article_id);
      const list = byArticle.get(id) ?? [];
      list.push({
        capturedOn: String(row.captured_on),
        impressions: Number(row.impressions ?? 0),
        clicks: Number(row.clicks ?? 0),
        position: num(row.position),
      });
      byArticle.set(id, list);
    }
    if ((data ?? []).length < 1000) break;
  }
  return byArticle;
}

export interface SiteArticle {
  id: string;
  userId: string;
  publishedUrl: string | null;
  title: string;
  keyword: string;
}

/** What `pushEligibility` needs for the site's published articles, in a fixed number of reads. */
export async function loadPushInputs(
  supabase: SupabaseClient,
  businessId: string,
  watermark: string,
  now: Date,
  onlyArticleId?: string
): Promise<{ articles: SiteArticle[]; inputs: PushCandidateInput[]; metrics: Map<string, MetricDay[]> }> {
  let query = supabase
    .from("articles")
    .select("id, user_id, published_url, last_refreshed_at, title:canonical->>title, keyword:canonical->>keyword")
    .eq("business_id", businessId)
    .eq("status", "published");
  if (onlyArticleId) query = query.eq("id", onlyArticleId);
  const { data: rows, error } = await query.limit(500);
  if (error) throw new Error(`articles: ${error.message}`);
  const articles: SiteArticle[] = ((rows ?? []) as Row[]).map((row) => ({
    id: String(row.id),
    userId: String(row.user_id),
    publishedUrl: str(row.published_url)?.trim() || null,
    title: str(row.title) ?? "",
    keyword: str(row.keyword) ?? "",
  }));
  const ids = articles.map((a) => a.id);
  if (ids.length === 0) return { articles, inputs: [], metrics: new Map() };

  const quietSince = new Date(now.getTime() - PUSH_QUIET_DAYS * DAY_MS).toISOString();
  const pushSince = new Date(now.getTime() - PUSH_COOLDOWN_DAYS * DAY_MS).toISOString();
  const [metrics, versions, published, pushes, jobs] = await Promise.all([
    loadSiteMetrics(supabase, businessId, baselineWindow(watermark).start),
    supabase.from("article_versions").select("article_id, created_at").eq("business_id", businessId).gte("created_at", quietSince),
    // Going live counts as a change; a published → published event (a refresh
    // that was declined or discarded) changed nothing and does not.
    supabase
      .from("article_events")
      .select("article_id, created_at")
      .in("article_id", ids)
      .eq("to_state", "published")
      .neq("from_state", "published")
      .gte("created_at", quietSince),
    supabase.from("article_pushes").select("article_id, created_at").eq("business_id", businessId).gte("created_at", pushSince),
    supabase.from("jobs").select("article_id").in("article_id", ids).in("type", [REFRESH_ARTICLE, PUSH_ARTICLE, GROW_ARTICLE, FIX_OVERLAP]).in("status", ["pending", "running"]),
  ]);

  const latest = (rows: Row[] | null | undefined) => {
    const out = new Map<string, string>();
    for (const row of rows ?? []) {
      const id = String(row.article_id);
      const at = String(row.created_at);
      if (!out.has(id) || at > (out.get(id) as string)) out.set(id, at);
    }
    return out;
  };
  const edited = latest([...((versions.data ?? []) as Row[]), ...((published.data ?? []) as Row[])]);
  const pushed = latest((pushes.data ?? []) as Row[]);
  const busy = new Set(((jobs.data ?? []) as Row[]).map((row) => String(row.article_id)));
  const refreshed = new Map(((rows ?? []) as Row[]).map((row) => [String(row.id), str(row.last_refreshed_at)]));

  const inputs = articles.map((article) => {
    const candidates = [edited.get(article.id) ?? null, refreshed.get(article.id) ?? null].filter((v): v is string => Boolean(v));
    return {
      articleId: article.id,
      publishedUrl: article.publishedUrl,
      metrics: metrics.get(article.id) ?? [],
      lastPushAt: pushed.get(article.id) ?? null,
      lastEditedAt: candidates.sort().at(-1) ?? null,
      busy: busy.has(article.id),
    };
  });
  return { articles, inputs, metrics };
}

// ── Measuring ──────────────────────────────────────────────────────────────

/**
 * After-values for the site's applied pushes whose +14 or +28 window Search
 * Console now covers. Free: stored rows only. Called after every ingest, so
 * a window is measured the day its data settles. A window with no
 * impression stores a null position ("no impressions since"), never 0.
 */
export async function measureDuePushes(supabase: SupabaseClient, businessId: string, now: Date = new Date()): Promise<{ measured: number }> {
  const watermark = await loadWatermark(supabase, businessId);
  if (!watermark) return { measured: 0 };
  const { data } = await supabase
    .from("article_pushes")
    .select("id, article_id, program, main_query, applied_at, after_14, after_28, after_21")
    .eq("business_id", businessId)
    .eq("status", "applied")
    .not("applied_at", "is", null)
    .is("after_28", null)
    .limit(200);
  const wantsOutcome = (row: Row) => row.program === "grow" && row.after_21 == null && measurementDue(str(row.applied_at), GROW_OUTCOME_DAYS, watermark);
  const due = ((data ?? []) as Row[]).filter(
    (row) => wantsOutcome(row) || PUSH_MEASURE_DAYS.some((days) => row[`after_${days}`] == null && measurementDue(str(row.applied_at), days, watermark))
  );
  if (due.length === 0) return { measured: 0 };
  const earliest = due.map((row) => afterWindow(String(row.applied_at), 1).start).sort()[0];
  const metrics = await loadSiteMetrics(supabase, businessId, earliest);
  // The main search after the change: Search Console's newest 7-day snapshot, read once.
  const recent = due.some(wantsOutcome) ? await loadRecentQueries(supabase, businessId) : null;
  let measured = 0;
  for (const row of due) {
    const update: Record<string, unknown> = {};
    for (const days of PUSH_MEASURE_DAYS) {
      if (row[`after_${days}`] != null || !measurementDue(str(row.applied_at), days, watermark)) continue;
      const window = afterWindow(String(row.applied_at), days);
      const stats = windowStats(metrics.get(String(row.article_id)) ?? [], window.start, window.end);
      update[`after_${days}`] = { ...stats, measuredAt: now.toISOString() } satisfies PushAfter;
    }
    if (wantsOutcome(row)) {
      const window = afterWindow(String(row.applied_at), GROW_OUTCOME_DAYS);
      const page = windowStats(metrics.get(String(row.article_id)) ?? [], window.start, window.end);
      // Only a snapshot whose 7 days all fall after the change describes it; an older one is not measured.
      const query =
        recent && recent.start > dayOf(String(row.applied_at)) && str(row.main_query)
          ? (recent.byArticle.get(String(row.article_id)) ?? []).find((q) => q.query === row.main_query) ?? {
              query: String(row.main_query),
              impressions: 0,
              clicks: 0,
              position: null,
            }
          : null;
      update.after_21 = {
        page: { ...page, ctr: ctrOf(page.clicks, page.impressions) },
        query: query && recent
          ? {
              start: recent.start,
              end: recent.end,
              impressions: query.impressions,
              clicks: query.clicks,
              ctr: ctrOf(query.clicks, query.impressions),
              position: query.position === null ? null : Math.round(query.position * 10) / 10,
            }
          : null,
        measuredAt: now.toISOString(),
      } satisfies GrowOutcome;
    }
    if (Object.keys(update).length === 0) continue;
    update.updated_at = now.toISOString();
    const { error } = await supabase.from("article_pushes").update(update).eq("id", row.id).eq("business_id", businessId);
    if (!error) measured += 1;
  }
  return { measured };
}

/** The site's 7-day search snapshot per article, with its window; null when there is none. */
async function loadRecentQueries(supabase: SupabaseClient, businessId: string) {
  const { data } = await supabase
    .from("search_queries")
    .select("period_start, period_end")
    .eq("business_id", businessId)
    .eq("window_days", 7)
    .limit(1);
  const first = (data ?? [])[0] as Row | undefined;
  if (!first) return null;
  return { start: String(first.period_start), end: String(first.period_end), byArticle: await loadPageQueries(supabase, businessId, 7) };
}

// ── Reads ──────────────────────────────────────────────────────────────────

/** The site's pushes, newest first; `articleId` narrows to one article. */
export async function listArticlePushes(
  client: SupabaseClient,
  businessId: string,
  options: { articleId?: string; status?: ArticlePushView["status"]; limit?: number; now?: Date } = {}
): Promise<ArticlePushView[]> {
  let query = client.from("article_pushes").select(PUSH_COLUMNS).eq("business_id", businessId);
  if (options.articleId) query = query.eq("article_id", options.articleId);
  if (options.status) query = query.eq("status", options.status);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(options.limit ?? 50);
  if (error) throw new Error(`article_pushes: ${error.message}`);
  return ((data ?? []) as Row[]).map((row) => toPushView(row, options.now));
}

/**
 * The newest push that changed something (applied or proposed) per article:
 * what Growth's By article prints. One read for every article.
 */
export async function latestPushes(client: SupabaseClient, articleIds: readonly string[], now: Date = new Date()): Promise<Map<string, ArticlePushView>> {
  const out = new Map<string, ArticlePushView>();
  if (articleIds.length === 0) return out;
  const { data, error } = await client
    .from("article_pushes")
    .select(PUSH_COLUMNS)
    .in("article_id", [...articleIds])
    .in("status", ["applied", "proposed"])
    .order("created_at", { ascending: false });
  if (error) return out;
  for (const row of (data ?? []) as Row[]) {
    const id = String(row.article_id);
    if (!out.has(id)) out.set(id, toPushView(row, now));
  }
  return out;
}

export type PushResolution = "applied" | "dismissed";

/**
 * The customer's answer to a proposal: "I applied it" (the measurement
 * starts that day) or "Dismiss". Only a proposal of this site and user.
 */
export async function resolveArticlePush(params: {
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  pushId: string;
  action: PushResolution;
  now?: Date;
}): Promise<{ ok: true; push: ArticlePushView } | { ok: false; status: 404 | 409; code: "not_found" | "conflict"; error: string }> {
  const now = params.now ?? new Date();
  const { data: row } = await params.admin
    .from("article_pushes")
    .select("id, status")
    .eq("id", params.pushId)
    .eq("business_id", params.businessId)
    .eq("user_id", params.userId)
    .maybeSingle();
  if (!row) return { ok: false, status: 404, code: "not_found", error: "No such push on this site." };
  if (row.status !== "proposed") return { ok: false, status: 409, code: "conflict", error: `This push is ${row.status}, not waiting for you.` };
  const update =
    params.action === "applied"
      ? { status: "applied", applied_by: "customer", applied_at: now.toISOString(), updated_at: now.toISOString() }
      : { status: "dismissed", updated_at: now.toISOString() };
  const { data, error } = await params.admin
    .from("article_pushes")
    .update(update)
    .eq("id", params.pushId)
    .eq("business_id", params.businessId)
    .eq("status", "proposed")
    .select(PUSH_COLUMNS)
    .single();
  if (error || !data) return { ok: false, status: 409, code: "conflict", error: "The push changed meanwhile; reload." };
  return { ok: true, push: toPushView(data as Row, now) };
}
