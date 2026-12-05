import type { SupabaseClient } from "@supabase/supabase-js";
import { xPostingAvailable } from "@/lib/integrations/x-posting";
import { enqueueJob } from "@/lib/jobs/queue";
import { X_OWN_POST } from "@/lib/jobs/workflows/x-own-post";
import { llmPausedUntil } from "@/lib/llm-billing";
import { isSpendSkip, logOwnerSkip, spendingOwners } from "@/lib/limits/owners";
import { rotateSites } from "@/lib/placements/x-daily";
import { parseVoiceSettings } from "@/lib/voice/settings";
import { utcDay } from "./kinds";
import { X_POST_DRAFTS_TABLE, expireXPostDrafts } from "./store";

/**
 * The run that drafts the day's posts of the site's own on X
 * (`/api/cron/x-own-posts`, docs/X_POSTS.md): which sites, in which order,
 * how many. It enqueues one `x-own-post` job per site; the job writes.
 *
 * - Every site with a connected X account (x_posting_connections, status
 *   connected), on by default (`xPostsPerDay` 1; 0 is the person's
 *   opt-out). No connected account, no draft.
 * - Only where the deployment offers posting on X (X_OAUTH_CLIENT_ID and
 *   X_OAUTH_CLIENT_SECRET): a draft nobody can post is not written.
 * - The owner pays and is under the daily AI spend limit (`spendingOwners`);
 *   nothing while the LLM layer is paused for billing.
 * - A site gets one job per UTC day: a site with a row for today, or a job
 *   queued or running, is skipped.
 * - At most X_OWN_POST_MAX_SITES_PER_RUN sites a run, the ones drafted
 *   longest ago first (`rotateSites`, the X search's rotation). The cron
 *   runs four times a day, so up to 4 × 20 sites get their post each day.
 *
 * It also marks the drafts past their 48 hours as expired (they already
 * read as expired; this keeps the table honest for the counts).
 */

export const X_OWN_POST_MAX_SITES_PER_RUN = 20;

const CANDIDATES = 500;

export interface XOwnPostsOutcome {
  skipped?: string;
  expired: number;
  connected: number;
  enqueued: number;
  off: number;
  alreadyToday: number;
  skippedUnpaid: number;
  skippedSpendCap: number;
}

type Row = Record<string, unknown>;

export async function runXOwnPosts(params: { admin: SupabaseClient; now?: Date }): Promise<XOwnPostsOutcome> {
  const now = params.now ?? new Date();
  const { admin } = params;
  const outcome: XOwnPostsOutcome = { expired: 0, connected: 0, enqueued: 0, off: 0, alreadyToday: 0, skippedUnpaid: 0, skippedSpendCap: 0 };
  outcome.expired = await expireXPostDrafts(admin, now);
  if (!xPostingAvailable()) return { ...outcome, skipped: "x_posting_unavailable" };
  const paused = await llmPausedUntil(admin, now);
  if (paused) return { ...outcome, skipped: `llm_billing_paused_until ${paused.toISOString()}` };

  const { data: connections, error } = await admin
    .from("x_posting_connections")
    .select("business_id, user_id")
    .eq("status", "connected")
    .order("created_at", { ascending: true })
    .limit(CANDIDATES);
  if (error) throw new Error(`x_posting_connections: ${error.message}`);
  const sites = ((connections ?? []) as Row[]).map((r) => ({ id: String(r.business_id), user_id: String(r.user_id) }));
  outcome.connected = sites.length;
  if (sites.length === 0) return outcome;
  const ids = sites.map((s) => s.id);

  const day = utcDay(now);
  const [{ data: businesses }, { data: recent }, { data: jobs }] = await Promise.all([
    admin.from("businesses").select("id, user_id, voice_settings").in("id", ids),
    admin
      .from(X_POST_DRAFTS_TABLE)
      .select("business_id, for_day, created_at")
      .in("business_id", ids)
      .gte("created_at", new Date(now.getTime() - 14 * 86_400_000).toISOString())
      .order("created_at", { ascending: false })
      .limit(CANDIDATES * 14),
    admin.from("jobs").select("business_id").eq("type", X_OWN_POST).in("status", ["pending", "running"]).in("business_id", ids),
  ]);
  const perDay = new Map<string, number>();
  const owners = new Map<string, string>();
  for (const b of (businesses ?? []) as Row[]) {
    perDay.set(String(b.id), parseVoiceSettings(b.voice_settings).xPostsPerDay);
    owners.set(String(b.id), String(b.user_id));
  }
  const lastDrafted = new Map<string, string>();
  const today = new Set<string>();
  for (const r of (recent ?? []) as Row[]) {
    const id = String(r.business_id);
    if (!lastDrafted.has(id)) lastDrafted.set(id, String(r.created_at));
    if (String(r.for_day).slice(0, 10) === day) today.add(id);
  }
  const active = new Set(((jobs ?? []) as Row[]).map((r) => String(r.business_id)));

  const spend = spendingOwners(admin, now);
  for (const site of rotateSites(sites, lastDrafted)) {
    if (outcome.enqueued >= X_OWN_POST_MAX_SITES_PER_RUN) break;
    // The connection's owner must be the site's owner.
    if (owners.get(site.id) !== site.user_id) continue;
    const slots = perDay.get(site.id) ?? 0;
    if (slots === 0) {
      outcome.off += 1;
      continue;
    }
    if (today.has(site.id) || active.has(site.id)) {
      outcome.alreadyToday += 1;
      continue;
    }
    const verdict = await spend.verdict(site.user_id);
    if (verdict !== true) {
      if (isSpendSkip(verdict)) outcome.skippedSpendCap += 1;
      else outcome.skippedUnpaid += 1;
      logOwnerSkip("x-own-posts", { user_id: site.user_id, business_id: site.id, reason: verdict });
      continue;
    }
    await enqueueJob({
      supabase: admin,
      userId: site.user_id,
      businessId: site.id,
      type: X_OWN_POST,
      input: { businessId: site.id, forDay: day, slots },
      maxAttempts: 2,
    });
    outcome.enqueued += 1;
  }
  return outcome;
}
