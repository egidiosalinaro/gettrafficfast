import { describe, expect, it } from "vitest";
import { VIDEO_BACKFILL_DAILY_ARTICLES, videoBackfillOrder } from "@/lib/media/video-backfill";

const NOW = new Date("2026-12-17T11:10:00.000Z");
const SITE = "site-1";
const V = [{ videoId: "abcdefghijk" }];

function row(id: string, over: Partial<{ business_id: string | null; published_at: string; video_checked_at: string | null; videos: unknown }> = {}) {
  return { id, business_id: SITE, published_at: "2026-12-01T00:00:00Z", video_checked_at: null, videos: [], ...over };
}

describe("videoBackfillOrder", () => {
  it("re-judges the videos chosen by the old rule first, then the newest articles without one", () => {
    const order = videoBackfillOrder(
      [
        row("old-none", { published_at: "2026-10-01T00:00:00Z" }),
        row("new-none", { published_at: "2026-12-10T00:00:00Z" }),
        row("with-video", { published_at: "2026-09-01T00:00:00Z", videos: V }),
      ],
      new Set([SITE]),
      NOW
    );
    expect(order.map((p) => p.id)).toEqual(["with-video", "new-none", "old-none"]);
  });

  it("skips sites with videos off, a video already checked, and a recent check that found none", () => {
    const order = videoBackfillOrder(
      [
        row("off", { business_id: "site-2" }),
        row("checked-with-video", { videos: V, video_checked_at: "2026-12-16T00:00:00Z" }),
        row("checked-recently", { video_checked_at: "2026-12-01T00:00:00Z" }),
        row("checked-long-ago", { video_checked_at: "2026-10-01T00:00:00Z" }),
      ],
      new Set([SITE]),
      NOW
    );
    expect(order.map((p) => p.id)).toEqual(["checked-long-ago"]);
  });

  it("takes at most the daily cap for the whole platform", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(`a${i}`));
    expect(videoBackfillOrder(rows, new Set([SITE]), NOW)).toHaveLength(VIDEO_BACKFILL_DAILY_ARTICLES);
  });
});

describe("isShort", () => {
  it("knows a YouTube Short by its #shorts tag, in the title or the description", async () => {
    const { isShort } = await import("@/lib/media/find-video");
    expect(isShort({ title: "A team with no employees #shorts #ai", description: "" })).toBe(true);
    expect(isShort({ title: "Win-back emails", description: "Clip #Shorts" })).toBe(true);
    expect(isShort({ title: "What is churn? (How to fix it)", description: "A full walkthrough" })).toBe(false);
  });
});
