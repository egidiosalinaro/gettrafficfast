import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { isCronAuthorized } from "@/lib/cron-auth";
import { skipWhileLlmPaused } from "@/lib/llm-billing";
import { logOwnerSkip, skipSummary, spendingOwners, type OwnerSkipReason } from "@/lib/limits/owners";
import { sweepSiteOverlaps } from "@/lib/keywords/overlap-fix-store";

/**
 * Overlapping articles, the daily sweep (docs/LIFECYCLE.md, "Overlapping
 * articles"). For every site, oldest first, on by default with no switch
 * (the owner, 2026-12-05: overlap must not happen at all):
 *
 *  - free, for every site: pool topics merged and duplicates scheduled after
 *    today taken off the calendar (lib/keywords/resolve-overlaps.ts), written
 *    drafts that overlap held, failed ones removed;
 *  - for an owner who pays, under the account's spend ceiling, and while the
 *    model accounts can pay: up to 2 live pages a site a day queued as
 *    `fix-overlap` jobs (a retarget is one fast-tier call, a consolidation
 *    none).
 *
 * Runs after the Search Console ingest (07:00), so the strongest article of
 * a group is chosen on the newest numbers, and before the generation run
 * (08:00), so a held draft is not published that morning.
 */

export const maxDuration = 300;

/** Sites read per run. */
const MAX_SITES = 500;

async function run(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const supabase = createAdminClient();
  const pausedUntil = await skipWhileLlmPaused(supabase, "fix-overlaps");

  const { data: businesses, error } = await supabase
    .from("businesses")
    .select("id, user_id")
    .order("created_at", { ascending: true })
    .limit(MAX_SITES);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const owners = spendingOwners(supabase);
  const unpaid = new Map<string, { reason: OwnerSkipReason; articles: number }>();
  const totals = { sites: 0, resolved: 0, queued: 0, held: 0, removed: 0, deferred: 0 };
  const notes: string[] = [];

  for (const site of businesses ?? []) {
    const userId = site.user_id as string;
    const verdict = pausedUntil ? null : await owners.verdict(userId);
    if (verdict !== null && verdict !== true) {
      const entry = unpaid.get(userId) ?? { reason: verdict, articles: 0 };
      entry.articles += 1;
      unpaid.set(userId, entry);
    }
    try {
      const result = await sweepSiteOverlaps({ admin: supabase, businessId: site.id as string, userId, liveFixes: verdict === true });
      totals.sites += 1;
      totals.resolved += result.resolved;
      totals.queued += result.queued;
      totals.held += result.held;
      totals.removed += result.removed;
      totals.deferred += result.deferred;
      for (const message of result.errors) notes.push(`${site.id}: ${message}`);
    } catch (err) {
      notes.push(`${site.id}: ${err instanceof Error ? err.message : String(err)}`);
      Sentry.captureException(err, { tags: { stage: "overlap_sweep" }, extra: { business_id: site.id } });
    }
  }
  for (const [userId, entry] of unpaid) {
    logOwnerSkip("fix-overlaps", { user_id: userId, reason: entry.reason, articles_seen: entry.articles });
  }

  return NextResponse.json({
    ...totals,
    ...(pausedUntil ? { liveFixesDeferredUntil: pausedUntil.toISOString() } : {}),
    skippedUnpaid: skipSummary(unpaid, "unpaid"),
    skippedSpendCap: skipSummary(unpaid, "spend"),
    notes: notes.slice(0, 20),
  });
}

export async function GET(request: NextRequest) {
  return run(request);
}

export async function POST(request: NextRequest) {
  return run(request);
}
