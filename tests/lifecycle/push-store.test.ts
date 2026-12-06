import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { groupQueriesByArticle, queryWindow } from "@/lib/analytics/search-console";
import { parseSearchQueryResponse } from "@/lib/providers/analytics/search-console";
import { loadPushInputs, measureDuePushes, resolveArticlePush } from "@/lib/lifecycle/push-store";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * Push page 3's stored half, shared with Grow what Google already shows
 * (docs/LIFECYCLE.md): the query report per page, the answer to a proposal,
 * what counts as a change, and after-values (14, 28, and a growth's 21)
 * that exist only once Search Console covers their window.
 */

const USER = "user-1";
const SITE = "biz-1";
const NOW = new Date("2026-11-15T09:40:00Z");
const db = () => fake as unknown as SupabaseClient;
let fake: FakeSupabase;

/** 28 days of rows ending on 2026-11-12. */
function days(articleId: string, impressions: number, position: number) {
  return Array.from({ length: 28 }, (_, i) => ({
    article_id: articleId,
    business_id: SITE,
    source: "search_console",
    captured_on: new Date(Date.UTC(2026, 10, 12) - i * 86_400_000).toISOString().slice(0, 10),
    impressions,
    clicks: 0,
    position,
  }));
}

const article = (id: string) => ({ id, user_id: USER, business_id: SITE, status: "published", published_url: `https://acme.test/blog/${id}`, last_refreshed_at: null });
const query = (articleId: string, q: string, impressions: number) => ({ article_id: articleId, query: q, impressions, clicks: 0, position: 30, period_end: "2026-11-12" });

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  fake = new FakeSupabase({
    analytics_connections: [{ business_id: SITE, provider: "search_console", last_synced_on: "2026-11-12", site_url: "sc-domain:acme.test", status: "connected" }],
    articles: ["a", "b", "c", "d", "top"].map(article),
    content_metrics: [...days("a", 9, 25), ...days("b", 5, 30), ...days("c", 3, 12), ...days("d", 2, 33), ...days("top", 20, 3)],
    content_queries: [query("a", "x growth tools", 120), query("a", "grow on x", 30), query("c", "rare", 4), query("b", "x scheduler", 60)],
    article_pushes: [],
    article_versions: [],
    article_events: [],
    jobs: [],
  });
});

describe("the query report", () => {
  it("parses Google's page and query rows, dropping the incomplete", () => {
    expect(
      parseSearchQueryResponse({
        rows: [
          { keys: ["https://acme.test/a", "x growth tools"], impressions: 12.4, clicks: 1, position: 22.5 },
          { keys: ["https://acme.test/a"], impressions: 3 },
        ],
      })
    ).toEqual([{ page: "https://acme.test/a", query: "x growth tools", impressions: 12, clicks: 1, position: 22.5 }]);
  });

  it("folds URL variants onto the article, weighting the position by impressions; unattributed rows are dropped", () => {
    const grouped = groupQueriesByArticle(
      [
        { page: "https://www.acme.test/a/", query: "X Growth Tools", impressions: 10, clicks: 1, position: 20 },
        { page: "https://acme.test/a", query: "x growth tools", impressions: 30, clicks: 0, position: 40 },
        { page: "https://other.test/a", query: "x growth tools", impressions: 99, clicks: 9, position: 1 },
      ],
      [{ id: "a", publishedUrl: "https://acme.test/a" }]
    );
    expect(grouped).toEqual([{ articleId: "a", query: "x growth tools", impressions: 40, clicks: 1, position: 35 }]);
    expect(queryWindow("2026-11-12")).toEqual({ startDate: "2026-10-16", endDate: "2026-11-12" });
  });
});

describe("answering a proposal", () => {
  it("only a proposal of this site and user, and 'applied' starts the measurement that day", async () => {
    fake.tables.article_pushes.push(
      { id: "p1", user_id: USER, business_id: SITE, article_id: "a", status: "proposed", origin: "sweep", links: [], created_at: "2026-11-10T00:00:00Z" },
      { id: "p2", user_id: USER, business_id: SITE, article_id: "b", status: "applied", origin: "sweep", links: [], created_at: "2026-11-10T00:00:00Z" }
    );
    expect(await resolveArticlePush({ admin: db(), userId: "other", businessId: SITE, pushId: "p1", action: "applied" })).toMatchObject({ ok: false, status: 404 });
    expect(await resolveArticlePush({ admin: db(), userId: USER, businessId: SITE, pushId: "p2", action: "dismissed" })).toMatchObject({ ok: false, status: 409 });
    const done = await resolveArticlePush({ admin: db(), userId: USER, businessId: SITE, pushId: "p1", action: "applied", now: NOW });
    expect(done).toMatchObject({ ok: true, push: { status: "applied", appliedBy: "customer", appliedAt: NOW.toISOString() } });
  });
});

describe("after-values", () => {
  it("are measured only once Search Console covers the window; nothing invented before", async () => {
    fake.tables.article_pushes.push({
      id: "p1",
      user_id: USER,
      business_id: SITE,
      article_id: "a",
      status: "applied",
      applied_at: "2026-10-20T10:00:00Z",
      before_position: 37,
      after_14: null,
      after_28: null,
    });
    await measureDuePushes(db(), SITE, NOW);
    const row = fake.tables.article_pushes[0];
    // 21 Oct to 3 Nov is covered by the watermark (12 Nov); 21 Oct to 17 Nov is not.
    expect(row.after_14).toMatchObject({ start: "2026-10-21", end: "2026-11-03", days: 14, position: 25, impressions: 126 });
    expect(row.after_28).toBeNull();
  });

  it("a growth's outcome at 21 days: the page over those days, the search from a 7-day snapshot that falls after it", async () => {
    fake.tables.search_queries = [
      { business_id: SITE, window_days: 7, period_start: "2026-11-06", period_end: "2026-11-12", article_id: "a", query: "x growth tools", impressions: 40, clicks: 2, position: 6.04 },
    ];
    fake.tables.article_pushes.push(
      { id: "g1", user_id: USER, business_id: SITE, article_id: "a", program: "grow", main_query: "x growth tools", status: "applied", applied_at: "2026-10-20T10:00:00Z", after_21: null, after_28: null },
      // Applied after the snapshot began: the search is not measured, never guessed.
      { id: "g2", user_id: USER, business_id: SITE, article_id: "b", program: "grow", main_query: "x scheduler", status: "applied", applied_at: "2026-11-11T10:00:00Z", after_21: null, after_28: null }
    );
    await measureDuePushes(db(), SITE, NOW);
    const [g1, g2] = fake.tables.article_pushes as Array<Record<string, unknown>>;
    expect(g1.after_21).toMatchObject({
      page: { start: "2026-10-21", end: "2026-11-10", days: 21, impressions: 189, clicks: 0, ctr: 0 },
      query: { start: "2026-11-06", impressions: 40, clicks: 2, ctr: 0.05, position: 6 },
    });
    expect(g2.after_21).toBeNull();
  });
});

describe("what counts as a change", () => {
  it("a declined refresh (published → published) is not an edit; going live and an archived version are", async () => {
    fake.tables.article_events.push(
      { article_id: "a", from_state: "published", to_state: "published", created_at: "2026-11-09T09:00:00Z" },
      { article_id: "b", from_state: "generated", to_state: "published", created_at: "2026-11-09T09:00:00Z" }
    );
    fake.tables.article_versions.push({ article_id: "c", business_id: SITE, created_at: "2026-11-10T00:00:00Z" });
    const { inputs } = await loadPushInputs(db(), SITE, "2026-11-12", NOW);
    const edited = Object.fromEntries(inputs.map((i) => [i.articleId, i.lastEditedAt]));
    expect(edited).toMatchObject({ a: null, b: "2026-11-09T09:00:00Z", c: "2026-11-10T00:00:00Z", d: null });
  });
});
