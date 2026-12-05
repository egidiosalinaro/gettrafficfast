import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { isCronAuthorized } from "@/lib/cron-auth";
import { checkSiteArticleUrls } from "@/lib/lifecycle/url-check";

/**
 * Daily redirect follower: is every published article still at its address?
 * (docs/ANALYTICS.md "Moved pages: URL aliases and redirects",
 * lib/lifecycle/url-check.ts).
 *
 * Every site with a published article, Search Console or not: a 404 is worth
 * knowing either way. Free (requests to the customer's own site), bounded
 * all the same: at most URL_CHECK_DAILY_CAP addresses per site per UTC day,
 * each at most every 7 days, one request at a time. At 06:50 UTC, before the
 * 07:00 Search Console pull, so a page that moved overnight is matched under
 * its new address the same morning.
 *
 * One site's failure never stops the others; the sites start in a different
 * order each day, inside a 270-second budget.
 */

export const maxDuration = 300;

const TIME_BUDGET_MS = 270_000;

async function run(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const started = Date.now();
  const deadline = started + TIME_BUDGET_MS;
  const supabase = createAdminClient();

  // Every site; one without a published article is skipped by its first read.
  const businessIds: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("businesses").select("id").order("id").range(from, from + 999);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    businessIds.push(...(data ?? []).map((row) => row.id as string));
    if ((data ?? []).length < 1000) break;
  }
  const day = Math.floor(started / 86_400_000);
  const offset = businessIds.length ? day % businessIds.length : 0;
  const ordered = [...businessIds.slice(offset), ...businessIds.slice(0, offset)];

  const totals = { checked: 0, moved: 0, notFound: 0, redirecting: 0, errors: 0 };
  const notes: string[] = [];
  for (const businessId of ordered) {
    if (Date.now() >= deadline) {
      notes.push("time budget reached; the rest go first tomorrow");
      break;
    }
    try {
      const result = await checkSiteArticleUrls({ admin: supabase, businessId, deadline });
      totals.checked += result.checked;
      totals.moved += result.moved;
      totals.notFound += result.notFound;
      totals.redirecting += result.redirecting;
      totals.errors += result.errors;
      if (result.reason === "alias_table_unreadable") notes.push(`${businessId}: article_urls unreadable`);
      if (result.stopped === "write_failed") notes.push(`${businessId}: a write failed`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      notes.push(`${businessId}: ${message}`);
      Sentry.captureException(err, { tags: { stage: "article_url_check" }, extra: { business_id: businessId } });
    }
  }

  return NextResponse.json({ sites: ordered.length, ...totals, notes: notes.slice(0, 10) });
}

export async function GET(request: NextRequest) {
  return run(request);
}

export async function POST(request: NextRequest) {
  return run(request);
}
