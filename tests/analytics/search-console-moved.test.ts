import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * The ingest asks whether silent articles moved when Google reports pages it
 * cannot place, and matches the rows again under the new addresses.
 */

const OLD = "https://acme.test/blog/garden-sheds";
const MOVED_TO = "https://acme.test/articles/garden-sheds";

vi.mock("@/lib/providers/analytics/search-console", () => ({
  refreshAccessToken: async () => "access",
  SearchConsoleProvider: class {
    async metrics() {
      return [{ page: MOVED_TO, date: "2026-12-01", impressions: 12, clicks: 1, position: 9 }];
    }
    async queries() {
      return [];
    }
  },
}));

const { ingestSearchConsole } = await import("@/lib/analytics/search-console");

const connection = {
  id: "conn-1",
  userId: "user-1",
  businessId: "biz-1",
  siteUrl: "sc-domain:acme.test",
  refreshToken: "r",
  lastSyncedOn: "2026-12-01",
  pulledAt: null,
};

describe("ingestSearchConsole with pages it cannot match", () => {
  it("asks about the silent articles, then stores the rows under the article", async () => {
    const db = new FakeSupabase({ analytics_connections: [{ id: "conn-1" }] });
    const onUnmatched = vi.fn(async (ids: string[]) => {
      expect(ids).toEqual(["art-1"]);
      return [{ id: "art-1", publishedUrl: MOVED_TO, aliases: [OLD] }];
    });
    const result = await ingestSearchConsole({
      supabase: db as unknown as SupabaseClient,
      connection,
      articles: [{ id: "art-1", publishedUrl: OLD }],
      today: new Date("2026-12-05T07:00:00Z"),
      onUnmatched,
    });
    expect(onUnmatched).toHaveBeenCalledTimes(1);
    expect(result.matched).toBe(1);
    expect(db.tables.content_metrics).toEqual([expect.objectContaining({ article_id: "art-1", impressions: 12 })]);
  });

  it("does not ask when every row already matches", async () => {
    const db = new FakeSupabase({ analytics_connections: [{ id: "conn-1" }] });
    const onUnmatched = vi.fn(async () => null);
    await ingestSearchConsole({
      supabase: db as unknown as SupabaseClient,
      connection,
      articles: [{ id: "art-1", publishedUrl: MOVED_TO }, { id: "art-2", publishedUrl: "https://acme.test/x" }],
      today: new Date("2026-12-05T07:00:00Z"),
      onUnmatched,
    });
    expect(onUnmatched).not.toHaveBeenCalled();
  });
});
