import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";
import { holdText, loadOverlapStatus, overlapSummary, sweepSiteOverlaps } from "@/lib/keywords/overlap-fix-store";
import { FIX_OVERLAP, MAX_LIVE_FIXES_PER_DAY } from "@/lib/keywords/overlap-fixes";

/**
 * The daily overlap sweep for one site, on a fictional garden-tools site:
 * free work first (a written draft held, a failed article taken off the
 * calendar, a pool duplicate merged), then the weaker live pages queued as
 * `fix-overlap` jobs, at most two a site a day, counting the day's earlier
 * fixes, and none for an owner who does not pay. The status every surface
 * says never asks the person to act.
 */

const USER = "user-1";
const SITE = "site-1";
const NOW = new Date("2026-12-05T07:20:00Z");

const keyword = (id: string, text: string, status: string, articleId: string | null) => ({ id, user_id: USER, business_id: SITE, keyword: text, status, article_id: articleId });
const article = (id: string, keywordId: string, status: string, title: string | null, over: Record<string, unknown> = {}) => ({
  id,
  user_id: USER,
  business_id: SITE,
  keyword_id: keywordId,
  status,
  title,
  published_url: status === "published" ? `https://garden.test/${id}` : null,
  scheduled_date: "2026-10-01",
  created_at: "2026-10-01T08:00:00Z",
  ...over,
});
const clicks = (articleId: string, n: number) => ({ article_id: articleId, source: "search_console", captured_on: "2026-12-01", clicks: n, impressions: n * 20, position: 6 });

function seed() {
  return new FakeSupabase({
    keywords: [
      keyword("k-live", "watering can", "published", "live"),
      keyword("k-w1", "watering cans", "published", "w1"),
      keyword("k-w2", "best watering can", "published", "w2"),
      keyword("k-w3", "top watering cans", "published", "w3"),
      keyword("k-draft", "watering can guide", "queued", "draft"),
      keyword("k-failed", "the watering can", "queued", "failed"),
      keyword("k-pool", "watering cans 2026", "available", null),
      keyword("k-other", "seed trays", "published", "other"),
    ],
    articles: [
      article("live", "k-live", "published", "Watering Cans That Last"),
      article("w1", "k-w1", "published", "Watering Cans"),
      article("w2", "k-w2", "published", "Best Watering Can"),
      article("w3", "k-w3", "published", "Top Watering Cans"),
      article("draft", "k-draft", "generated", "A Watering Can Guide"),
      article("failed", "k-failed", "failed", null),
      article("other", "k-other", "published", "Seed Trays"),
    ],
    content_metrics: [clicks("live", 40), clicks("w1", 3), clicks("w2", 2), clicks("w3", 1)],
    search_queries: [],
    serp_snapshots: [],
    overlap_fixes: [],
    article_events: [],
    jobs: [],
  });
}

const sweep = (db: FakeSupabase, liveFixes = true) =>
  sweepSiteOverlaps({ admin: db as unknown as SupabaseClient, businessId: SITE, userId: USER, liveFixes, now: NOW });

describe("sweepSiteOverlaps", () => {
  it("holds the draft, removes the failed article, merges the pool duplicate, and queues two live fixes a day", async () => {
    const db = seed();
    const result = await sweep(db);
    expect(result).toMatchObject({ held: 1, removed: 1, queued: MAX_LIVE_FIXES_PER_DAY, deferred: 1, errors: [] });
    expect(result.resolved).toBeGreaterThanOrEqual(1);

    const draft = db.tables.articles.find((a) => a.id === "draft")!;
    expect(draft).toMatchObject({ status: "needs_review", last_error: holdText("watering can") });
    expect(db.tables.articles.find((a) => a.id === "failed")).toBeUndefined();
    expect(db.tables.keywords.find((k) => k.id === "k-failed")).toMatchObject({ status: "merged", article_id: null });
    expect(db.tables.keywords.find((k) => k.id === "k-pool")).toMatchObject({ status: "merged" });

    // The strongest (most clicks) is kept; the two next weaker are queued; the live pages are untouched until the job runs.
    const queued = db.tables.overlap_fixes.filter((f) => f.status === "queued");
    expect(queued.map((f) => f.article_id)).toEqual(["w1", "w2"]);
    expect(queued.every((f) => f.keeper_article_id === "live")).toBe(true);
    expect(db.tables.jobs.filter((j) => j.type === FIX_OVERLAP).map((j) => (j.input as { fixId: string }).fixId)).toEqual(queued.map((f) => f.id));
    expect(db.tables.articles.filter((a) => a.status === "published")).toHaveLength(5);
  });

  it("counts the day's earlier fixes against the cap, and leaves running fixes alone", async () => {
    const db = seed();
    await sweep(db);
    const again = await sweep(db);
    expect(again).toMatchObject({ queued: 0, held: 0, removed: 0 });
  });

  it("changes no live page for an owner who does not pay, and still does the free work", async () => {
    const db = seed();
    const result = await sweep(db, false);
    expect(result).toMatchObject({ queued: 0, held: 1, removed: 1, deferred: 3 });
    expect(db.tables.jobs).toHaveLength(0);
  });
});

describe("the overlap status", () => {
  it("says what is being fixed, in words that never ask the person to act", async () => {
    const db = seed();
    await sweep(db);
    const status = await loadOverlapStatus(db as unknown as SupabaseClient, SITE, { now: NOW });
    expect(status.fixesReadable).toBe(true);
    expect(status.pending).toBe(2);
    expect(status.summary).toMatch(/^Fixing \d+ groups? of overlapping topics/);
    expect(status.summary).toContain("Nothing needs doing on the site");
    expect(status.recent.map((f) => f.action).sort()).toEqual(["consolidate", "consolidate", "hold", "remove"]);
    for (const text of [status.summary, ...status.recent.map((f) => f.sentence)]) {
      expect(text).not.toMatch(/redirect|hosting|vercel|you should|by hand/i);
    }
  });

  it("is honest when nothing is left, and when fixes could not be read", () => {
    expect(overlapSummary(0, 0, 0)).toBe("No overlapping topics.");
    expect(overlapSummary(0, 0, 3)).toMatch(/fixed 3 overlaps/);
  });
});
