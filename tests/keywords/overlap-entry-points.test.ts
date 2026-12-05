import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";
import { SITE_A, USER, apiCaller, businesses, uuid } from "../tools/support";

/**
 * Overlap must not happen at all (the owner, 2026-12-05): every way an
 * article gets written or published asks the one rule
 * (`articleTopicRefusal`, lib/keywords/overlap.ts) and refuses a topic a
 * published or written article already covers: generate_article and
 * Regenerate, retry_article, publish_article, the automatic publication of
 * a written draft, and the daily generation run (which takes the duplicate
 * off the calendar before paying for it). Adding and scheduling already ask
 * it (tests/keywords/overlap.test.ts, tests/calendar/overlap.test.ts). A
 * fictional garden-tools site.
 */

const state = vi.hoisted(() => ({ db: null as unknown, enqueued: [] as string[], publish: vi.fn(), runJobNow: vi.fn() }));
vi.mock("@/lib/subscription", () => ({ hasActiveSubscription: async () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => state.db }));
vi.mock("@sentry/nextjs", () => ({ captureException: () => {}, captureMessage: () => {} }));
vi.mock("@/lib/jobs/worker", () => ({
  runJobNow: (...args: unknown[]) => state.runJobNow(...args),
  tick: async () => ({ claimed: 0, outcomes: { completed: 0, failed: 0, retrying: 0, yielded: 0 }, paused: 0, pausedUntil: null }),
}));
vi.mock("@/lib/content/service", () => ({
  publishArticle: (...args: unknown[]) => state.publish(...args),
  ensureCanonical: async () => ({ article: { title: "x", bodyHtml: "<p>x</p>" }, decision: "publish", issues: [] }),
}));

import { runTool } from "@/lib/tools/runner";
import { publishReadyArticles } from "@/lib/articles/publish-ready";
import { GET as generateArticles } from "@/app/api/cron/generate-articles/route";

const LIVE = uuid("a", 1);
const DUP_DRAFT = uuid("a", 2);
const DUP_FAILED = uuid("a", 3);
const DUP_DUE = uuid("a", 4);
const FINE = uuid("a", 5);
const today = new Date().toISOString().slice(0, 10);

const kw = (id: string, keyword: string, status: string, articleId: string | null) => ({ id, user_id: USER, business_id: SITE_A, keyword, status, article_id: articleId });
const art = (id: string, keywordId: string, status: string, over: Record<string, unknown> = {}) => ({
  id,
  user_id: USER,
  business_id: SITE_A,
  keyword_id: keywordId,
  status,
  title: null,
  published_url: null,
  scheduled_date: today,
  created_at: "2026-11-01T00:00:00Z",
  attempt_count: 0,
  content: "<p>x</p>",
  canonical: { title: "x", bodyHtml: "<p>x</p>" },
  keywords: { keyword: "x" },
  ...over,
});

function seed() {
  const db = new FakeSupabase({
    businesses: businesses(),
    subscriptions: [{ user_id: USER, status: "active", current_period_end: "2099-01-01T00:00:00Z" }],
    keywords: [
      kw("k-live", "garden kneeler", "published", LIVE),
      kw("k-draft", "garden kneelers", "queued", DUP_DRAFT),
      kw("k-failed", "best garden kneeler", "queued", DUP_FAILED),
      kw("k-due", "top garden kneelers", "queued", DUP_DUE),
      kw("k-fine", "seed trays", "queued", FINE),
    ],
    articles: [
      art(LIVE, "k-live", "published", { title: "Garden Kneelers Worth Buying", published_url: "https://garden.test/kneelers", scheduled_date: "2026-10-01" }),
      art(DUP_DRAFT, "k-draft", "generated"),
      art(DUP_FAILED, "k-failed", "failed"),
      art(DUP_DUE, "k-due", "queued"),
      art(FINE, "k-fine", "queued"),
    ],
    integrations: [{ id: "int-a", user_id: USER, business_id: SITE_A, type: "webhook", config: {}, status: "connected", created_at: "2026-10-01T00:00:00Z" }],
    serp_snapshots: [],
    jobs: [],
    agent_runs: [],
    tool_calls: [],
    account_limits: [],
  });
  state.db = db;
  return db;
}

const call = (db: FakeSupabase, name: string, input: unknown) => runTool(apiCaller(db, { scopes: ["read", "write"] }), name, input);

beforeEach(() => {
  state.enqueued = [];
  state.publish.mockReset();
  state.publish.mockResolvedValue({ ok: true, url: "https://garden.test/x", externalId: "1" });
  state.runJobNow.mockReset();
  state.runJobNow.mockResolvedValue("yielded");
  vi.stubEnv("CRON_SECRET", "cron-test");
  for (const level of ["info", "warn", "error", "log"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("every entry point refuses an overlapping topic", () => {
  it("generate_article: no job for a draft whose topic is already published, with which article in words", async () => {
    const db = seed();
    const run = await call(db, "generate_article", { articleId: DUP_DRAFT, waitSeconds: 0 });
    expect(run.ok).toBe(false);
    if (run.ok) return;
    expect(run.error).toMatchObject({ code: "invalid_state" });
    expect(run.error.message).toContain('overlaps "garden kneeler", which is already published');
    expect(run.error.hint).toMatch(/resolves overlaps on its own/);
    expect(db.tables.jobs).toHaveLength(0);
  });

  it("retry_article: a failed duplicate stays failed", async () => {
    const db = seed();
    const run = await call(db, "retry_article", { articleId: DUP_FAILED });
    expect(run.ok).toBe(false);
    expect(db.tables.articles.find((a) => a.id === DUP_FAILED)).toMatchObject({ status: "failed" });
  });

  it("publish_article: a written duplicate is not put on the site, even with the checks acknowledged", async () => {
    const db = seed();
    const run = await call(db, "publish_article", { articleId: DUP_DRAFT, confirm: true, acknowledgeQualityIssues: true });
    expect(run.ok).toBe(false);
    expect(state.publish).not.toHaveBeenCalled();
  });

  it("the automatic publication holds a written duplicate in needs_review, with the reason", async () => {
    const db = seed();
    const { counts } = await publishReadyArticles(db as unknown as SupabaseClient, { runId: "run-1", today, limit: 10 });
    expect(counts).toMatchObject({ published: 0, needs_review: 1 });
    expect(db.tables.articles.find((a) => a.id === DUP_DRAFT)).toMatchObject({ status: "needs_review", last_error: expect.stringContaining("garden kneeler") });
    expect(state.publish).not.toHaveBeenCalled();
  });

  it("the generation run takes a due duplicate off the calendar before paying for it, and writes the rest", async () => {
    const db = seed();
    const request = new Request("https://gettrafficfa.st/api/cron/generate-articles", { headers: { authorization: "Bearer cron-test" } });
    const body = await (await generateArticles(request as unknown as Parameters<typeof generateArticles>[0])).json();
    expect(body.generation).toMatchObject({ enqueued: 1, unscheduledOverlapping: 1 });
    expect(db.tables.articles.find((a) => a.id === DUP_DUE)).toBeUndefined();
    expect(db.tables.keywords.find((k) => k.id === "k-due")).toMatchObject({ status: "merged", article_id: null });
    expect(db.tables.jobs.map((j) => j.article_id)).toEqual([FINE]);
  });
});

describe("update_article", () => {
  it("needs confirm: true, the person's yes to changing the live site", async () => {
    const db = seed();
    const run = await call(db, "update_article", { articleId: LIVE, title: "Garden Kneelers for Bad Knees" });
    expect(run.ok).toBe(false);
    expect(state.publish).not.toHaveBeenCalled();
  });

  it("changes the live article's title and updates the post, answering where the change went", async () => {
    const db = seed();
    db.tables.articles[0].canonical = { title: "Garden Kneelers Worth Buying", bodyHtml: "<p>x</p>", metaDescription: "A description of garden kneelers that is long enough to count here." };
    const run = await call(db, "update_article", { articleId: LIVE, title: "Garden Kneelers for Bad Knees", confirm: true });
    expect(run.ok && run.output).toMatchObject({ articleId: LIVE, changed: ["title"], destination: "updated", destinationType: "webhook" });
    expect(state.publish).toHaveBeenCalledTimes(1);
  });
});
