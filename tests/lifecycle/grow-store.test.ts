import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { countGrowthOpportunities, growthToday, listGrowthOpportunities, requestArticleGrowth, sweepSiteGrowth } from "@/lib/lifecycle/grow-store";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * Grow what Google already shows, the stored half (docs/LIFECYCLE.md): the
 * daily sweep's records and jobs (2 a site a day, a second run adds
 * nothing), the on-demand request and its refusals, the listing Growth and
 * `list_growth_opportunities` read (honest: unmeasured is null), today's
 * count, and the number the Autopilot cadence reads. Fictional site.
 */

const USER = "user-1";
const SITE = "biz-1";
const NOW = new Date("2026-12-06T07:40:00Z");
const db = () => fake as unknown as SupabaseClient;
let fake: FakeSupabase;

const article = (id: string) => ({
  id,
  user_id: USER,
  business_id: SITE,
  status: "published",
  published_url: `https://petspa.test/blog/${id}`,
  last_refreshed_at: null,
  canonical: { title: `Title ${id}`, keyword: `keyword ${id}` },
});
const sq = (articleId: string, query: string, impressions: number, clicks: number, position: number) => ({
  business_id: SITE,
  user_id: USER,
  window_days: 28,
  page: `https://petspa.test/blog/${articleId}`,
  query,
  article_id: articleId,
  impressions,
  clicks,
  position,
});

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  fake = new FakeSupabase({
    analytics_connections: [{ business_id: SITE, provider: "search_console", last_synced_on: "2026-12-03", site_url: "sc-domain:petspa.test", status: "connected" }],
    articles: ["big", "mid", "small", "top", "quiet"].map(article),
    content_metrics: [],
    search_queries: [
      sq("big", "dog grooming prices", 400, 0, 5),
      sq("big", "how often should a dog be groomed", 30, 0, 9),
      sq("mid", "cat grooming", 300, 0, 7),
      sq("small", "nail trimming", 100, 0, 6),
      sq("top", "pet spa", 300, 40, 2),
    ],
    keywords: [],
    article_pushes: [],
    article_versions: [],
    article_events: [],
    jobs: [],
  });
});

describe("the daily sweep for a site", () => {
  it("records the 2 largest opportunities with their numbers and queues a grow-article job each; a second run adds nothing", async () => {
    const result = await sweepSiteGrowth({ admin: db(), businessId: SITE, userId: USER, now: NOW });
    expect(result).toEqual({ status: "swept", selected: 2, waiting: 1, excluded: 3 });
    const rows = fake.tables.article_pushes as Array<Record<string, unknown>>;
    expect(rows.map((r) => [r.article_id, r.program, r.origin, r.status, r.main_query])).toEqual([
      ["big", "grow", "sweep", "selected", "dog grooming prices"],
      ["mid", "grow", "sweep", "selected", "cat grooming"],
    ]);
    expect(rows[0].opportunity).toMatchObject({ impressions: 400, clicks: 0, ctr: 0, position: 5, expectedCtr: 0.05, missedClicks: 20, score: 20 });
    expect((rows[0].opportunity as { otherQueries: unknown[] }).otherQueries).toHaveLength(1);
    expect(fake.tables.jobs.map((j) => [j.type, j.article_id])).toEqual([
      ["grow-article", "big"],
      ["grow-article", "mid"],
    ]);
    expect(await sweepSiteGrowth({ admin: db(), businessId: SITE, userId: USER, now: new Date("2026-12-06T12:00:00Z") })).toMatchObject({ selected: 0 });
    expect(fake.tables.article_pushes).toHaveLength(2);
  });

  it("does nothing without Search Console", async () => {
    fake.tables.analytics_connections = [];
    expect(await sweepSiteGrowth({ admin: db(), businessId: SITE, userId: USER, now: NOW })).toEqual({ status: "no_search_console" });
    expect(await countGrowthOpportunities(db(), SITE, NOW)).toBeNull();
  });

  it("counts the opportunities waiting, for the Autopilot cadence", async () => {
    expect(await countGrowthOpportunities(db(), SITE, NOW)).toBe(3);
  });
});

describe("one article on demand", () => {
  it("grows an article outside the band, and refuses it again within 21 days", async () => {
    const first = await requestArticleGrowth({ admin: db(), userId: USER, businessId: SITE, articleId: "top", now: NOW });
    expect(first).toMatchObject({ ok: true, push: { program: "grow", origin: "on_demand", status: "selected", mainQuery: "pet spa" } });
    const second = await requestArticleGrowth({ admin: db(), userId: USER, businessId: SITE, articleId: "top", now: NOW });
    expect(second).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("21 days") });
  });

  it("refuses an article Search Console lists no search for, and another account's", async () => {
    expect(await requestArticleGrowth({ admin: db(), userId: USER, businessId: SITE, articleId: "quiet", now: NOW })).toMatchObject({
      ok: false,
      error: expect.stringContaining("not measured"),
    });
    expect(await requestArticleGrowth({ admin: db(), userId: "someone-else", businessId: SITE, articleId: "big", now: NOW })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("the listing", () => {
  it("waiting first by score, then growing with its record, then the rest with their reason; unmeasured is null", async () => {
    fake.tables.article_pushes.push({
      id: "g1",
      user_id: USER,
      business_id: SITE,
      article_id: "small",
      program: "grow",
      origin: "sweep",
      status: "applied",
      main_query: "nail trimming",
      query_position: 6,
      opportunity: { ctr: 0 },
      actions: [{ action: "title", status: "applied", reason: null, before: "Old", after: "New" }],
      links: [],
      applied_at: "2026-12-01T08:00:00Z",
      created_at: "2026-12-01T07:40:00Z",
      updated_at: "2026-12-01T08:00:00Z",
    });
    const listing = await listGrowthOpportunities(db(), SITE, { now: NOW });
    expect(listing).toMatchObject({ state: "ready", waiting: 2, cadenceDays: 1, improvedToday: 0, dailyCap: 2 });
    expect(listing.items.map((i) => [i.articleId, i.state])).toEqual([
      ["big", "waiting"],
      ["mid", "waiting"],
      ["small", "growing"],
      ["top", "not_eligible"],
      ["quiet", "not_eligible"],
    ]);
    expect(listing.items[2].latest).toMatchObject({ program: "grow", line: "Improved Dec 1: outcome on Dec 22", actions: [{ action: "title", status: "applied" }] });
    expect(listing.items[3]).toMatchObject({ reason: expect.stringContaining("top 3"), ctr: 40 / 300 });
    expect(listing.items[4]).toMatchObject({ query: null, impressions: null, ctr: null, position: null, reason: expect.stringContaining("not measured") });
  });

  it("today's count is the articles growth changed today", async () => {
    fake.tables.article_pushes.push(
      { id: "g1", business_id: SITE, article_id: "big", program: "grow", status: "applied", updated_at: "2026-12-06T08:10:00Z" },
      { id: "g2", business_id: SITE, article_id: "mid", program: "grow", status: "skipped", updated_at: "2026-12-06T08:10:00Z" },
      { id: "g3", business_id: SITE, article_id: "small", program: "grow", status: "applied", updated_at: "2026-12-05T08:10:00Z" }
    );
    expect(await growthToday(db(), SITE, NOW)).toEqual({ improved: 1, articleIds: ["big"] });
  });
});
