import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";
import { loadRankHistory } from "@/lib/lifecycle/rank";

/** The rank history decay is judged on: the newest measurements, not the first ones ever taken. */

const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
const db = new FakeSupabase({
  content_metrics: Array.from({ length: 100 }, (_, n) => ({ id: `m-${n}`, article_id: "a", captured_on: day(n), position: n === 99 ? null : n + 1 })),
}) as unknown as SupabaseClient;

describe("loadRankHistory", () => {
  it("reads the newest 60 measurements, oldest first", async () => {
    const points = await loadRankHistory({ supabase: db, articleId: "a" });
    expect(points).toHaveLength(60);
    expect(points[0]).toEqual({ capturedOn: day(40), position: 41 });
    expect(points[59]).toEqual({ capturedOn: day(99), position: null });
  });

  it("honours a smaller limit", async () => {
    const points = await loadRankHistory({ supabase: db, articleId: "a", limit: 2 });
    expect(points.map((p) => p.capturedOn)).toEqual([day(98), day(99)]);
  });
});
