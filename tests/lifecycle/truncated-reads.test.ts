import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";
import { articleResults } from "@/lib/lifecycle/load-results";
import { loadSiteMetrics } from "@/lib/lifecycle/push-store";
import { loadArticleStrength, loadPageQueries, sweepSiteOverlaps } from "@/lib/keywords/overlap-fix-store";
import { loadOverlappingTopics } from "@/lib/keywords/overlap";
import { readAllRows } from "@/lib/supabase/read-all";
import { listAiAnswers, loadGrowth } from "@/lib/growth/read";
import { loadReplyMetricsHistory } from "@/lib/placements/reply-metrics-read";

/**
 * PostgREST answers at most 1,000 rows a request and does not say it cut the
 * answer (FakeSupabase does the same). On a fictional garden-tools site with
 * more measurements than that, nothing may be lost: not the newest days,
 * not the numbers that decide which of two overlapping articles is kept.
 */

const SITE = "site-1";
const USER = "user-1";
const client = (db: FakeSupabase) => db as unknown as SupabaseClient;

const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
let next = 0;
const id = () => `row-${String((next += 1)).padStart(6, "0")}`;
const metric = (articleId: string, on: string, impressions: number, clicks = 0) => ({
  id: id(),
  business_id: SITE,
  article_id: articleId,
  source: "search_console",
  captured_on: on,
  impressions,
  clicks,
  position: 8,
});

/** The same client, answering an error for one table, on its page `failAt` (0-based). */
function failing(db: FakeSupabase, table: string, failAt = 0): SupabaseClient {
  return {
    from: (name: string) => {
      const builder = db.from(name) as unknown as Record<string, unknown>;
      if (name !== table) return builder;
      const range = builder.range as (from: number, to: number) => unknown;
      builder.range = (from: number, to: number) =>
        from >= failAt * 1000 ? Promise.resolve({ data: null, error: { message: "statement timeout" } }) : range(from, to);
      return builder;
    },
  } as unknown as SupabaseClient;
}

describe("the fake server", () => {
  it("caps a select at 1,000 rows whatever the limit asks for", async () => {
    const db = new FakeSupabase({ content_metrics: Array.from({ length: 1200 }, (_, i) => metric("a", day(i), 1)) });
    const { data } = await client(db).from("content_metrics").select("*").limit(5000);
    expect(data).toHaveLength(1000);
  });
});

describe("readAllRows", () => {
  const source = (total: number, asked: number[][] = []) => (from: number, to: number) => {
    asked.push([from, to]);
    return Promise.resolve({ data: Array.from({ length: total }, (_, i) => ({ i })).slice(from, Math.min(to + 1, from + 1000)), error: null });
  };

  it("reads to the last page, an exact multiple of the page included", async () => {
    expect(await readAllRows(source(2500))).toHaveLength(2500);
    expect(await readAllRows(source(2000))).toHaveLength(2000);
    expect(await readAllRows(source(0))).toEqual([]);
  });

  it("stops at `max` when the read is bounded on purpose", async () => {
    const asked: number[][] = [];
    expect(await readAllRows(source(5000, asked), { max: 1500 })).toHaveLength(1500);
    expect(asked).toEqual([[0, 999], [1000, 1499]]);
  });
});

describe("articleResults past 1,000 rows", () => {
  // Six articles measured daily for 250 days: 1,500 rows, the newest past the cap.
  const DAYS = 250;
  const articles = Array.from({ length: 6 }, (_, i) => ({ id: `art-${i}`, keyword: `tool ${i}`, publishedUrl: `https://garden.test/${i}` }));
  const seed = () =>
    new FakeSupabase({
      content_metrics: Array.from({ length: DAYS }, (_, d) => articles.map((a) => metric(a.id, day(d), 10, 1))).flat(),
      ai_citations: Array.from({ length: DAYS }, (_, d) =>
        articles.map((a) => ({ id: id(), article_id: a.id, checked_on: day(d), engine: "gemini", cited: d === DAYS - 1 }))
      ).flat(),
      article_pushes: [],
    });

  it("keeps the newest days: the impressions are not 0 and the last measure is the last day", async () => {
    const { results, traffic } = await articleResults(client(seed()), articles, { settledThrough: day(DAYS - 1) });
    expect(traffic).toHaveLength(DAYS * articles.length);
    for (const result of results) {
      expect(result.traffic).toMatchObject({ impressions: 280, clicks: 28 });
      expect(result.rank.measuredOn).toBe(day(DAYS - 1));
    }
  });

  it("keeps the newest AI checks", async () => {
    const { results } = await articleResults(client(seed()), articles);
    for (const result of results) {
      expect(result.citations).toMatchObject({ probes: DAYS, cited: 1, lastCheckedOn: day(DAYS - 1) });
    }
  });

  it("throws when a page cannot be read, instead of answering with part of the numbers", async () => {
    await expect(articleResults(failing(seed(), "content_metrics", 1), articles)).rejects.toThrow("content metrics: statement timeout");
    await expect(articleResults(failing(seed(), "ai_citations"), articles)).rejects.toThrow("ai citations: statement timeout");
  });
});

describe("which overlapping article is kept, past 1,000 rows", () => {
  // "old" has the older, weaker 1,100 days; everything "strong" earned is past the cap.
  const metrics = () => [
    ...Array.from({ length: 1100 }, (_, d) => metric("old", day(d), 1, d < 5 ? 1 : 0)),
    ...Array.from({ length: 40 }, (_, d) => metric("strong", day(1100 + d), 50, 2)),
  ];
  const article = (articleId: string, title: string) => ({
    id: articleId,
    user_id: USER,
    business_id: SITE,
    keyword_id: `k-${articleId}`,
    status: "published",
    title,
    published_url: `https://garden.test/${articleId}`,
    scheduled_date: "2026-01-01",
    created_at: articleId === "old" ? "2026-01-01T08:00:00Z" : "2026-02-01T08:00:00Z",
  });
  const seed = () =>
    new FakeSupabase({
      keywords: [
        { id: "k-old", user_id: USER, business_id: SITE, keyword: "watering can", status: "published", article_id: "old" },
        { id: "k-strong", user_id: USER, business_id: SITE, keyword: "watering cans", status: "published", article_id: "strong" },
      ],
      articles: [article("old", "Watering Can"), article("strong", "Watering Cans")],
      content_metrics: metrics(),
      search_queries: [],
      serp_snapshots: [],
      overlap_fixes: [],
      jobs: [],
    });
  const sweep = (admin: SupabaseClient) =>
    sweepSiteOverlaps({ admin, businessId: SITE, userId: USER, liveFixes: true, now: new Date("2029-02-10T07:20:00Z") });

  it("counts every stored day of every article", async () => {
    const strength = await loadArticleStrength(client(seed()), SITE, ["old", "strong"]);
    expect(strength.get("old")).toMatchObject({ clicks: 5, impressions: 1100 });
    expect(strength.get("strong")).toMatchObject({ clicks: 80, impressions: 2000 });
  });

  it("keeps the article with the most clicks and fixes the other", async () => {
    const db = seed();
    await sweep(client(db));
    expect(db.tables.overlap_fixes).toMatchObject([{ article_id: "old", keeper_article_id: "strong" }]);
  });

  it("changes no page when the numbers cannot be read whole", async () => {
    const db = seed();
    await expect(sweep(failing(db, "content_metrics", 1))).rejects.toThrow("content metrics");
    expect(db.tables.overlap_fixes).toEqual([]);
  });

  it("recommends the same keeper on the screens, and reports an unreadable page", async () => {
    const read = await loadOverlappingTopics(client(seed()), SITE);
    expect(read.ok && read.clusters.map((c) => c.keeperKeywordId)).toEqual(["k-strong"]);
    expect((await loadOverlappingTopics(failing(seed(), "content_metrics", 1), SITE)).ok).toBe(false);
  });

  it("falls back on every stored search, and lists every article's searches", async () => {
    const search = (articleId: string, n: number, impressions: number) => ({
      business_id: SITE,
      window_days: 28,
      page: `https://garden.test/${articleId}`,
      query: `search ${String(n).padStart(4, "0")}`,
      article_id: articleId,
      impressions,
      clicks: 0,
      position: 9,
    });
    const db = new FakeSupabase({
      content_metrics: [],
      search_queries: [...Array.from({ length: 1500 }, (_, n) => search("busy", n, 20)), search("quiet", 1, 12)],
    });
    expect((await loadArticleStrength(client(db), SITE, ["busy", "quiet"])).get("quiet")?.impressions).toBe(12);
    const queries = await loadPageQueries(client(db), SITE);
    expect(queries.get("busy")).toHaveLength(1500);
    expect(queries.get("quiet")).toHaveLength(1);
  });
});

describe("loadSiteMetrics past 1,000 rows", () => {
  it("reads each row once, days shared by many articles included", async () => {
    const db = new FakeSupabase({
      content_metrics: Array.from({ length: 30 }, (_, d) => Array.from({ length: 70 }, (_, a) => metric(`a-${a}`, day(d), 1))).flat(),
    });
    const byArticle = await loadSiteMetrics(client(db), SITE, day(0));
    expect(byArticle.size).toBe(70);
    for (const days of byArticle.values()) expect(new Set(days.map((d) => d.capturedOn)).size).toBe(30);
  });
});

describe("the AI checks behind Growth past 1,000 rows", () => {
  const now = new Date("2026-03-01T12:00:00Z");
  // 1,300 answers in the current week, the oldest of them the only cited one.
  const seed = () =>
    new FakeSupabase({
      businesses: [{ id: SITE, name: "Garden Test", website_url: "https://garden.test", aeo_settings: null }],
      aeo_probes: Array.from({ length: 1300 }, (_, i) => ({
        id: id(),
        business_id: SITE,
        run_id: "run-1",
        query_id: "q-1",
        query: "best hose reel",
        engine: "gemini",
        status: i === 1299 ? "cited" : "not_cited",
        cited: i === 1299,
        sources: [],
        checked_at: new Date(now.getTime() - i * 60_000).toISOString(),
      })),
    });

  it("counts and lists every answer", async () => {
    const growth = await loadGrowth(client(seed()), SITE, { days: 7, xApiEnabled: false, now, engines: ["gemini"] });
    expect(growth.ai.engines).toMatchObject([{ engine: "gemini", current: { asks: 1300, cited: 1 } }]);
    const page = await listAiAnswers(client(seed()), SITE, { days: 7, now });
    expect(page.total).toBe(1300);
  });

  it("throws when a page of them cannot be read", async () => {
    await expect(listAiAnswers(failing(seed(), "aeo_probes", 1), SITE, { days: 7, now })).rejects.toThrow("aeo probes: statement timeout");
  });
});

describe("the replies' daily numbers past 1,000 rows", () => {
  const seed = () =>
    new FakeSupabase({
      placement_metrics: Array.from({ length: 30 }, (_, d) =>
        Array.from({ length: 50 }, (_, r) => ({ target_id: `r-${r}`, business_id: SITE, day: day(d), impressions: d }))
      ).flat(),
    });
  const read = (db: SupabaseClient) => loadReplyMetricsHistory(db, SITE, { days: 60, now: new Date(`${day(30)}T12:00:00Z`) });

  it("reads each reply's every day, newest first", async () => {
    const history = await read(client(seed()));
    expect(history?.size).toBe(50);
    for (const list of history!.values()) {
      expect(list).toHaveLength(30);
      expect(list[0].day).toBe(day(29));
    }
  });

  it("is unknown when a page cannot be read", async () => {
    expect(await read(failing(seed(), "placement_metrics", 1))).toBeNull();
  });
});
