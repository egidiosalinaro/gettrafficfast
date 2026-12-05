import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CANONICAL_SCHEMA_VERSION, type CanonicalArticle } from "@/lib/content/types";
import type { JobRow, StepContext } from "@/lib/jobs/types";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * One overlap fix on a live page, as a job (docs/LIFECYCLE.md "Overlapping
 * articles"): a retarget rewrites the weaker page's headline, search title
 * and description around a search it already gets, checks them, delivers
 * them through the one update path and moves the page's topic to that
 * search; a consolidation adds one link to the kept article near the top
 * and folds the topic. Never an unpublish, a delete or a redirect. A
 * fictional garden-tools site.
 */

const mocks = vi.hoisted(() => ({ publish: vi.fn(), runAgent: vi.fn() }));
vi.mock("@/lib/content/service", () => ({ publishArticle: (...args: unknown[]) => mocks.publish(...args) }));
vi.mock("@/lib/agents/runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents/runner")>()),
  runAgent: (...args: unknown[]) => mocks.runAgent(...args),
}));

import { FIX_OVERLAP, fixOverlapWorkflow } from "@/lib/jobs/workflows/fix-overlap";
import { isLlmBoundJob, isPaidJob } from "@/lib/jobs/registry";

const USER = "user-1";
const SITE = "site-1";
const QUERY = "wall mounted hose reel";

const doc = (id: string, title: string, over: Partial<CanonicalArticle> = {}): CanonicalArticle => ({
  schemaVersion: CANONICAL_SCHEMA_VERSION,
  articleId: id,
  title,
  bodyHtml: "<p><strong>The short version:</strong> A wall mounted hose reel keeps a small yard tidy.</p><h2>Fitting</h2><p>Two screws and a bracket.</p>",
  headings: [],
  excerpt: "",
  metaDescription: "An old description of hose reels for small gardens and how to pick one.",
  wordCount: 100,
  slug: id,
  keyword: "garden hose reels",
  language: "en",
  scheduledDate: "2026-09-01",
  ...over,
});

let db: FakeSupabase;

function seed(fix: Record<string, unknown>, integration: Record<string, unknown> | null = { type: "webhook" }) {
  db = new FakeSupabase({
    articles: [
      { id: "weak", user_id: USER, business_id: SITE, keyword_id: "kw-weak", status: "published", published_url: "https://garden.test/reels", external_post_id: "7", canonical: doc("weak", "Garden Hose Reels: A Buyer's Guide") },
      { id: "kept", user_id: USER, business_id: SITE, keyword_id: "kw-kept", status: "published", published_url: "https://garden.test/best-reel", external_post_id: "8", canonical: doc("kept", "The Best Garden Hose Reel") },
    ],
    keywords: [
      { id: "kw-weak", user_id: USER, business_id: SITE, keyword: "garden hose reels", status: "published", article_id: "weak" },
      { id: "kw-kept", user_id: USER, business_id: SITE, keyword: "best garden hose reel", status: "published", article_id: "kept" },
    ],
    overlap_fixes: [
      { id: "fix-1", user_id: USER, business_id: SITE, article_id: "weak", keyword_id: "kw-weak", keeper_article_id: "kept", keyword: "garden hose reels", keeper_keyword: "best garden hose reel", status: "queued", query: null, ...fix },
    ],
    integrations: integration ? [{ id: "int-1", user_id: USER, business_id: SITE, status: "connected", config: {}, created_at: "2026-10-01T00:00:00Z", ...integration }] : [],
    article_versions: [],
    agent_runs: [],
    jobs: [],
  });
}

const job: JobRow = {
  id: "job-1",
  user_id: USER,
  article_id: "weak",
  type: FIX_OVERLAP,
  input: { fixId: "fix-1" },
  status: "running",
  current_step: null,
  attempts: 1,
  max_attempts: 2,
  last_error: null,
};

async function runJob() {
  const base = { job, supabase: db as unknown as SupabaseClient, input: job.input };
  const outputs: Record<string, unknown> = {};
  for (const step of fixOverlapWorkflow.steps) {
    outputs[step.name] = await step.run({ ...base, outputs: { ...outputs } } as StepContext);
  }
  return outputs;
}

const fix = () => db.tables.overlap_fixes[0];
const weak = () => db.tables.articles.find((a) => a.id === "weak") as { canonical: CanonicalArticle; keyword_id: string; status: string; published_url: string };
const keyword = (text: string) => db.tables.keywords.find((k) => k.keyword === text);

beforeEach(() => {
  mocks.publish.mockReset();
  mocks.publish.mockResolvedValue({ ok: true, url: "https://garden.test/reels", externalId: "7" });
  mocks.runAgent.mockReset();
  mocks.runAgent.mockResolvedValue({
    title: "Wall Mounted Hose Reel: Fitting One in a Small Yard",
    metaTitle: "Wall mounted hose reel: fitting one in a small yard",
    metaDescription: "How to fit a wall mounted hose reel in a small yard: the bracket, the screws and where it goes.",
  });
});

it("is a paid, LLM-bound job the worker runs only for an owner who pays", () => {
  expect(isLlmBoundJob(FIX_OVERLAP)).toBe(true);
  expect(isPaidJob(FIX_OVERLAP)).toBe(true);
});

describe("retarget", () => {
  it("rewrites the headline, search title and description around the search, delivers them, and moves the page's topic", async () => {
    seed({ action: "retarget", query: QUERY });
    await runJob();
    expect(mocks.runAgent).toHaveBeenCalledTimes(1);
    expect(weak().canonical).toMatchObject({ title: "Wall Mounted Hose Reel: Fitting One in a Small Yard", keyword: QUERY, slug: "weak" });
    expect(weak().status).toBe("published");
    expect(db.tables.article_versions).toHaveLength(1);
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    const adopted = keyword(QUERY);
    expect(adopted).toMatchObject({ status: "published", article_id: "weak" });
    expect(weak().keyword_id).toBe(adopted!.id);
    expect(keyword("garden hose reels")).toMatchObject({ status: "merged", article_id: null });
    expect(fix()).toMatchObject({ status: "applied", old_title: "Garden Hose Reels: A Buyer's Guide", new_title: "Wall Mounted Hose Reel: Fitting One in a Small Yard", destination: "webhook" });
  });

  it("fails, changing nothing, when the headline misses the search or claims the kept article's topic again", async () => {
    seed({ action: "retarget", query: QUERY });
    mocks.runAgent.mockResolvedValue({ title: "Garden Hose Reels Revisited", metaTitle: null, metaDescription: null });
    await runJob();
    expect(fix()).toMatchObject({ status: "failed" });
    expect(weak().canonical.title).toBe("Garden Hose Reels: A Buyer's Guide");
    expect(mocks.publish).not.toHaveBeenCalled();

    seed({ action: "retarget", query: QUERY });
    mocks.runAgent.mockResolvedValue({ title: "Wall Mounted Hose Reel or the Best Garden Hose Reel", metaTitle: null, metaDescription: null });
    await runJob();
    expect(fix()).toMatchObject({ status: "failed", detail: "The new headline still covers the kept article's topic." });
  });

  it("keeps the change stored when the site has no destination, and says so", async () => {
    seed({ action: "retarget", query: QUERY }, null);
    await runJob();
    expect(weak().canonical.title).toBe("Wall Mounted Hose Reel: Fitting One in a Small Yard");
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(fix()).toMatchObject({ status: "stored", detail: expect.stringContaining("no destination") });
  });
});

describe("consolidate", () => {
  it("adds one link to the kept article near the top, folds the topic, and never unpublishes the page", async () => {
    seed({ action: "consolidate" });
    await runJob();
    expect(mocks.runAgent).not.toHaveBeenCalled();
    expect(weak().canonical.bodyHtml).toContain('<a href="https://garden.test/best-reel">The Best Garden Hose Reel</a>');
    expect(weak().canonical.bodyHtml.indexOf("best-reel")).toBeLessThan(weak().canonical.bodyHtml.indexOf("<h2>"));
    expect(weak()).toMatchObject({ status: "published", published_url: "https://garden.test/reels" });
    expect(keyword("garden hose reels")).toMatchObject({ status: "merged", article_id: "weak" });
    expect(mocks.publish).toHaveBeenCalledWith(expect.objectContaining({ articleId: "weak", externalPostId: "7" }));
    expect(fix()).toMatchObject({ status: "applied", keeper_article_id: "kept" });
  });

  it("says the site refused the update, with the change kept", async () => {
    seed({ action: "consolidate" });
    mocks.publish.mockResolvedValue({ ok: false, error: "webhook answered 503" });
    await runJob();
    expect(fix()).toMatchObject({ status: "stored", detail: expect.stringContaining("webhook answered 503") });
  });

  it("is skipped when the kept article is no longer live", async () => {
    seed({ action: "consolidate" });
    db.tables.articles.find((a) => a.id === "kept")!.status = "queued";
    await runJob();
    expect(fix()).toMatchObject({ status: "skipped" });
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});
