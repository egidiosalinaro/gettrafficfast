import { describe, expect, it } from "vitest";
import { duplicateReason, normalizeKeyword } from "@/lib/keywords/duplicates";
import { articleTopicRefusal, countOverlapClusters, type SiteTopics, type TopicArticle, type TopicKeyword } from "@/lib/keywords/overlap";
import {
  MAX_LIVE_FIXES_PER_DAY,
  MIN_RETARGET_IMPRESSIONS,
  compareStrength,
  distinctQuery,
  fixSentence,
  planOverlapFixes,
  type ArticleStrength,
  type PageQuery,
  type PriorFix,
} from "@/lib/keywords/overlap-fixes";

/**
 * Overlap must not happen, at all (the owner, 2026-12-05). Two halves are
 * pinned here with a fictional garden-tools site: the rule that calls two
 * phrasings one topic (hyphens, plurals and ranking words like "best" aside),
 * and the plan that fixes the overlaps a site already has: the strongest
 * article kept (clicks, impressions, position, age), each weaker live page
 * retargeted on a distinct search it already gets or consolidated into the
 * kept one, drafts held, failed articles removed, live fixes capped a day.
 */

const TODAY = "2026-12-05";

const kw = (id: string, keyword: string, over: Partial<TopicKeyword> = {}): TopicKeyword => ({
  id,
  keyword,
  status: "published",
  articleId: `a-${id}`,
  serpUrls: null,
  ...over,
});
const art = (keywordId: string, title: string, over: Partial<TopicArticle> = {}): TopicArticle => ({
  id: `a-${keywordId}`,
  keywordId,
  status: "published",
  title,
  publishedUrl: `https://garden.test/${keywordId}`,
  scheduledDate: "2026-10-01",
  createdAt: "2026-10-01T08:00:00Z",
  ...over,
});
const sc = (clicks: number | null, impressions: number | null, position: number | null = null): ArticleStrength => ({ clicks, impressions, position });
const q = (query: string, impressions: number, clicks = 0): PageQuery => ({ query, impressions, clicks, position: 12 });

function plan(topics: SiteTopics, extra: { strength?: Record<string, ArticleStrength>; queries?: Record<string, PageQuery[]>; prior?: PriorFix[]; liveFixesToday?: number } = {}) {
  return planOverlapFixes({
    topics,
    strength: new Map(Object.entries(extra.strength ?? {})),
    queries: new Map(Object.entries(extra.queries ?? {})),
    prior: extra.prior ?? [],
    liveFixesToday: extra.liveFixesToday ?? 0,
    today: TODAY,
  });
}

describe("one topic, however it is spelled", () => {
  it("reads hyphens, plurals and ranking words alike: 'best e-commerce garden platform' is 'ecommerce garden platforms'", () => {
    expect(normalizeKeyword("best e-commerce garden platform")).toBe(normalizeKeyword("ecommerce garden platforms"));
    expect(duplicateReason({ id: "a", text: "Best E-commerce Garden Platform" }, { id: "b", text: "ecommerce garden platform" })).toBe("same_words");
    expect(duplicateReason({ id: "a", text: "top hose reels 2026" }, { id: "b", text: "hose reel" })).toBe("same_words");
    expect(duplicateReason({ id: "a", text: "the ultimate guide to raised beds" }, { id: "b", text: "raised beds" })).toBe("same_words");
    // "e commerce" with a space is the same word too.
    expect(normalizeKeyword("e commerce watering tools")).toBe(normalizeKeyword("ecommerce watering tool"));
  });

  it("keeps words that narrow an intent: 'free' and a different subject are other topics", () => {
    expect(duplicateReason({ id: "a", text: "hose reel for balconies" }, { id: "b", text: "hose reel for orchards" })).toBeNull();
    expect(normalizeKeyword("free garden planner")).not.toBe(normalizeKeyword("garden planner"));
  });
});

describe("the strongest article of a group", () => {
  it("ranks clicks, then impressions, then the better position, then the older, and never reads an unmeasured one as 0", () => {
    const one = (id: string, strength: ArticleStrength, createdAt = "2026-10-01") => ({ id, strength, createdAt });
    const sorted = [
      one("few-clicks", sc(2, 900, 4)),
      one("most-clicks", sc(30, 100, 9)),
      one("unmeasured", sc(null, null)),
      one("same-clicks-better-position", sc(2, 900, 3)),
      one("zero", sc(0, 0)),
      one("older-tie", sc(2, 900, 4), "2026-09-01"),
    ].sort(compareStrength);
    expect(sorted.map((s) => s.id)).toEqual(["most-clicks", "same-clicks-better-position", "older-tie", "few-clicks", "zero", "unmeasured"]);
  });
});

describe("fixing the overlaps a site already has", () => {
  const reels = (): SiteTopics => ({
    keywords: [kw("k1", "best garden hose reel"), kw("k2", "garden hose reels")],
    articles: [art("k1", "The Best Garden Hose Reel for Small Yards"), art("k2", "Garden Hose Reels: A Buyer's Guide", { createdAt: "2026-09-01T00:00:00Z" })],
  });

  it("keeps the article with the most clicks, even when it is newer, and consolidates the weaker one with no distinct search", () => {
    const result = plan(reels(), { strength: { "a-k1": sc(12, 300, 6), "a-k2": sc(1, 800, 5) } });
    expect(result.fixes).toEqual([
      expect.objectContaining({ action: "consolidate", articleId: "a-k2", keeperArticleId: "a-k1", keeperKeyword: "best garden hose reel", query: null }),
    ]);
  });

  it("retargets the weaker page on a search it already gets that overlaps nothing the site has", () => {
    const result = plan(reels(), {
      strength: { "a-k1": sc(12, 300), "a-k2": sc(1, 800) },
      queries: {
        "a-k2": [
          q("garden hose reels", 500), // the old topic: overlaps the kept one
          q("wall mounted hose reel installation", 90),
          q("reel", 400), // one word: a subject, not a topic
        ],
      },
    });
    expect(result.fixes).toEqual([expect.objectContaining({ action: "retarget", articleId: "a-k2", query: "wall mounted hose reel installation" })]);
  });

  it("consolidates when the only searches are too rare, or overlap another article of the site", () => {
    const topics = reels();
    topics.keywords.push(kw("k3", "hose reel repair"));
    topics.articles.push(art("k3", "Hose Reel Repair, Step by Step"));
    const result = plan(topics, {
      strength: { "a-k1": sc(12, 300), "a-k2": sc(1, 800), "a-k3": sc(5, 100) },
      queries: { "a-k2": [q("hose reel repair", 300), q("fix a garden hose reel", MIN_RETARGET_IMPRESSIONS - 1)] },
    });
    expect(result.fixes.map((f) => [f.articleId, f.action])).toEqual([["a-k2", "consolidate"]]);
  });

  it("never retargets the same page twice within the cooldown, nor after a retarget that failed", () => {
    const queries = { "a-k2": [q("wall mounted hose reel installation", 90)] };
    const strength = { "a-k1": sc(12, 300), "a-k2": sc(1, 800) };
    const recent: PriorFix = { articleId: "a-k2", action: "retarget", status: "applied", createdAt: "2026-11-20T07:20:00Z" };
    const failed: PriorFix = { articleId: "a-k2", action: "retarget", status: "failed", createdAt: "2026-06-01T07:20:00Z" };
    expect(plan(reels(), { strength, queries, prior: [recent] }).fixes[0].action).toBe("consolidate");
    expect(plan(reels(), { strength, queries, prior: [failed] }).fixes[0].action).toBe("consolidate");
  });

  it("leaves a page whose fix is still running alone", () => {
    const running: PriorFix = { articleId: "a-k2", action: "consolidate", status: "queued", createdAt: `${TODAY}T07:20:00Z` };
    expect(plan(reels(), { prior: [running] }).fixes).toEqual([]);
  });

  it("fixes pairs, never chains: A~B and B~C with A and C distinct keeps A and C", () => {
    const topics: SiteTopics = {
      keywords: [kw("a", "organic tomato fertilizer brands"), kw("b", "organic tomato fertilizer schedule"), kw("c", "tomato fertilizer schedule calculator")],
      articles: [art("a", "Organic Tomato Fertilizer Brands Compared"), art("b", "When to Feed Tomatoes"), art("c", "A Feeding Calendar Calculator")],
    };
    // Both a and c overlap b (three words of five in common); a and c share two of six.
    expect(duplicateReason({ id: "a", text: "organic tomato fertilizer brands" }, { id: "b", text: "organic tomato fertilizer schedule" })).toBe("similar_words");
    expect(duplicateReason({ id: "c", text: "tomato fertilizer schedule calculator" }, { id: "b", text: "organic tomato fertilizer schedule" })).toBe("similar_words");
    expect(duplicateReason({ id: "a", text: "organic tomato fertilizer brands" }, { id: "c", text: "tomato fertilizer schedule calculator" })).toBeNull();
    const result = plan(topics, { strength: { "a-a": sc(20, 500), "a-b": sc(3, 200), "a-c": sc(10, 400) } });
    expect(result.fixes.map((f) => [f.articleId, f.action, f.keeperArticleId])).toEqual([["a-b", "consolidate", "a-a"]]);
  });

  it("holds a written draft that overlaps the kept article, removes a failed one, and leaves one being written", () => {
    const topics: SiteTopics = {
      keywords: [kw("live", "compost bin"), kw("draft", "compost bins", { status: "queued" }), kw("failed", "best compost bin", { status: "queued" }), kw("writing", "compost bin guide", { status: "queued" })],
      articles: [
        art("live", "Choosing a Compost Bin"),
        art("draft", "Compost Bins Compared", { status: "needs_review", publishedUrl: null }),
        art("failed", "", { status: "failed", publishedUrl: null, title: null }),
        art("writing", "", { status: "generating", publishedUrl: null, title: null }),
      ],
    };
    const result = plan(topics);
    expect(result.fixes.map((f) => [f.articleId, f.action])).toEqual([
      ["a-draft", "hold"],
      ["a-failed", "remove"],
    ]);
  });

  it(`changes at most ${MAX_LIVE_FIXES_PER_DAY} live pages a site a day, counting today's earlier fixes, and says how many wait`, () => {
    const topics: SiteTopics = {
      keywords: [kw("k0", "watering can"), kw("k1", "watering cans"), kw("k2", "best watering can"), kw("k3", "top watering cans")],
      articles: [art("k0", "Watering Cans That Last"), art("k1", "Watering Cans"), art("k2", "Best Watering Can"), art("k3", "Top Watering Cans")],
    };
    const strength = { "a-k0": sc(50, 900) };
    expect(plan(topics, { strength }).fixes).toHaveLength(MAX_LIVE_FIXES_PER_DAY);
    expect(plan(topics, { strength }).deferred).toBe(3 - MAX_LIVE_FIXES_PER_DAY);
    const later = plan(topics, { strength, liveFixesToday: 1 });
    expect([later.fixes.length, later.deferred]).toEqual([1, 2]);
    // An owner who does not pay: no live change at all, every page waits.
    expect(plan(topics, { strength, liveFixesToday: Number.POSITIVE_INFINITY })).toEqual({ fixes: [], deferred: 3 });
  });

  it("leaves a site with no overlap alone, and ignores a topic already folded", () => {
    const topics: SiteTopics = {
      keywords: [kw("k1", "pruning shears"), kw("k2", "lawn edging"), kw("k3", "pruning shear", { status: "merged" })],
      articles: [art("k1", "Pruning Shears"), art("k2", "Lawn Edging"), art("k3", "Pruning Shear Tips")],
    };
    expect(plan(topics)).toEqual({ fixes: [], deferred: 0 });
    expect(countOverlapClusters(topics)).toBe(0);
  });

  it("describes each fix in words, without asking the person to do anything", () => {
    const sentences = [
      fixSentence({ action: "retarget", status: "applied", keyword: "garden hose reels", keeperKeyword: "best garden hose reel", query: "wall mounted hose reel" }),
      fixSentence({ action: "consolidate", status: "queued", keyword: "garden hose reels", keeperKeyword: "best garden hose reel", query: null }),
      fixSentence({ action: "hold", status: "applied", keyword: "compost bins", keeperKeyword: "compost bin", query: null }),
      fixSentence({ action: "remove", status: "applied", keyword: "best compost bin", keeperKeyword: "compost bin", query: null }),
    ];
    for (const sentence of sentences) expect(sentence).not.toMatch(/redirect|you should|please/i);
    expect(sentences[0]).toContain("wall mounted hose reel");
  });
});

describe("distinctQuery", () => {
  it("takes the search with the most impressions that is free, and stops below the minimum", () => {
    const taken = (query: string) => query.includes("taken");
    expect(distinctQuery([q("taken one", 500), q("second free search", 40), q("first free search", 80)], taken)).toBe("first free search");
    expect(distinctQuery([q("rare free search", MIN_RETARGET_IMPRESSIONS - 1)], taken)).toBeNull();
  });
});

describe("one article about to be written or published (articleTopicRefusal)", () => {
  const site = (): SiteTopics => ({
    keywords: [
      kw("pub", "garden kneeler"),
      kw("q1", "garden kneelers", { status: "queued" }),
      kw("q2", "best garden kneeler", { status: "queued" }),
      kw("other", "seed trays", { status: "queued" }),
    ],
    articles: [
      art("pub", "Garden Kneelers Worth Buying"),
      art("q1", "", { status: "queued", publishedUrl: null, title: null, scheduledDate: "2026-12-08" }),
      art("q2", "", { status: "generated", publishedUrl: null, title: null, scheduledDate: "2026-12-07" }),
      art("other", "", { status: "queued", publishedUrl: null, title: null, scheduledDate: "2026-12-06" }),
    ],
  });

  it("refuses a draft or a queued article whose topic a published article covers, and names it", () => {
    expect(articleTopicRefusal(site(), "a-q1")).toMatchObject({ keywordId: "q1", duplicateOf: { keywordId: "pub" } });
    expect(articleTopicRefusal(site(), "a-q2")?.reason).toMatch(/already published/);
    expect(articleTopicRefusal(site(), "a-other")).toBeNull();
  });

  it("never refuses rewriting a live page, unless its topic was folded into another", () => {
    expect(articleTopicRefusal(site(), "a-pub")).toBeNull();
    const folded = site();
    folded.keywords[0] = { ...folded.keywords[0], status: "merged" };
    expect(articleTopicRefusal(folded, "a-pub")?.reason).toMatch(/folded into another article/);
  });

  it("between two drafts, the one written first goes ahead; between two queued, the earlier day", () => {
    const topics: SiteTopics = {
      keywords: [kw("x", "potting bench", { status: "queued" }), kw("y", "potting benches", { status: "queued" }), kw("z", "best potting bench", { status: "queued" })],
      articles: [
        art("x", "", { status: "queued", publishedUrl: null, title: null, scheduledDate: "2026-12-09" }),
        art("y", "", { status: "queued", publishedUrl: null, title: null, scheduledDate: "2026-12-10" }),
        art("z", "Potting Benches", { status: "generated", publishedUrl: null, scheduledDate: "2026-12-12" }),
      ],
    };
    expect(articleTopicRefusal(topics, "a-z")).toBeNull();
    expect(articleTopicRefusal(topics, "a-x")?.duplicateOf.keywordId).toBe("z");
    expect(articleTopicRefusal(topics, "a-y")).not.toBeNull();
  });
});
