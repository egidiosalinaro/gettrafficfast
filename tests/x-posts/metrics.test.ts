import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock("@/lib/notifications/email", () => ({ operatorEmailAddress: () => null, sendNotificationEmail: vi.fn() }));

import { refreshXOwnPostMetrics } from "@/lib/x-posts/metrics";
import { LedgerFake, fakeXClient, xPost } from "../placements/x-fake";

/**
 * The numbers of the site's own posts (lib/x-posts/metrics.ts): one batched
 * lookup a day for the posts of the last 14 days, nulls where X gave
 * nothing (never 0), nothing asked twice the same day.
 */

const NOW = new Date("2026-12-05T13:20:00.000Z");
const SITE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function posted(id: string, xPostId: string, postedAt: string) {
  return { id, business_id: SITE, status: "posted", x_post_id: xPostId, posted_at: postedAt, metrics_day: null };
}

beforeEach(() => {
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("refreshXOwnPostMetrics", () => {
  it("reads every post of the window once, keeps nulls where X gave nothing, and asks nothing twice a day", async () => {
    const db = new LedgerFake({
      x_post_drafts: [posted("p1", "21", "2026-12-04T10:00:00Z"), posted("p2", "22", "2026-12-01T10:00:00Z"), posted("old", "23", "2026-11-10T10:00:00Z")],
    });
    const { client, lookup } = fakeXClient({
      lookup: (ids) => ({
        posts: [xPost("21", { metrics: { impressions: 640, likes: 7, replies: 1, reposts: 0, quotes: null, bookmarks: 2 } })],
        missingIds: ids.filter((id) => id !== "21"),
        billedPosts: 1,
        costUsd: 0.005,
      }),
    });
    const out = await refreshXOwnPostMetrics({ admin: db as never, client, businessIds: [SITE], now: NOW });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect((lookup.mock.calls[0] as unknown as [string[]])[0].sort()).toEqual(["21", "22"]);
    expect(out).toMatchObject({ asked: 2, returned: 1, missing: 1, stored: 2 });
    const p1 = db.tables.x_post_drafts.find((r) => r.id === "p1");
    const p2 = db.tables.x_post_drafts.find((r) => r.id === "p2");
    expect(p1).toMatchObject({ impressions: 640, likes: 7, quotes: null, metrics_day: "2026-12-05" });
    expect(p2).toMatchObject({ impressions: null, likes: null, metrics_day: "2026-12-05" });

    const again = await refreshXOwnPostMetrics({ admin: db as never, client, businessIds: [SITE], now: new Date("2026-12-05T20:00:00Z") });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(again).toMatchObject({ asked: 0 });
  });

  it("asks nothing without sites", async () => {
    const { client, lookup } = fakeXClient();
    await refreshXOwnPostMetrics({ admin: new LedgerFake({}) as never, client, businessIds: [], now: NOW });
    expect(lookup).not.toHaveBeenCalled();
  });
});
