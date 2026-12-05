import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSupabase } from "../support/fake-supabase";
import type { BlogPostListing } from "@/lib/blog/posts";

/**
 * The guides on the home page and the /blog index: computed from Search
 * Console impressions over 28 days, then the newest; never a list of slugs.
 * A post with no measurement is not ranked as if it had 0. Fictional posts
 * and numbers only.
 */

const m = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => m.db }));

import { GUIDES_COUNT, loadGuideImpressions, loadGuides, selectGuides, windowStart } from "@/lib/blog/guides";

const post = (slug: string, date: string): BlogPostListing => ({ slug, title: slug, excerpt: "", date, lastModified: null });

/** Newest first, as every listing is. */
const POSTS = [
  post("fictional-g", "2026-11-07"),
  post("fictional-f", "2026-11-06"),
  post("fictional-e", "2026-11-05"),
  post("fictional-d", "2026-11-04"),
  post("fictional-c", "2026-11-03"),
  post("fictional-b", "2026-11-02"),
  post("fictional-a", "2026-11-01"),
];

describe("selectGuides", () => {
  it("puts the posts with the most impressions first, then fills with the newest", () => {
    const impressions = new Map([
      ["fictional-a", 40],
      ["fictional-c", 300],
      ["fictional-b", 40],
    ]);
    const { posts, rankedByImpressions } = selectGuides(POSTS, impressions, 5);
    // Ties go to the newer post.
    expect(posts.map((p) => p.slug)).toEqual(["fictional-c", "fictional-b", "fictional-a", "fictional-g", "fictional-f"]);
    expect(rankedByImpressions).toBe(3);
  });

  it("is the newest posts when nothing is measured, and says so", () => {
    const { posts, rankedByImpressions } = selectGuides(POSTS, new Map(), 5);
    expect(posts.map((p) => p.slug)).toEqual(["fictional-g", "fictional-f", "fictional-e", "fictional-d", "fictional-c"]);
    expect(rankedByImpressions).toBe(0);
  });

  it("does not rank a measured zero above an unmeasured post, nor list a post twice", () => {
    const { posts, rankedByImpressions } = selectGuides(POSTS, new Map([["fictional-a", 0]]), 3);
    expect(rankedByImpressions).toBe(0);
    expect(posts.map((p) => p.slug)).toEqual(["fictional-g", "fictional-f", "fictional-e"]);
  });

  it("ignores impressions for a slug that is not published", () => {
    const { posts } = selectGuides(POSTS, new Map([["fictional-gone", 999]]), 2);
    expect(posts.map((p) => p.slug)).toEqual(["fictional-g", "fictional-f"]);
  });

  it("shows five by default, and fewer when the blog has fewer", () => {
    expect(GUIDES_COUNT).toBe(5);
    expect(selectGuides(POSTS.slice(0, 2), new Map()).posts).toHaveLength(2);
  });
});

describe("loadGuideImpressions", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("sums the last 28 days of Search Console rows per post, through the article each was delivered from", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    m.db = new FakeSupabase({
      blog_posts: [
        { slug: "fictional-a", gtf_article_id: "art-a" },
        { slug: "fictional-b", gtf_article_id: "art-b" },
        { slug: "fictional-c", gtf_article_id: null },
      ],
      content_metrics: [
        { article_id: "art-a", source: "search_console", captured_on: "2026-12-01", impressions: 12 },
        { article_id: "art-a", source: "search_console", captured_on: windowStart(now), impressions: 3 },
        // Outside the window, another source, a day without a count, another site's article.
        { article_id: "art-a", source: "search_console", captured_on: "2026-11-01", impressions: 500 },
        { article_id: "art-a", source: "serp", captured_on: "2026-12-01", impressions: 500 },
        { article_id: "art-b", source: "search_console", captured_on: "2026-12-02", impressions: null },
        { article_id: "art-z", source: "search_console", captured_on: "2026-12-02", impressions: 900 },
      ],
    });
    const totals = await loadGuideImpressions(now);
    expect(Object.fromEntries(totals)).toEqual({ "fictional-a": 15 });
    // fictional-b was measured without a count: absent, not 0.
    expect(totals.has("fictional-b")).toBe(false);
  });

  it("falls back to the newest posts when the impressions cannot be read", async () => {
    m.db = {
      from: () => {
        throw new Error("database unavailable");
      },
    } as never;
    const guides = await loadGuides(POSTS, 2);
    expect(guides).toEqual({ posts: POSTS.slice(0, 2), rankedByImpressions: 0 });
  });

  it("starts the window 27 days before today, so it spans 28 days", () => {
    expect(windowStart(new Date("2026-12-05T12:00:00Z"))).toBe("2026-11-08");
  });
});
