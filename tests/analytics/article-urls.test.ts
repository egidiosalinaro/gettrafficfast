import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  liveUrlNote,
  loadArticleLiveUrl,
  loadArticleUrlTargets,
  loadSiteUrlHealth,
  suggestUrlSettings,
} from "@/lib/analytics/article-urls";
import { groupRowsByArticle, groupQueriesByArticle, ingestSearchConsoleQueries, type AnalyticsConnection } from "@/lib/analytics/search-console";
import { buildQuerySnapshot } from "@/lib/analytics/search-queries";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * A site that moved its blog from /blog/<slug> to /en/blog/<slug>: Google
 * reports both addresses for weeks, and both must land on one article.
 */

const OLD = "https://acme.test/blog/garden-sheds";
const NEW = "https://acme.test/en/blog/garden-sheds";

const alias = (url: string, over: Record<string, unknown> = {}) => ({
  article_id: "art-1",
  business_id: "biz-1",
  user_id: "user-1",
  url,
  source: "published",
  first_seen: "2026-10-01T00:00:00.000Z",
  last_seen: "2026-12-04T00:00:00.000Z",
  ...over,
});

function site(articleUrls: Array<Record<string, unknown>> = [alias(OLD), alias(NEW)]) {
  return new FakeSupabase({
    articles: [
      { id: "art-1", user_id: "user-1", business_id: "biz-1", status: "published", published_url: NEW },
      { id: "art-2", user_id: "user-1", business_id: "biz-1", status: "published", published_url: "https://acme.test/en/blog/paint" },
      { id: "art-3", user_id: "user-1", business_id: "biz-1", status: "generated", published_url: null },
    ],
    article_urls: articleUrls,
  });
}

describe("loadArticleUrlTargets", () => {
  it("answers each published article with its earlier addresses", async () => {
    const targets = await loadArticleUrlTargets(site() as unknown as SupabaseClient, "biz-1");
    expect(targets).toEqual([
      { id: "art-1", publishedUrl: NEW, aliases: [OLD] },
      { id: "art-2", publishedUrl: "https://acme.test/en/blog/paint" },
    ]);
  });

  it("falls back to the current addresses when the alias table cannot be read", async () => {
    const fake = site();
    const from = fake.from.bind(fake);
    (fake as unknown as { from: (t: string) => unknown }).from = (table: string) => {
      if (table !== "article_urls") return from(table);
      const failing = { select: () => failing, eq: () => failing, in: () => failing, order: () => failing, range: async () => ({ data: null, error: { message: "relation does not exist" } }) };
      return failing;
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const targets = await loadArticleUrlTargets(fake as unknown as SupabaseClient, "biz-1");
    expect(targets.map((t) => t.aliases)).toEqual([undefined, undefined]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("Search Console rows before and after the move land on one article", () => {
  const targets = [{ id: "art-1", publishedUrl: NEW, aliases: [OLD] }];

  it("sums the daily rows of both addresses", () => {
    const grouped = groupRowsByArticle(
      [
        { page: OLD, date: "2026-11-20", impressions: 30, clicks: 2, position: 6 },
        { page: NEW, date: "2026-11-20", impressions: 10, clicks: 1, position: 10 },
        { page: `${NEW}/`, date: "2026-11-21", impressions: 5, clicks: 0, position: 8 },
      ],
      targets
    );
    expect(grouped).toEqual([
      { articleId: "art-1", date: "2026-11-20", impressions: 40, clicks: 3, position: 7 },
      { articleId: "art-1", date: "2026-11-21", impressions: 5, clicks: 0, position: 8 },
    ]);
  });

  it("matches the old path with no alias stored, through the locale fallback", () => {
    const grouped = groupQueriesByArticle(
      [{ page: OLD, query: "garden sheds", impressions: 10, clicks: 1, position: 5 }],
      [{ id: "art-1", publishedUrl: NEW }]
    );
    expect(grouped.map((g) => g.articleId)).toEqual(["art-1"]);
    expect(buildQuerySnapshot([{ page: OLD, query: "garden sheds", impressions: 10, clicks: 1, position: 5 }], [{ id: "art-1", publishedUrl: NEW }])[0].articleId).toBe("art-1");
  });

  it("stores content_queries and both snapshots with the article on every address", async () => {
    const db = new FakeSupabase({});
    const connection: AnalyticsConnection = {
      id: "conn-1",
      userId: "user-1",
      businessId: "biz-1",
      siteUrl: "sc-domain:acme.test",
      refreshToken: "r",
      lastSyncedOn: null,
      pulledAt: null,
    };
    const rows = [
      { page: OLD, query: "garden sheds", impressions: 90, clicks: 3, position: 7 },
      { page: NEW, query: "garden sheds", impressions: 10, clicks: 1, position: 11 },
      { page: "https://acme.test/en/pricing", query: "acme prices", impressions: 4, clicks: 0, position: 2 },
    ];
    const result = await ingestSearchConsoleQueries({
      supabase: db as unknown as SupabaseClient,
      connection,
      provider: { queries: async () => rows } as never,
      articles: targets,
      endDate: "2026-12-02",
    });
    expect(result).toMatchObject({ status: "ingested", stored: 1 });
    expect(db.tables.content_queries).toEqual([
      expect.objectContaining({ article_id: "art-1", query: "garden sheds", impressions: 100, clicks: 4, position: 7.4 }),
    ]);
    const month = db.tables.search_queries.filter((r) => r.window_days === 28);
    expect(month.map((r) => [r.page, r.article_id])).toEqual([
      [OLD, "art-1"],
      [NEW, "art-1"],
      ["https://acme.test/en/pricing", null],
    ]);
  });
});

describe("what the article shows", () => {
  it("says a 404 plainly, and that the article is kept", () => {
    expect(liveUrlNote({ checkedAt: "2026-12-05T06:50:00Z", result: "not_found", httpStatus: 404, redirectTo: null }, [])).toBe(
      "This page answered 404 Not Found (checked Dec 5). The article is kept here; check the post on your site."
    );
  });

  it("says nothing for a page that simply answers", () => {
    expect(liveUrlNote({ checkedAt: "2026-12-05T06:50:00Z", result: "ok", httpStatus: 200, redirectTo: null }, [])).toBeNull();
    expect(liveUrlNote(null, [])).toBeNull();
  });

  it("lists the earlier addresses Google data is counted from", async () => {
    const liveUrl = await loadArticleLiveUrl(site() as unknown as SupabaseClient, "biz-1", { id: "art-1", publishedUrl: NEW });
    expect(liveUrl).toEqual({
      check: null,
      previousUrls: [{ url: OLD, source: "published", lastSeen: "2026-12-04T00:00:00.000Z" }],
      note: `Also counted for this article on Google: ${OLD}, earlier addresses of this page.`,
    });
  });
});

describe("suggestUrlSettings", () => {
  const moves = [
    { from: "https://acme.test/blog/a", to: "https://acme.test/en/blog/a" },
    { from: "https://acme.test/blog/b", to: "https://acme.test/en/blog/b" },
  ];

  it("suggests the new blog address when the moves agree, never applies it", () => {
    expect(suggestUrlSettings({ blogUrl: "https://acme.test/blog/", websiteUrl: "https://acme.test" }, moves)).toEqual([
      { field: "blogUrl", current: "https://acme.test/blog/", suggested: "https://acme.test/en/blog", basedOn: 2, reason: "2 of the blog's articles moved there with a permanent redirect." },
    ]);
  });

  it("needs two agreeing moves, and suggests a new host for the website", () => {
    expect(suggestUrlSettings({ blogUrl: "https://acme.test/blog", websiteUrl: null }, moves.slice(0, 1))).toEqual([]);
    const hostMoves = moves.map((m) => ({ from: m.from, to: m.to.replace("acme.test", "acme-garden.test") }));
    expect(suggestUrlSettings({ blogUrl: null, websiteUrl: "https://acme.test" }, hostMoves)).toEqual([
      expect.objectContaining({ field: "websiteUrl", suggested: "https://acme-garden.test" }),
    ]);
  });

  it("counts the site's checks and carries the suggestion", async () => {
    const fake = site([
      alias(OLD, { check_result: "moved", checked_at: "2026-12-04T06:50:00.000Z", redirect_to: NEW, http_status: 200 }),
      alias(NEW, { source: "redirect", check_result: "ok", checked_at: "2026-12-04T06:50:00.000Z" }),
      alias("https://acme.test/blog/paint", { article_id: "art-2", check_result: "moved", checked_at: "2026-12-04T06:51:00.000Z", redirect_to: "https://acme.test/en/blog/paint" }),
      alias("https://acme.test/en/blog/paint", { article_id: "art-2", check_result: "not_found", http_status: 404, checked_at: "2026-12-05T06:50:00.000Z" }),
    ]);
    const health = await loadSiteUrlHealth(fake as unknown as SupabaseClient, "biz-1", { blogUrl: "https://acme.test/blog", websiteUrl: "https://acme.test" }, new Date("2026-12-05T08:00:00Z"));
    expect(health).toMatchObject({ checked: 2, movedRecently: 2, notFound: 1, redirecting: 0 });
    expect(health?.suggestions.map((s) => s.suggested)).toEqual(["https://acme.test/en/blog"]);
  });
});
