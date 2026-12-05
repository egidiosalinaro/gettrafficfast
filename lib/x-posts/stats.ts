import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { X_POST_DRAFTS_TABLE } from "./kinds";

/**
 * The site's own posts on X made from GTF's drafts, over Growth's period
 * (docs/X_POSTS.md, "Numbers"), apart from the replies: how many were
 * posted, this period and the one before, and the sum of their newest public
 * numbers over the posts that have them. `summarizeOwnPosts` is pure.
 *
 * Honest numbers: a sum over no measured post is null ("not measured"),
 * never 0; `measured` says how many posts the sums cover. They are X's
 * counters as last read (each post is read daily for 14 days), not a total
 * of anything else.
 */

export const OwnPostStats = z.object({
  posted: z.number().describe("Posts of the site's own made from GTF's drafts, posted in the period."),
  previousPosted: z.number().describe("The same, in the period before."),
  measured: z.number().describe("Of the period's posts, how many have numbers read from X."),
  views: z.number().nullable().describe("Sum over the measured posts; null when none is measured."),
  likes: z.number().nullable(),
  replies: z.number().nullable(),
  reposts: z.number().nullable(),
  best: z
    .object({ url: z.string(), text: z.string(), views: z.number().nullable(), likes: z.number().nullable() })
    .nullable()
    .describe("The measured post with the most likes, then views; null when none is measured."),
});
export type OwnPostStats = z.infer<typeof OwnPostStats>;

export interface PostedOwnPost {
  postedAt: string;
  url: string | null;
  text: string;
  /** Null when never read; each number null when X did not return it. */
  metrics: { views: number | null; likes: number | null; replies: number | null; reposts: number | null } | null;
}

function sum(values: Array<number | null>): number | null {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
}

export function summarizeOwnPosts(posts: readonly PostedOwnPost[], days: number, now: Date): OwnPostStats {
  const start = now.getTime() - days * 86_400_000;
  const before = start - days * 86_400_000;
  const current = posts.filter((p) => Date.parse(p.postedAt) >= start);
  const previous = posts.filter((p) => Date.parse(p.postedAt) >= before && Date.parse(p.postedAt) < start);
  const measured = current.filter((p) => p.metrics !== null);
  const best = [...measured]
    .filter((p) => p.url)
    .sort((a, b) => (b.metrics!.likes ?? -1) - (a.metrics!.likes ?? -1) || (b.metrics!.views ?? -1) - (a.metrics!.views ?? -1))[0];
  return {
    posted: current.length,
    previousPosted: previous.length,
    measured: measured.length,
    views: sum(measured.map((p) => p.metrics!.views)),
    likes: sum(measured.map((p) => p.metrics!.likes)),
    replies: sum(measured.map((p) => p.metrics!.replies)),
    reposts: sum(measured.map((p) => p.metrics!.reposts)),
    best: best ? { url: best.url!, text: best.text, views: best.metrics!.views, likes: best.metrics!.likes } : null,
  };
}

type Row = Record<string, unknown>;

function count(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The period's own posts, summed; null when the table cannot be read (unknown, not zero). */
export async function loadOwnPostStats(client: SupabaseClient, businessId: string, options: { days: number; now?: Date }): Promise<OwnPostStats | null> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - 2 * options.days * 86_400_000).toISOString();
  try {
    const { data, error } = await client
      .from(X_POST_DRAFTS_TABLE)
      .select("body, posted_url, posted_at, impressions, likes, replies, reposts, metrics_day")
      .eq("business_id", businessId)
      .eq("status", "posted")
      .gte("posted_at", since)
      .order("posted_at", { ascending: false })
      .limit(500);
    if (error) return null;
    const posts = ((data ?? []) as Row[]).map((r) => ({
      postedAt: String(r.posted_at ?? ""),
      url: typeof r.posted_url === "string" ? r.posted_url : null,
      text: typeof r.body === "string" ? r.body : "",
      metrics: r.metrics_day ? { views: count(r.impressions), likes: count(r.likes), replies: count(r.replies), reposts: count(r.reposts) } : null,
    }));
    return summarizeOwnPosts(posts, options.days, now);
  } catch {
    return null;
  }
}
