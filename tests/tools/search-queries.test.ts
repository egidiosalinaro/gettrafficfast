import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeSupabase } from "../support/fake-supabase";
import { A, ART_A1, ART_B, B, readSeed } from "./read-support";
import { apiCaller } from "./support";

/**
 * `get_search_queries`, as an API-key caller on site A with the read scope.
 * Pinned: A's snapshot only, never B's; per search with the article it
 * lands on, and per page without articleId; the 28-day window by default,
 * 7 when asked; an article of another site is a 404; not connected and no
 * report yet are states with words, never a list of zero searches; the
 * note says it is Google's data, late, without the searches Google hides.
 */

const m = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => m.db }));

import { runTool } from "@/lib/tools/runner";
import { TOOLS } from "@/lib/tools/registry";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;

const snap = (site: typeof A, days: 7 | 28, page: string, query: string, impressions: number, clicks: number, position: number | null, articleId: string | null = null) => ({
  ...site,
  window_days: days,
  period_start: days === 28 ? "2026-10-10" : "2026-10-31",
  period_end: "2026-11-06",
  page,
  query,
  article_id: articleId,
  impressions,
  clicks,
  ctr: impressions > 0 ? clicks / impressions : null,
  position,
  captured_at: "2026-11-09T07:00:00.000Z",
});

let db: FakeSupabase;
beforeEach(() => {
  db = readSeed();
  db.tables.search_queries = [
    snap(A, 28, "https://acme.test/ai-seo", "ai seo", 300, 12, 7.2, ART_A1),
    snap(A, 28, "https://acme.test/ai-seo", "what is ai seo", 80, 1, 14.5, ART_A1),
    snap(A, 28, "https://acme.test/pricing", "acme pricing", 40, 9, 1.4),
    snap(A, 7, "https://acme.test/ai-seo", "ai seo", 70, 3, 6.9, ART_A1),
    snap(B, 28, "https://bravo.test/x", "bravo secret search", 999, 99, 1, ART_B),
  ];
  m.db = db;
});

const call = (input: unknown = {}) => runTool(apiCaller(db, { scopes: ["read"] }), "get_search_queries", input);

describe("get_search_queries", () => {
  it("is a free read", () => {
    expect(TOOLS.get("get_search_queries")).toMatchObject({ scope: "read", paid: false });
  });

  it("lists the site's searches per page and per article, 28 days by default", async () => {
    const run = await call();
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    const out = run.output as Any;
    expect(out).toMatchObject({ state: "ready", connected: true, days: 28, window: { from: "2026-10-10", to: "2026-11-06" }, matching: 3 });
    expect(out.rows.map((r: Any) => r.query)).toEqual(["ai seo", "what is ai seo", "acme pricing"]);
    expect(out.rows[0]).toMatchObject({ page: "https://acme.test/ai-seo", articleId: ART_A1, articleTitle: "AI SEO, plainly", impressions: 300, clicks: 12, position: 7.2 });
    expect(out.rows[2]).toMatchObject({ articleId: null, articleTitle: null });
    expect(out.pages.map((p: Any) => [p.page, p.queries, p.impressions])).toEqual([
      ["https://acme.test/ai-seo", 2, 380],
      ["https://acme.test/pricing", 1, 40],
    ]);
    expect(out.totals).toMatchObject({ impressions: 420, clicks: 22 });
    expect(out.note).toMatch(/2 to 3 days late/);
    expect(out.note).toMatch(/anonymises/);
    expect(JSON.stringify(out)).not.toContain("bravo");
  });

  it("filters, sorts and reads 7 days when asked", async () => {
    const byClicks = await call({ sort: "clicks", limit: 1 });
    expect(byClicks.ok && (byClicks.output as Any).rows.map((r: Any) => r.query)).toEqual(["ai seo"]);
    const byPosition = await call({ sort: "position" });
    expect(byPosition.ok && (byPosition.output as Any).rows.map((r: Any) => r.query)).toEqual(["acme pricing", "ai seo", "what is ai seo"]);
    const article = await call({ articleId: ART_A1, query: "what" });
    expect(article.ok && (article.output as Any)).toMatchObject({ matching: 1, pages: [], rows: [{ query: "what is ai seo" }] });
    const page = await call({ page: "pricing" });
    expect(page.ok && (page.output as Any).rows.map((r: Any) => r.query)).toEqual(["acme pricing"]);
    const week = await call({ days: 7 });
    expect(week.ok && (week.output as Any)).toMatchObject({ days: 7, window: { from: "2026-10-31" }, rows: [{ query: "ai seo", impressions: 70 }] });
    expect((await call({ days: 14 })).ok).toBe(false);
  });

  it("refuses another site's article", async () => {
    const run = await call({ articleId: ART_B });
    expect(run.ok).toBe(false);
    if (run.ok) return;
    expect(run.status).toBe(404);
  });

  it("says no report yet, not zero searches, before the first snapshot", async () => {
    db.tables.search_queries = db.tables.search_queries.filter((r) => r.business_id !== A.business_id);
    const run = await call();
    expect(run.ok && (run.output as Any)).toMatchObject({ state: "no_snapshot", connected: true, matching: null, totals: null, rows: [], pages: [] });
    expect(run.ok && (run.output as Any).message).toMatch(/next Search Console sync/);
  });

  it("says an article with no listed search in an existing report has none", async () => {
    db.tables.search_queries = db.tables.search_queries.filter((r) => r.article_id !== ART_A1);
    const run = await call({ articleId: ART_A1 });
    expect(run.ok && (run.output as Any)).toMatchObject({ state: "ready", matching: 0, rows: [] });
  });

  it("says Search Console is not connected", async () => {
    db.tables.analytics_connections = [];
    const run = await call();
    expect(run.ok && (run.output as Any)).toMatchObject({ state: "not_connected", connected: false, matching: null, totals: null, rows: [] });
  });
});
