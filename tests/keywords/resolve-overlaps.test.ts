import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";
import { countOverlapClusters, type SiteTopics, type TopicArticle, type TopicKeyword } from "@/lib/keywords/overlap";
import {
  MAX_UNSCHEDULED_PER_RUN,
  applyOverlapResolution,
  planOverlapResolution,
  topicsAfterResolution,
} from "@/lib/keywords/resolve-overlaps";
import { loadKeywords } from "@/lib/keywords/read";

/**
 * Overlapping topics are resolved by the product, never handed to the
 * person (2026-12-01): the most advanced topic of a group is kept, a member
 * with no article is merged into it, a duplicate queued after today comes
 * off the calendar, and written or published work is never touched.
 */

const TODAY = "2026-12-01";

const kw = (id: string, keyword: string, over: Partial<TopicKeyword> = {}): TopicKeyword => ({
  id,
  keyword,
  status: "available",
  articleId: null,
  serpUrls: null,
  ...over,
});
const art = (id: string, keywordId: string, over: Partial<TopicArticle> = {}): TopicArticle => ({
  id,
  keywordId,
  status: "queued",
  title: null,
  publishedUrl: null,
  scheduledDate: "2026-12-05",
  ...over,
});
const site = (keywords: TopicKeyword[], articles: TopicArticle[] = []): SiteTopics => ({ keywords, articles });

describe("planOverlapResolution", () => {
  it("keeps the better-scored of two pool topics and merges the other", () => {
    const topics = site([kw("k1", "best crm for startups"), kw("k2", "best crm tools for startups")]);
    const plan = planOverlapResolution({ topics, scores: new Map([["k1", 5], ["k2", 9]]), today: TODAY });
    expect(plan).toEqual({ merge: ["k1"], unschedule: [] });
  });

  it("merges a pool topic into a published one, and one a published title covers", () => {
    const topics = site(
      [
        kw("k-pub", "abandoned cart email", { status: "published", articleId: "a-pub" }),
        kw("k-dup", "abandoned cart emails"),
        kw("k-title", "welcome email series ecommerce"),
        kw("k-free", "sharpening a chisel"),
      ],
      [
        art("a-pub", "k-pub", { status: "published", publishedUrl: "https://acme.test/cart" }),
        art("a-orphan", "", { keywordId: null, status: "published", title: "Welcome Email Series for Ecommerce: A Guide", publishedUrl: "https://acme.test/w" }),
      ]
    );
    expect(planOverlapResolution({ topics, today: TODAY })).toEqual({ merge: ["k-dup", "k-title"], unschedule: [] });
  });

  it("takes the later of two queued duplicates off the calendar, never today's", () => {
    const later = site(
      [kw("k1", "abandoned cart email", { status: "queued", articleId: "a1" }), kw("k2", "abandoned cart emails", { status: "queued", articleId: "a2" })],
      [art("a1", "k1", { scheduledDate: "2026-12-03" }), art("a2", "k2", { scheduledDate: "2026-12-09" })]
    );
    expect(planOverlapResolution({ topics: later, today: TODAY }).unschedule).toEqual([
      { articleId: "a2", keywordId: "k2", scheduledDate: "2026-12-09" },
    ]);

    // Today's article may already be claimed by the generation cron: left alone.
    const today = site(
      [kw("k1", "abandoned cart email", { status: "published", articleId: "a1" }), kw("k2", "abandoned cart emails", { status: "queued", articleId: "a2" })],
      [art("a1", "k1", { status: "published", publishedUrl: "https://acme.test/rfm" }), art("a2", "k2", { scheduledDate: TODAY })]
    );
    expect(planOverlapResolution({ topics: today, today: TODAY })).toEqual({ merge: [], unschedule: [] });
  });

  it("keeps written work over a queued duplicate, and never touches written or published work", () => {
    const topics = site(
      [
        kw("k-written", "email marketing for shops", { status: "queued", articleId: "a-w" }),
        kw("k-queued", "email marketing for shop", { status: "queued", articleId: "a-q" }),
        kw("k-pub1", "push notifications store", { status: "published", articleId: "a-p1" }),
        kw("k-pub2", "push notification stores", { status: "published", articleId: "a-p2" }),
      ],
      [
        art("a-w", "k-written", { status: "needs_review" }),
        art("a-q", "k-queued", { scheduledDate: "2026-12-02" }),
        art("a-p1", "k-pub1", { status: "published", publishedUrl: "https://acme.test/p1" }),
        art("a-p2", "k-pub2", { status: "published", publishedUrl: "https://acme.test/p2" }),
      ]
    );
    expect(planOverlapResolution({ topics, today: TODAY })).toEqual({
      merge: [],
      unschedule: [{ articleId: "a-q", keywordId: "k-queued", scheduledDate: "2026-12-02" }],
    });
  });

  it("is bounded per run, and finds nothing left to do once applied", () => {
    const keywords = [kw("k0", "abandoned cart email", { status: "published", articleId: "a0" })];
    const articles = [art("a0", "k0", { status: "published", publishedUrl: "https://acme.test/0" })];
    for (let i = 1; i <= MAX_UNSCHEDULED_PER_RUN + 3; i += 1) {
      keywords.push(kw(`k${i}`, "abandoned cart emails", { status: "queued", articleId: `a${i}` }));
      articles.push(art(`a${i}`, `k${i}`, { scheduledDate: `2026-12-${String(i + 1).padStart(2, "0")}` }));
    }
    const plan = planOverlapResolution({ topics: site(keywords, articles), today: TODAY });
    expect(plan.unschedule).toHaveLength(MAX_UNSCHEDULED_PER_RUN);

    const pool = site([kw("k1", "best crm for startups"), kw("k2", "best crm tools for startups")]);
    const once = planOverlapResolution({ topics: pool, today: TODAY });
    const after = topicsAfterResolution(pool, { merged: once.merge, unscheduled: once.unschedule });
    expect(after.keywords.find((k) => k.id === "k2")?.status).toBe("merged");
    expect(planOverlapResolution({ topics: after, today: TODAY })).toEqual({ merge: [], unschedule: [] });
    expect(countOverlapClusters(pool)).toBe(1);
    expect(countOverlapClusters(after)).toBe(0);
  });
});

describe("applyOverlapResolution", () => {
  const own = { user_id: "user-1", business_id: "biz-1" };

  it("writes the plan on the site only, re-checking each row's state", async () => {
    const db = new FakeSupabase({
      keywords: [
        { id: "k-pool", ...own, keyword: "rfm analyses", status: "available", article_id: null },
        { id: "k-q", ...own, keyword: "rfm analysis tools", status: "queued", article_id: "a-q" },
        { id: "k-moved", ...own, keyword: "rfm tool", status: "queued", article_id: "a-moved" },
        // Another site of the account, named by a stale plan: untouched.
        { id: "k-other", user_id: "user-1", business_id: "biz-2", keyword: "rfm", status: "available", article_id: null },
      ],
      articles: [
        { id: "a-q", ...own, keyword_id: "k-q", status: "queued", scheduled_date: "2026-12-06" },
        // Started writing since the plan was made: left alone.
        { id: "a-moved", ...own, keyword_id: "k-moved", status: "generating", scheduled_date: "2026-12-07" },
      ],
    });
    const applied = await applyOverlapResolution({
      supabase: db as unknown as SupabaseClient,
      businessId: "biz-1",
      today: TODAY,
      plan: {
        merge: ["k-pool", "k-other"],
        unschedule: [
          { articleId: "a-q", keywordId: "k-q", scheduledDate: "2026-12-06" },
          { articleId: "a-moved", keywordId: "k-moved", scheduledDate: "2026-12-07" },
        ],
      },
    });
    expect(applied.merged).toEqual(["k-pool"]);
    expect(applied.unscheduled.map((u) => u.articleId)).toEqual(["a-q"]);
    expect(applied.errors).toEqual([]);
    const byId = (id: string) => db.tables.keywords.find((k) => k.id === id);
    expect(byId("k-pool")?.status).toBe("merged");
    expect(byId("k-q")).toMatchObject({ status: "merged", article_id: null });
    expect(byId("k-moved")).toMatchObject({ status: "queued", article_id: "a-moved" });
    expect(byId("k-other")?.status).toBe("available");
    expect(db.tables.articles.map((a) => a.id)).toEqual(["a-moved"]);

    // The topics list leaves a merged topic out, unless asked for by its status.
    const listed = await loadKeywords(db as unknown as SupabaseClient, "biz-1");
    expect(listed.ok && listed.keywords.map((k) => k.id)).not.toContain("k-pool");
    const merged = await loadKeywords(db as unknown as SupabaseClient, "biz-1", { status: "merged" });
    expect(merged.ok && merged.keywords.map((k) => k.id).sort()).toEqual(["k-pool", "k-q"]);
  });
});
