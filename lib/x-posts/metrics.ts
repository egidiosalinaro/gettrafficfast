import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupWorstCaseUsd, type XApiClient } from "@/lib/providers/x/api";
import { X_METRICS_WINDOW_DAYS, meteredXCall, type MeteredRefusal } from "@/lib/placements/x-budget";
import { utcDay } from "./kinds";
import { X_POST_DRAFTS_TABLE } from "./store";

/**
 * The public numbers of the site's own posts made from GTF's drafts
 * (docs/X_POSTS.md, "Numbers"), read the way the replies' are
 * (lib/placements/x-metrics.ts): once a day, each post for 14 days after it
 * was posted, in one batched lookup of at most
 * X_OWN_POST_METRICS_MAX_IDS_PER_RUN ids, under the platform's monthly X
 * cap. The newest snapshot is kept on the draft's row with its day.
 *
 * Honest numbers: a number X did not return is null; a post X did not hand
 * back at all (deleted) gets nulls with the day, because "asked, nothing
 * came back" is the measurement. A post already read today is not asked
 * again, so a second run the same day costs nothing.
 */

/** Own posts read per daily run: one batched lookup. */
export const X_OWN_POST_METRICS_MAX_IDS_PER_RUN = 100;
/** The worst that lookup costs, only when 100 posts are in the window. */
export const X_OWN_POST_METRICS_RUN_WORST_USD = lookupWorstCaseUsd(X_OWN_POST_METRICS_MAX_IDS_PER_RUN);

export interface OwnPostMetricsOutcome {
  considered: number;
  asked: number;
  returned: number;
  missing: number;
  stored: number;
  costUsd: number;
  stopped: MeteredRefusal | null;
  note: string | null;
}

type Row = Record<string, unknown>;

export async function refreshXOwnPostMetrics(params: {
  admin: SupabaseClient;
  client: XApiClient | null;
  businessIds: string[];
  now?: Date;
  signal?: AbortSignal;
}): Promise<OwnPostMetricsOutcome> {
  const now = params.now ?? new Date();
  const day = utcDay(now);
  const outcome: OwnPostMetricsOutcome = { considered: 0, asked: 0, returned: 0, missing: 0, stored: 0, costUsd: 0, stopped: null, note: null };
  if (params.businessIds.length === 0) return outcome;
  const since = new Date(now.getTime() - X_METRICS_WINDOW_DAYS * 86_400_000).toISOString();
  const { data, error } = await params.admin
    .from(X_POST_DRAFTS_TABLE)
    .select("id, x_post_id, metrics_day")
    .in("business_id", params.businessIds)
    .eq("status", "posted")
    .not("x_post_id", "is", null)
    .gte("posted_at", since)
    .order("posted_at", { ascending: false })
    .limit(X_OWN_POST_METRICS_MAX_IDS_PER_RUN * 2);
  // The table not there yet (the migration not applied): nothing to read.
  if (error) return { ...outcome, note: `x_post_drafts: ${error.message}` };
  const rows = ((data ?? []) as Row[]).filter((r) => typeof r.x_post_id === "string");
  outcome.considered = rows.length;
  const due = rows.filter((r) => String(r.metrics_day ?? "").slice(0, 10) !== day).slice(0, X_OWN_POST_METRICS_MAX_IDS_PER_RUN);
  if (due.length === 0) return outcome;

  const ids = [...new Set(due.map((r) => String(r.x_post_id)))];
  const called = await meteredXCall({
    supabase: params.admin,
    client: params.client,
    worstCaseUsd: lookupWorstCaseUsd(ids.length),
    now,
    run: (client) => client.lookup(ids, params.signal),
  });
  if (!called.ok) {
    outcome.stopped = called.reason;
    outcome.note = called.message;
    return outcome;
  }
  outcome.asked = ids.length;
  outcome.returned = called.result.billedPosts;
  outcome.costUsd = called.result.costUsd;
  const byId = new Map(called.result.posts.map((post) => [post.id, post]));
  const fetchedAt = now.toISOString();
  for (const row of due) {
    const post = byId.get(String(row.x_post_id));
    if (!post) outcome.missing += 1;
    const m = post?.metrics;
    const { error: updateError } = await params.admin
      .from(X_POST_DRAFTS_TABLE)
      .update({
        impressions: m?.impressions ?? null,
        likes: m?.likes ?? null,
        replies: m?.replies ?? null,
        reposts: m?.reposts ?? null,
        quotes: m?.quotes ?? null,
        bookmarks: m?.bookmarks ?? null,
        metrics_day: day,
        metrics_fetched_at: fetchedAt,
      })
      .eq("id", String(row.id));
    if (!updateError) outcome.stored += 1;
  }
  return outcome;
}
