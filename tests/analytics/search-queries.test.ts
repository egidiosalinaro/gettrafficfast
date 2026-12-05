import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ingestSearchConsoleQueries, type AnalyticsConnection } from "@/lib/analytics/search-console";
import {
  aggregateByPage,
  buildQuerySnapshot,
  replaceQuerySnapshot,
  settledWindow,
  summarizeSearchQueries,
  type SearchQueryView,
} from "@/lib/analytics/search-queries";
import type { AnalyticsQueryRow } from "@/lib/providers/analytics/types";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * The site's searches per page (docs/ANALYTICS.md "Searches per page").
 * Pinned: every page Google returned is kept, with the article it lands on
 * when it is one (URL variants matched as the daily rows are); a new pull
 * replaces the window's snapshot, never piles up, and touches no other
 * window or site; the ingest asks Google twice at most (28 days feeds both
 * tables, 7 days the snapshot) and a failed 7-day report keeps the 28-day
 * one; filters, sorting and the per-page sums.
 */

const ARTICLES = [
  { id: "art-1", publishedUrl: "https://acme.test/blog/garden-sheds" },
  { id: "art-2", publishedUrl: "https://acme.test/blog/shed-roofs/" },
];

const row = (page: string, query: string, impressions: number, clicks: number, position: number): AnalyticsQueryRow => ({
  page,
  query,
  impressions,
  clicks,
  position,
});

describe("buildQuerySnapshot", () => {
  it("keeps every page, matches articles across URL variants, and sums what normalising merges", () => {
    const snapshot = buildQuerySnapshot(
      [
        row("https://www.acme.test/blog/garden-sheds/", "Garden  Sheds", 100, 4, 8),
        row("https://www.acme.test/blog/garden-sheds/", "garden sheds", 50, 1, 14),
        row("https://acme.test/blog/shed-roofs", "felt shed roof", 30, 0, 22),
        row("https://acme.test/pricing", "acme prices", 12, 3, 2),
        row("https://acme.test/pricing", "  ", 5, 0, 1),
        row("https://acme.test/contact", "acme phone", 0, 0, 0),
      ],
      ARTICLES
    );
    expect(snapshot).toEqual([
      { page: "https://www.acme.test/blog/garden-sheds/", query: "garden sheds", articleId: "art-1", impressions: 150, clicks: 5, ctr: 5 / 150, position: (8 * 100 + 14 * 50) / 150 },
      { page: "https://acme.test/blog/shed-roofs", query: "felt shed roof", articleId: "art-2", impressions: 30, clicks: 0, ctr: 0, position: 22 },
      { page: "https://acme.test/pricing", query: "acme prices", articleId: null, impressions: 12, clicks: 3, ctr: 0.25, position: 2 },
      // No impression: no rate and no position, never 0.
      { page: "https://acme.test/contact", query: "acme phone", articleId: null, impressions: 0, clicks: 0, ctr: null, position: null },
    ]);
  });

  it("names the settled window", () => {
    expect(settledWindow("2026-12-02", 7)).toEqual({ startDate: "2026-11-26", endDate: "2026-12-02" });
    expect(settledWindow("2026-12-02", 28)).toEqual({ startDate: "2026-11-05", endDate: "2026-12-02" });
  });
});

describe("replaceQuerySnapshot", () => {
  it("replaces the window's snapshot and leaves the other window and site alone", async () => {
    const old = { user_id: "u", business_id: "biz-1", period_start: "2026-11-01", period_end: "2026-11-28", captured_at: "2026-11-30T07:00:00.000Z" };
    const db = new FakeSupabase({
      search_queries: [
        { ...old, window_days: 28, page: "https://acme.test/a", query: "gone query", impressions: 9 },
        { ...old, window_days: 28, page: "https://acme.test/a", query: "kept query", impressions: 3 },
        { ...old, window_days: 7, page: "https://acme.test/a", query: "week query", impressions: 2 },
        { ...old, business_id: "biz-2", window_days: 28, page: "https://bravo.test/a", query: "other site", impressions: 7 },
      ],
    });
    const stored = await replaceQuerySnapshot({
      supabase: db as unknown as SupabaseClient,
      userId: "u",
      businessId: "biz-1",
      days: 28,
      window: { startDate: "2026-11-05", endDate: "2026-12-02" },
      rows: [{ page: "https://acme.test/a", query: "kept query", articleId: null, impressions: 40, clicks: 2, ctr: 0.05, position: 6.456 }],
      now: new Date("2026-12-05T07:00:00.000Z"),
    });
    expect(stored).toBe(1);
    const rows = db.tables.search_queries;
    expect(rows.map((r) => `${r.business_id}|${r.window_days}|${r.query}`).sort()).toEqual([
      "biz-1|28|kept query",
      "biz-1|7|week query",
      "biz-2|28|other site",
    ]);
    expect(rows.find((r) => r.query === "kept query")).toMatchObject({
      impressions: 40,
      position: 6.46,
      period_start: "2026-11-05",
      period_end: "2026-12-02",
      captured_at: "2026-12-05T07:00:00.000Z",
    });
  });
});

describe("ingestSearchConsoleQueries", () => {
  const connection: AnalyticsConnection = {
    id: "conn-1",
    userId: "u",
    businessId: "biz-1",
    siteUrl: "sc-domain:acme.test",
    refreshToken: "r",
    lastSyncedOn: null,
    pulledAt: null,
  };
  const month = [row("https://acme.test/blog/garden-sheds", "garden sheds", 100, 4, 8), row("https://acme.test/pricing", "acme prices", 12, 3, 2)];
  const week = [row("https://acme.test/blog/garden-sheds", "garden sheds", 20, 1, 9)];

  it("asks Google twice and stores content_queries plus both snapshots", async () => {
    const db = new FakeSupabase({});
    const queries = vi.fn(async (q: { startDate: string }) => (q.startDate === "2026-11-05" ? month : week));
    const result = await ingestSearchConsoleQueries({
      supabase: db as unknown as SupabaseClient,
      connection,
      provider: { queries } as never,
      articles: ARTICLES,
      endDate: "2026-12-02",
    });
    expect(queries).toHaveBeenCalledTimes(2);
    expect(queries.mock.calls.map(([q]) => (q as { startDate: string }).startDate)).toEqual(["2026-11-05", "2026-11-26"]);
    expect(result).toEqual({ status: "ingested", rows: 2, stored: 1, snapshots: { "7": 1, "28": 2 } });
    // Push page 3's table still has the article rows only.
    expect(db.tables.content_queries.map((r) => r.query)).toEqual(["garden sheds"]);
    const snap = db.tables.search_queries;
    expect(snap.filter((r) => r.window_days === 28).map((r) => [r.query, r.article_id])).toEqual([
      ["garden sheds", "art-1"],
      ["acme prices", null],
    ]);
    expect(snap.filter((r) => r.window_days === 7)).toEqual([expect.objectContaining({ query: "garden sheds", impressions: 20, period_start: "2026-11-26" })]);
  });

  it("keeps the 28-day snapshot when the 7-day report fails", async () => {
    const db = new FakeSupabase({});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const queries = vi.fn(async (q: { startDate: string }) => {
      if (q.startDate === "2026-11-26") throw new Error("quota");
      return month;
    });
    const result = await ingestSearchConsoleQueries({
      supabase: db as unknown as SupabaseClient,
      connection,
      provider: { queries } as never,
      articles: ARTICLES,
      endDate: "2026-12-02",
    });
    warn.mockRestore();
    expect(result).toMatchObject({ status: "ingested", snapshots: { "28": 2, "7": { error: "quota" } } });
    expect(db.tables.search_queries.every((r) => r.window_days === 28)).toBe(true);
  });
});

describe("summarizeSearchQueries", () => {
  const view = (query: string, page: string, impressions: number, clicks: number, position: number | null, articleId: string | null = null): SearchQueryView => ({
    query,
    page,
    articleId,
    articleTitle: articleId ? "Garden sheds, plainly" : null,
    impressions,
    clicks,
    ctr: impressions > 0 ? clicks / impressions : null,
    position,
  });
  const ROWS = [
    view("garden sheds", "https://acme.test/blog/garden-sheds", 100, 4, 8, "art-1"),
    view("small garden shed", "https://acme.test/blog/garden-sheds", 60, 6, 12, "art-1"),
    view("acme prices", "https://acme.test/pricing", 12, 3, 2),
    view("acme phone", "https://acme.test/contact", 0, 0, null),
  ];

  it("sorts by impressions, clicks or best position (none last), and limits", () => {
    expect(summarizeSearchQueries(ROWS, {}).rows.map((r) => r.query)).toEqual(["garden sheds", "small garden shed", "acme prices", "acme phone"]);
    expect(summarizeSearchQueries(ROWS, { sort: "clicks" }).rows.map((r) => r.query)).toEqual(["small garden shed", "garden sheds", "acme prices", "acme phone"]);
    expect(summarizeSearchQueries(ROWS, { sort: "position", limit: 3 }).rows.map((r) => r.query)).toEqual(["acme prices", "garden sheds", "small garden shed"]);
  });

  it("filters by article, page and query, and counts before the limit", () => {
    const one = summarizeSearchQueries(ROWS, { articleId: "art-1", limit: 1 });
    expect(one.matching).toBe(2);
    expect(one.rows.map((r) => r.query)).toEqual(["garden sheds"]);
    expect(one.totals).toEqual({ impressions: 160, clicks: 10, ctr: 10 / 160 });
    // One article: no per-page list.
    expect(one.pages).toEqual([]);
    expect(summarizeSearchQueries(ROWS, { page: "PRICING" }).rows.map((r) => r.query)).toEqual(["acme prices"]);
    expect(summarizeSearchQueries(ROWS, { query: "Shed" }).matching).toBe(2);
    expect(summarizeSearchQueries(ROWS, { query: "nothing like it" })).toMatchObject({ matching: 0, rows: [], totals: { impressions: 0, clicks: 0, ctr: null } });
  });

  it("sums per page, the position weighted by impressions", () => {
    const pages = aggregateByPage(ROWS);
    expect(pages[0]).toEqual({
      page: "https://acme.test/blog/garden-sheds",
      articleId: "art-1",
      articleTitle: "Garden sheds, plainly",
      queries: 2,
      impressions: 160,
      clicks: 10,
      ctr: 10 / 160,
      position: 9.5,
      topQueries: ["garden sheds", "small garden shed"],
    });
    expect(pages.at(-1)).toMatchObject({ page: "https://acme.test/contact", ctr: null, position: null });
  });
});
