import type { SupabaseClient } from "@supabase/supabase-js";
import { dayIn, todayWindowStart } from "@/lib/placements/today";
import { X_SEARCH_SCHEDULE, WEB_DISCOVERY_SCHEDULE, nextScheduledRun } from "@/lib/placements/schedule";
import { X_POST_DRAFTS_TABLE } from "@/lib/x-posts/kinds";

/**
 * What GTF did today, and what it does next (2026-12-06): the line Today
 * and `get_today` give when To do holds nothing to answer, so an empty To
 * do reads as a day of work done rather than an empty product.
 *
 * The case: Run my day on a site whose To do was empty said "nothing
 * urgent today" and stopped, on a day GTF had published an article,
 * fixed overlapping pages, drafted a post for the site's X account and
 * run its searches. None of it was said.
 *
 * Every number is a count of rows, read in the person's zone; a count that
 * could not be read is null and is left out of the line, never written as
 * zero. Nothing is invented: with nothing done the line says so.
 */

export interface GtfDay {
  /** Articles of today's calendar day that are published. */
  published: number | null;
  /** Overlapping pages fixed today (applied on the site, or stored for a draft). */
  overlapsFixed: number | null;
  /** Post drafts GTF made today for the site's own X account. */
  postDrafts: number | null;
  /** Conversations found today that passed the rules and the qualifier. */
  found: number | null;
  /** The next search on X, when it runs for this site; null when it does not. */
  nextXSearchAt: string | null;
  /** The next search of the web (Reddit, GitHub, the communities). */
  nextWebSearchAt: string | null;
  /** The next article's day on the calendar (YYYY-MM-DD); null with none queued. */
  nextArticleOn: string | null;
  /** "Today GTF published 1 article and found 6 conversations worth answering." */
  line: string;
  /** "Next: a search on X at 14:20, the next article on Dec 8."; null with nothing scheduled. */
  next: string | null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function joinParts(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** "14:20" in the zone, "Dec 8" for a calendar day. */
function timeIn(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

function dayLabel(day: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${day}T12:00:00Z`));
}

/** The two lines from the counts. Pure, for the screen, the tool and the tests. */
export function gtfDayLines(
  counts: Pick<GtfDay, "published" | "overlapsFixed" | "postDrafts" | "found">,
  next: Pick<GtfDay, "nextXSearchAt" | "nextWebSearchAt" | "nextArticleOn">,
  ctx: { timeZone: string; now: Date }
): { line: string; next: string | null } {
  const parts: string[] = [];
  if (counts.published) parts.push(`published ${plural(counts.published, "article", "articles")}`);
  if (counts.overlapsFixed) parts.push(`fixed ${plural(counts.overlapsFixed, "overlapping page", "overlapping pages")}`);
  if (counts.postDrafts) parts.push(`drafted ${plural(counts.postDrafts, "post", "posts")} for your X account`);
  if (counts.found) parts.push(`found ${plural(counts.found, "conversation", "conversations")} worth answering`);

  const read = [counts.published, counts.overlapsFixed, counts.postDrafts, counts.found].filter((n) => n !== null).length;
  const line =
    parts.length > 0
      ? `Today GTF ${joinParts(parts)}.`
      : read === 0
        ? "What GTF did today could not be read."
        : "GTF has not published or found anything new yet today.";

  const today = dayIn(ctx.now.toISOString(), ctx.timeZone) ?? "";
  const upcoming: string[] = [];
  if (next.nextXSearchAt) {
    const on = dayIn(next.nextXSearchAt, ctx.timeZone);
    upcoming.push(`a search on X ${on === today ? "at" : "tomorrow at"} ${timeIn(next.nextXSearchAt, ctx.timeZone)}`);
  } else if (next.nextWebSearchAt) {
    const on = dayIn(next.nextWebSearchAt, ctx.timeZone) ?? "";
    upcoming.push(`a search of the web ${on === today ? "today" : `on ${dayLabel(on)}`}`);
  }
  if (next.nextArticleOn) {
    upcoming.push(next.nextArticleOn === today ? "an article today" : `the next article on ${dayLabel(next.nextArticleOn)}`);
  }
  return { line, next: upcoming.length > 0 ? `Next: ${upcoming.join(", ")}.` : null };
}

/**
 * The empty To do with the day in it: "Nothing left to reply to." followed
 * by what GTF did and does next. Without the day (unread, or an older
 * payload), the sentence alone.
 */
export function emptyTodoText(empty: string, day: Pick<GtfDay, "line" | "next"> | null | undefined): string {
  if (!day) return empty;
  return [empty, day.line, day.next].filter(Boolean).join(" ");
}

type Row = Record<string, unknown>;

/** How many of the rows fall on today in the zone; null when the read failed. */
function todays(result: { data: unknown; error: unknown }, column: string, now: Date, timeZone: string): number | null {
  if (result.error) return null;
  const today = dayIn(now.toISOString(), timeZone);
  return ((result.data ?? []) as Row[]).filter((row) => dayIn(row[column] as string | null, timeZone) === today).length;
}

/**
 * The day as read for one site. `xSearch` says whether the daily X search
 * runs for it (the platform's X API on and X not off for the site); the
 * caller knows both.
 */
export async function loadGtfDay(
  supabase: SupabaseClient,
  businessId: string,
  options: { now: Date; timeZone: string; xSearch: boolean; webSearch: boolean; silenced?: ReadonlySet<string> }
): Promise<GtfDay> {
  const { now, timeZone } = options;
  const since = todayWindowStart(now);
  const today = dayIn(now.toISOString(), timeZone) ?? now.toISOString().slice(0, 10);
  const [articles, upcoming, fixes, drafts, found] = await Promise.all([
    supabase
      .from("articles")
      .select("id, scheduled_date")
      .eq("business_id", businessId)
      .eq("status", "published")
      .eq("scheduled_date", today),
    supabase
      .from("articles")
      .select("scheduled_date")
      .eq("business_id", businessId)
      .eq("status", "queued")
      .gte("scheduled_date", today)
      .order("scheduled_date", { ascending: true })
      .limit(1),
    supabase
      .from("overlap_fixes")
      .select("id, status, created_at")
      .eq("business_id", businessId)
      .in("status", ["applied", "stored"])
      .gte("created_at", since),
    supabase.from(X_POST_DRAFTS_TABLE).select("id, created_at").eq("business_id", businessId).gte("created_at", since),
    supabase
      .from("placement_targets")
      .select("id, surface, status, created_at")
      .eq("business_id", businessId)
      .in("status", ["qualified", "drafted", "needs_review", "approved", "published_manually", "dismissed"])
      .gte("created_at", since),
  ]);

  const published = articles.error ? null : ((articles.data ?? []) as Row[]).length;
  const silenced = options.silenced ?? new Set<string>();
  const foundToday = found.error
    ? null
    : todays(
        { data: ((found.data ?? []) as Row[]).filter((row) => !silenced.has(String(row.surface ?? ""))), error: null },
        "created_at",
        now,
        timeZone
      );
  const counts = {
    published,
    overlapsFixed: todays(fixes, "created_at", now, timeZone),
    postDrafts: todays(drafts, "created_at", now, timeZone),
    found: foundToday,
  };
  const nextArticleOn = upcoming.error ? null : ((((upcoming.data ?? []) as Row[])[0]?.scheduled_date as string | undefined) ?? null);
  const next = {
    nextXSearchAt: options.xSearch ? nextScheduledRun(X_SEARCH_SCHEDULE, now).toISOString() : null,
    nextWebSearchAt: options.webSearch ? nextScheduledRun(WEB_DISCOVERY_SCHEDULE, now).toISOString() : null,
    nextArticleOn,
  };
  return { ...counts, ...next, ...gtfDayLines(counts, next, { timeZone, now }) };
}
