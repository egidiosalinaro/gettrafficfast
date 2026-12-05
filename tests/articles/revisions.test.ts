import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * Regenerating a published article (lib/articles/revisions.ts): the rewrite
 * waits as a version for the person, the live page is never touched by
 * itself; "Publish this version", Discard, and the archived versions with
 * Restore. Fictional site ("Fernbrook Garden Supply") and articles.
 */

const mocks = vi.hoisted(() => ({ publishArticle: vi.fn(), articleOverlap: vi.fn() }));
vi.mock("@/lib/content/service", () => ({
  publishArticle: (...args: unknown[]) => mocks.publishArticle(...args),
  ensureCanonical: vi.fn(),
}));
vi.mock("@/lib/keywords/overlap", () => ({
  articleOverlap: (...args: unknown[]) => mocks.articleOverlap(...args),
}));

import { requestArticleGeneration } from "@/lib/articles/generate-now";
import {
  applyRevision,
  discardRevision,
  finishRevision,
  listVersions,
  restoreVersion,
  STOPPED_REASON,
  versionKind,
} from "@/lib/articles/revisions";
import { publishReadyArticles } from "@/lib/articles/publish-ready";

const USER = "user-1";
const SITE = "site-1";
const NOW = new Date("2026-12-05T10:00:00Z");

const doc = (title: string, body: string) => ({
  schemaVersion: 1,
  articleId: "art-1",
  title,
  bodyHtml: body,
  headings: [],
  excerpt: body.replace(/<[^>]+>/g, ""),
  metaDescription: "How to choose a hose reel for a small yard, and what each kind costs to keep.",
  wordCount: 4,
  slug: "best-hose-reel",
  keyword: "best hose reel",
  language: "en",
  scheduledDate: "2026-11-01",
});

const LIVE = doc("Best Hose Reel for Small Yards", "<p>Wall reels save space.</p>");
const REWRITE = doc("Hose Reels for Small Yards, Compared", "<p>Cart reels move with you.</p>");

function seed(over: Record<string, unknown> = {}, extra: Record<string, Record<string, unknown>[]> = {}) {
  return new FakeSupabase({
    articles: [
      {
        id: "art-1",
        user_id: USER,
        business_id: SITE,
        keyword_id: "kw-1",
        status: "published",
        published_url: "https://fernbrook.test/best-hose-reel",
        external_post_id: "42",
        canonical: LIVE,
        content: "<h1>Best Hose Reel for Small Yards</h1><p>Wall reels save space.</p>",
        quality_report: { decision: "publish" },
        scheduled_date: "2026-11-01",
        ...over,
      },
    ],
    integrations: [{ id: "int-1", user_id: USER, business_id: SITE, type: "webhook", config: {}, status: "connected", created_at: "2026-10-01T00:00:00Z" }],
    article_versions: [],
    article_revisions: [],
    article_events: [],
    jobs: [],
    ...extra,
  });
}

const admin = (db: FakeSupabase) => db as unknown as SupabaseClient;
const scope = { userId: USER, businessId: SITE, articleId: "art-1" };

beforeEach(() => {
  mocks.publishArticle.mockReset();
  mocks.publishArticle.mockResolvedValue({ ok: true, url: "https://fernbrook.test/best-hose-reel", externalId: "42" });
  mocks.articleOverlap.mockReset();
  mocks.articleOverlap.mockResolvedValue(null);
});

/** What the production job leaves on the row when it settles a rewrite. */
function rewriteOnRow(db: FakeSupabase, status: string, extra: Record<string, unknown> = {}) {
  Object.assign(db.tables.articles[0], { status, canonical: REWRITE, content: "<h1>Hose Reels</h1>", quality_report: { decision: "publish" }, ...extra });
}

describe("requestArticleGeneration on a published article", () => {
  it("enqueues a revision job with the instructions and opens a revision holding the live document", async () => {
    const db = seed();
    const started = await requestArticleGeneration({ supabase: admin(db), admin: admin(db), ...scope, instructions: "Keep the wall reel section. Remove the price table." });
    expect(started).toMatchObject({ ok: true, alreadyRunning: false, revision: true });
    expect(db.tables.jobs[0].input).toEqual({ articleId: "art-1", revision: true, instructions: "Keep the wall reel section. Remove the price table." });
    expect(db.tables.article_revisions).toEqual([
      expect.objectContaining({ article_id: "art-1", status: "writing", live_canonical: LIVE, instructions: "Keep the wall reel section. Remove the price table." }),
    ]);
  });

  it("refuses instructions over 2,000 characters", async () => {
    const started = await requestArticleGeneration({ supabase: admin(seed()), admin: admin(seed()), ...scope, instructions: "x".repeat(2001) });
    expect(started).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("keeps the old flow for an article not yet published: no revision", async () => {
    const db = seed({ status: "generated", published_url: null });
    const started = await requestArticleGeneration({ supabase: admin(db), admin: admin(db), ...scope });
    expect(started).toMatchObject({ ok: true, revision: false });
    expect(db.tables.jobs[0].input).toEqual({ articleId: "art-1" });
    expect(db.tables.article_revisions).toEqual([]);
  });
});

describe("finishRevision (the job's end)", () => {
  async function opened(db: FakeSupabase) {
    await requestArticleGeneration({ supabase: admin(db), admin: admin(db), ...scope });
    return String(db.tables.jobs[0].id);
  }

  it("moves a passing rewrite to a pending version and puts the live document back, published, delivering nothing", async () => {
    const db = seed();
    const jobId = await opened(db);
    rewriteOnRow(db, "generated");
    expect(await finishRevision(admin(db), { jobId, articleId: "art-1" })).toEqual({ status: "pending" });
    expect(db.tables.article_revisions[0]).toMatchObject({ status: "pending", canonical: REWRITE, hold_reasons: [] });
    expect(db.tables.articles[0]).toMatchObject({ status: "published", canonical: LIVE, quality_report: { decision: "publish" } });
    expect(mocks.publishArticle).not.toHaveBeenCalled();
  });

  it("keeps the reasons of a rewrite the checks held, and says when the job stopped before they ran", async () => {
    const db = seed();
    const jobId = await opened(db);
    rewriteOnRow(db, "failed", { quality_report: { blocking: [{ message: "The article says Fernbrook offers what its sources do not state: SMS" }] } });
    await finishRevision(admin(db), { jobId, articleId: "art-1" });
    expect(db.tables.article_revisions[0].hold_reasons).toEqual(["The article says Fernbrook offers what its sources do not state: SMS"]);

    const db2 = seed();
    const job2 = await opened(db2);
    rewriteOnRow(db2, "generating");
    await finishRevision(admin(db2), { jobId: job2, articleId: "art-1", error: "stopped" });
    expect((db2.tables.article_revisions[0].hold_reasons as string[])[0]).toBe(STOPPED_REASON);
    expect(db2.tables.articles[0].status).toBe("published");
  });

  it("records a failed revision when nothing was written, the live article untouched", async () => {
    const db = seed();
    const jobId = await opened(db);
    db.tables.articles[0].status = "generating";
    expect(await finishRevision(admin(db), { jobId, articleId: "art-1", error: "Something went wrong." })).toEqual({ status: "failed" });
    expect(db.tables.article_revisions[0]).toMatchObject({ status: "failed", error: "Something went wrong." });
    expect(db.tables.articles[0]).toMatchObject({ status: "published", canonical: LIVE });
  });

  it("is a no-op for a job with no open revision", async () => {
    expect(await finishRevision(admin(seed()), { jobId: "job-x", articleId: "art-1" })).toBeNull();
  });
});

describe("the automatic publishing never delivers an article being revised", () => {
  it("skips it while its revision is being written", async () => {
    const db = seed({ status: "generated" }, { article_revisions: [{ id: "rev-1", article_id: "art-1", user_id: USER, status: "writing" }] });
    const result = await publishReadyArticles(admin(db), { runId: "run-1", today: "2026-12-05", limit: 5 });
    expect(result.counts).toMatchObject({ published: 0, still_producing: 1 });
    expect(mocks.publishArticle).not.toHaveBeenCalled();
  });
});

describe("applyRevision and discardRevision", () => {
  const pending = (over: Record<string, unknown> = {}) => ({
    id: "rev-1",
    article_id: "art-1",
    user_id: USER,
    business_id: SITE,
    status: "pending",
    canonical: REWRITE,
    content: "<h1>Hose Reels</h1>",
    quality_report: { decision: "publish", issues: [] },
    hold_reasons: [],
    created_at: "2026-12-05T09:00:00Z",
    ...over,
  });

  it("publishes the new version through the shared path: the live one archived, the post updated", async () => {
    const db = seed({}, { article_revisions: [pending()] });
    const result = await applyRevision({ admin: admin(db), ...scope, now: NOW });
    expect(result).toMatchObject({ ok: true, destination: "updated", title: REWRITE.title, revisionId: "rev-1" });
    expect(db.tables.article_versions[0]).toMatchObject({ article_id: "art-1", version: 1, canonical: LIVE, reason: "regenerated version published by the owner" });
    expect(db.tables.articles[0]).toMatchObject({ quality_report: { decision: "publish", issues: [] } });
    expect((db.tables.articles[0].canonical as { title: string }).title).toBe(REWRITE.title);
    expect(db.tables.article_revisions[0].status).toBe("published");
    expect(mocks.publishArticle).toHaveBeenCalledWith(expect.objectContaining({ externalPostId: "42" }));
  });

  it("asks for the checks to be acknowledged on a held version", async () => {
    const db = seed({}, { article_revisions: [pending({ hold_reasons: ["The article names a company found in no source: Quillstone"] })] });
    const refused = await applyRevision({ admin: admin(db), ...scope });
    expect(refused).toMatchObject({ ok: false, code: "acknowledge_required" });
    expect(mocks.publishArticle).not.toHaveBeenCalled();
    const applied = await applyRevision({ admin: admin(db), ...scope, acknowledgeQualityIssues: true });
    expect(applied).toMatchObject({ ok: true });
  });

  it("refuses with nothing waiting, or while it is still being written", async () => {
    expect(await applyRevision({ admin: admin(seed()), ...scope })).toMatchObject({ ok: false, code: "invalid_state" });
    const writing = seed({}, { article_revisions: [pending({ status: "writing" })] });
    expect(await applyRevision({ admin: admin(writing), ...scope })).toMatchObject({ ok: false, code: "invalid_state" });
  });

  it("discards without touching the article", async () => {
    const db = seed({}, { article_revisions: [pending()] });
    expect(await discardRevision({ admin: admin(db), ...scope })).toEqual({ ok: true, revisionId: "rev-1" });
    expect(db.tables.article_revisions[0].status).toBe("discarded");
    expect(db.tables.articles[0].canonical).toEqual(LIVE);
  });
});

describe("versions", () => {
  const versions = [
    { id: "v-1", article_id: "art-1", user_id: USER, business_id: SITE, version: 1, canonical: doc("First headline", "<p>First text.</p>"), reason: "edit by the owner: title", created_at: "2026-11-20T00:00:00Z" },
    { id: "v-2", article_id: "art-1", user_id: USER, business_id: SITE, version: 2, canonical: doc("Second headline", "<p>Second text.</p>"), reason: "push: link to art-9", created_at: "2026-11-25T00:00:00Z" },
  ];

  it("lists them newest first, with the kind of change that replaced each", async () => {
    const list = await listVersions({ admin: admin(seed({}, { article_versions: versions })), ...scope });
    expect(list?.map((v) => [v.version, v.kind, v.title])).toEqual([
      [2, "push", "Second headline"],
      [1, "edit", "First headline"],
    ]);
  });

  it("restores one through the shared path, archiving the current one, keeping the address", async () => {
    const db = seed({}, { article_versions: versions.map((v) => ({ ...v })) });
    const result = await restoreVersion({ admin: admin(db), ...scope, version: 1, now: NOW });
    expect(result).toMatchObject({ ok: true, restoredVersion: 1, destination: "updated", title: "First headline" });
    expect(db.tables.article_versions.at(-1)).toMatchObject({ version: 3, canonical: LIVE, reason: "restored version 1 by the owner" });
    expect(db.tables.articles[0].canonical).toMatchObject({ title: "First headline", slug: "best-hose-reel", dateModified: NOW.toISOString() });
  });

  it("answers not found for a version the article does not have", async () => {
    expect(await restoreVersion({ admin: admin(seed()), ...scope, version: 7 })).toMatchObject({ ok: false, code: "not_found" });
  });

  it("reads the kind from the recorded reason", () => {
    expect(versionKind("overlap: merged into a")).toBe("overlap_fix");
    expect(versionKind("regenerated version published by the owner")).toBe("regenerate");
    expect(versionKind("body pasted by the owner: body")).toBe("edit");
    expect(versionKind("restored version 2 by the owner")).toBe("restore");
    expect(versionKind(null)).toBe("other");
  });
});

describe("updateLiveArticle with the fact gate (the automatic updates)", () => {
  it("refuses a change that adds a claim the business never made, storing and delivering nothing", async () => {
    const { updateLiveArticle } = await import("@/lib/articles/live-update");
    const db = seed();
    const row = { id: "art-1", user_id: USER, business_id: SITE, keyword_id: "kw-1", status: "published", published_url: "https://fernbrook.test/best-hose-reel", external_post_id: "42", canonical: LIVE };
    const next = { ...LIVE, bodyHtml: `${LIVE.bodyHtml}<p>Fernbrook also offers WhatsApp support.</p>` };
    const gate = { businessName: "Fernbrook", facts: "We sell hose reels.", profile: "Garden supply" };
    const outcome = await updateLiveArticle(admin(db), { row, next, integration: null, reason: "push: link", gate });
    expect(outcome).toMatchObject({ stored: false, delivered: false, heldByFactGate: true });
    expect(outcome.error).toMatch(/WhatsApp/);
    expect(db.tables.article_versions).toEqual([]);
    expect(db.tables.articles[0].canonical).toEqual(LIVE);

    const fine = await updateLiveArticle(admin(db), { row, next: { ...LIVE, bodyHtml: `${LIVE.bodyHtml}<p>Read the reel guide.</p>` }, integration: null, reason: "push: link", gate });
    expect(fine).toMatchObject({ stored: true });
  });
});

describe("the production job's end hands a published article's rewrite to the person", () => {
  it("onFailure puts the live document back and keeps the draft as a held version, with no failure email", async () => {
    const { produceArticleWorkflow } = await import("@/lib/jobs/workflows/produce-article");
    const db = seed();
    await requestArticleGeneration({ supabase: admin(db), admin: admin(db), ...scope });
    const job = db.tables.jobs[0];
    rewriteOnRow(db, "generating");
    await produceArticleWorkflow.onFailure!({
      job: { id: String(job.id), user_id: USER, article_id: "art-1", type: "produce-article", input: job.input as Record<string, unknown>, status: "failed", current_step: "enrich", attempts: 3, max_attempts: 3, last_error: null },
      supabase: admin(db),
      error: "enrich failed",
      outputs: { validate: { canonical: REWRITE, issues: [] } },
    });
    expect(db.tables.articles[0]).toMatchObject({ status: "published", canonical: LIVE });
    expect(db.tables.article_revisions[0]).toMatchObject({ status: "pending", canonical: REWRITE });
    expect(mocks.publishArticle).not.toHaveBeenCalled();
  });

  it("the last step does the same when the job completes", async () => {
    const { produceArticleWorkflow } = await import("@/lib/jobs/workflows/produce-article");
    const db = seed();
    await requestArticleGeneration({ supabase: admin(db), admin: admin(db), ...scope });
    const job = db.tables.jobs[0];
    rewriteOnRow(db, "generated");
    const step = produceArticleWorkflow.steps.find((s) => s.name === "revision")!;
    const out = await step.run({ job: { id: String(job.id) } as never, supabase: admin(db), input: job.input as Record<string, unknown>, outputs: {} });
    expect(out).toEqual({ status: "pending" });
    expect(db.tables.articles[0]).toMatchObject({ status: "published", canonical: LIVE });
  });
});
