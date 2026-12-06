import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseAutomationSettings } from "@/lib/automation/settings";
import { isCronAuthorized } from "@/lib/cron-auth";
import { skipWhileLlmPaused } from "@/lib/llm-billing";
import { logOwnerSkip, skipSummary, spendingOwners, type OwnerSkipReason } from "@/lib/limits/owners";
import { sweepSiteGrowth } from "@/lib/lifecycle/grow-store";

/**
 * Grow what Google already shows, the daily sweep (docs/LIFECYCLE.md). It
 * replaced Push page 3's weekly sweep on 2026-12-06: one system, one sweep,
 * one record.
 *
 * For every site, oldest first, whose owner did not turn it off (Settings →
 * Autopilot, `automation_settings.pushPage3`, on by default: a site with no
 * stored value is on) and pays, under the account's spend ceiling: up to 2
 * published articles with the largest opportunity (impressions × the gap
 * between the click-through rate their position should earn and the one
 * they get) are recorded and a `grow-article` job is queued for each.
 * Choosing is free (stored Search Console rows); each job makes at most two
 * fast-tier model calls. While the model accounts cannot pay, nothing is
 * queued and the sites are counted as deferred.
 *
 * Runs at 07:40 UTC: after the Search Console ingest (07:00) and the
 * overlap fixes (07:20), so it chooses on the newest numbers and never
 * grows a page an overlap fix is changing.
 */

export const maxDuration = 300;

/** Sites read per run. */
const MAX_SITES = 500;

async function run(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const supabase = createAdminClient();
  const pausedUntil = await skipWhileLlmPaused(supabase, "grow-articles");

  const { data: businesses, error } = await supabase
    .from("businesses")
    .select("id, user_id, automation_settings")
    .order("created_at", { ascending: true })
    .limit(MAX_SITES);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const sites = (businesses ?? []).filter((b) => parseAutomationSettings(b.automation_settings).pushPage3);
  if (pausedUntil) {
    return NextResponse.json({ sites: sites.length, deferred: sites.length, llmPausedUntil: pausedUntil.toISOString() });
  }

  const owners = spendingOwners(supabase);
  const unpaid = new Map<string, { reason: OwnerSkipReason; articles: number }>();
  let selected = 0;
  let waiting = 0;
  let withoutSearchConsole = 0;
  const notes: string[] = [];

  for (const site of sites) {
    const userId = site.user_id as string;
    const verdict = await owners.verdict(userId);
    if (verdict !== true) {
      const entry = unpaid.get(userId) ?? { reason: verdict, articles: 0 };
      entry.articles += 1;
      unpaid.set(userId, entry);
      continue;
    }
    try {
      const result = await sweepSiteGrowth({ admin: supabase, businessId: site.id as string, userId });
      if (result.status === "no_search_console") {
        withoutSearchConsole += 1;
        continue;
      }
      selected += result.selected;
      waiting += result.waiting;
    } catch (err) {
      notes.push(`${site.id}: ${err instanceof Error ? err.message : String(err)}`);
      Sentry.captureException(err, { tags: { stage: "grow_sweep" }, extra: { business_id: site.id } });
    }
  }
  for (const [userId, entry] of unpaid) {
    logOwnerSkip("grow-articles", { user_id: userId, reason: entry.reason, articles_seen: entry.articles });
  }

  return NextResponse.json({
    sites: sites.length,
    skippedUnpaid: skipSummary(unpaid, "unpaid"),
    skippedSpendCap: skipSummary(unpaid, "spend"),
    withoutSearchConsole,
    selected,
    waiting,
    notes: notes.slice(0, 10),
  });
}

export async function GET(request: NextRequest) {
  return run(request);
}

export async function POST(request: NextRequest) {
  return run(request);
}
