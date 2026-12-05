import { describe, expect, it } from "vitest";
import { summarizeOwnPosts } from "@/lib/x-posts/stats";

/** Growth's own posts (lib/x-posts/stats.ts): sums over the measured ones, null (never 0) when none is. */

const NOW = new Date("2026-12-05T12:00:00Z");

describe("summarizeOwnPosts", () => {
  it("says not measured, not 0, when no post has numbers yet", () => {
    const out = summarizeOwnPosts([{ postedAt: "2026-12-04T10:00:00Z", url: "https://x.com/samrivdev/status/1", text: "a", metrics: null }], 7, NOW);
    expect(out).toMatchObject({ posted: 1, measured: 0, views: null, likes: null, best: null });
  });

  it("sums the measured posts, keeps a null X did not return, and counts the period before apart", () => {
    const out = summarizeOwnPosts(
      [
        { postedAt: "2026-12-04T10:00:00Z", url: "https://x.com/samrivdev/status/1", text: "a", metrics: { views: 300, likes: 4, replies: null, reposts: 0 } },
        { postedAt: "2026-12-03T10:00:00Z", url: "https://x.com/samrivdev/status/2", text: "b", metrics: { views: 100, likes: 9, replies: null, reposts: 1 } },
        { postedAt: "2026-11-25T10:00:00Z", url: "https://x.com/samrivdev/status/3", text: "c", metrics: null },
      ],
      7,
      NOW
    );
    expect(out).toMatchObject({ posted: 2, previousPosted: 1, measured: 2, views: 400, likes: 13, replies: null, reposts: 1 });
    expect(out.best?.url).toBe("https://x.com/samrivdev/status/2");
  });
});
