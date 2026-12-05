import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSupabase } from "../support/fake-supabase";
import { SITE_A, USER, apiCaller, businesses, uuid } from "./support";

/**
 * The tools of a published article's versions (lib/tools/article-versions.ts)
 * and generate_article on a published article: the rewrite waits as a new
 * version, the live post is not called; apply_article_revision publishes
 * it, restore_article_version puts an archived one back, both with
 * confirm: true. A fictional garden-tools site.
 */

const state = vi.hoisted(() => ({ db: null as unknown, publish: vi.fn() }));
vi.mock("@/lib/subscription", () => ({ hasActiveSubscription: async () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => state.db }));
vi.mock("@sentry/nextjs", () => ({ captureException: () => {}, captureMessage: () => {} }));
vi.mock("@/lib/content/service", () => ({
  publishArticle: (...args: unknown[]) => state.publish(...args),
  ensureCanonical: vi.fn(),
}));
vi.mock("@/lib/keywords/overlap", () => ({ articleOverlap: async () => null }));

import { runTool } from "@/lib/tools/runner";
import { MCP_INSTRUCTIONS } from "@/lib/tools/mcp";
import { TOOLS } from "@/lib/tools/registry";

const LIVE = uuid("a", 1);
const doc = (title: string) => ({ title, bodyHtml: `<p>${title} text.</p>`, slug: "garden-kneelers", keyword: "garden kneeler", metaDescription: "A description of garden kneelers that is long enough to count here." });

function seed() {
  const db = new FakeSupabase({
    businesses: businesses(),
    subscriptions: [{ user_id: USER, status: "active", current_period_end: "2099-01-01T00:00:00Z" }],
    articles: [
      {
        id: LIVE,
        user_id: USER,
        business_id: SITE_A,
        keyword_id: "k-live",
        status: "published",
        published_url: "https://garden.test/kneelers",
        external_post_id: null,
        canonical: doc("Garden Kneelers Worth Buying"),
        content: "<p>x</p>",
      },
    ],
    integrations: [{ id: "int-a", user_id: USER, business_id: SITE_A, type: "webhook", config: {}, status: "connected", created_at: "2026-10-01T00:00:00Z" }],
    article_versions: [
      { id: uuid("b", 1), article_id: LIVE, user_id: USER, business_id: SITE_A, version: 1, canonical: doc("Garden Kneelers, the First Version"), reason: "edit by the owner: title", created_at: "2026-11-20T00:00:00Z" },
    ],
    article_revisions: [],
    article_events: [],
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
  state.publish.mockReset();
  state.publish.mockResolvedValue({ ok: true, url: "https://garden.test/kneelers", externalId: "1" });
  for (const level of ["info", "warn", "error", "log"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("generate_article on a published article", () => {
  it("opens a revision with the instructions and never calls the site", async () => {
    const db = seed();
    const run = await call(db, "generate_article", { articleId: LIVE, instructions: "Keep the sizing table.", waitSeconds: 0 });
    if (!run.ok) throw new Error(JSON.stringify(run.error));
    expect(run.ok && run.output).toMatchObject({ revision: true, pendingRevision: { status: "writing", instructions: "Keep the sizing table." } });
    expect(db.tables.jobs[0].input).toMatchObject({ revision: true, instructions: "Keep the sizing table." });
    expect(state.publish).not.toHaveBeenCalled();
  });
});

describe("list_article_versions and restore_article_version", () => {
  it("lists the versions and the pending one", async () => {
    const db = seed();
    db.tables.article_revisions.push({ id: "rev-1", article_id: LIVE, user_id: USER, business_id: SITE_A, status: "pending", canonical: doc("Garden Kneelers, Rewritten"), hold_reasons: ["A reason"], created_at: "2026-12-05T09:00:00Z" });
    const run = await call(db, "list_article_versions", { articleId: LIVE });
    if (!run.ok) throw new Error(JSON.stringify(run.error));
    expect(run.ok && run.output).toMatchObject({
      pendingRevision: { id: "rev-1", status: "pending", title: "Garden Kneelers, Rewritten", holdReasons: ["A reason"] },
      versions: [{ version: 1, kind: "edit", title: "Garden Kneelers, the First Version" }],
    });
  });

  it("restores with confirm: true only, the current version archived", async () => {
    const db = seed();
    expect((await call(db, "restore_article_version", { articleId: LIVE, version: 1 })).ok).toBe(false);
    const run = await call(db, "restore_article_version", { articleId: LIVE, version: 1, confirm: true });
    expect(run.ok && run.output).toMatchObject({ restoredVersion: 1, destination: "updated", title: "Garden Kneelers, the First Version" });
    expect(db.tables.article_versions.at(-1)).toMatchObject({ version: 2, reason: "restored version 1 by the owner" });
    expect(state.publish).toHaveBeenCalledTimes(1);
  });

  it("apply_article_revision needs confirm and, for a held version, the acknowledgement", async () => {
    const db = seed();
    db.tables.article_revisions.push({ id: "rev-1", article_id: LIVE, user_id: USER, business_id: SITE_A, status: "pending", canonical: doc("Garden Kneelers, Rewritten"), hold_reasons: ["A reason"], created_at: "2026-12-05T09:00:00Z" });
    const refused = await call(db, "apply_article_revision", { articleId: LIVE, confirm: true });
    expect(refused.ok).toBe(false);
    const applied = await call(db, "apply_article_revision", { articleId: LIVE, confirm: true, acknowledgeQualityIssues: true });
    expect(applied.ok && applied.output).toMatchObject({ revisionId: "rev-1", destination: "updated" });
  });

  it("discard_article_revision throws the version away", async () => {
    const db = seed();
    db.tables.article_revisions.push({ id: "rev-1", article_id: LIVE, user_id: USER, business_id: SITE_A, status: "pending", canonical: doc("x"), hold_reasons: [], created_at: "2026-12-05T09:00:00Z" });
    const run = await call(db, "discard_article_revision", { articleId: LIVE });
    expect(run.ok && run.output).toMatchObject({ discarded: true });
    expect(state.publish).not.toHaveBeenCalled();
  });
});

describe("what an agent is told", () => {
  it("regenerate makes a version to review; paste with update_article, restore with restore_article_version; never edit the site by hand", () => {
    expect(MCP_INSTRUCTIONS).toMatch(/generate_article on a published article never changes the live page/);
    expect(MCP_INSTRUCTIONS).toContain("update_article with bodyMarkdown");
    expect(MCP_INSTRUCTIONS).toContain("restore_article_version");
    expect(MCP_INSTRUCTIONS).toMatch(/Never tell the person to edit their site by hand/);
    expect(TOOLS.get("generate_article")!.description).toMatch(/never touches the live page/);
  });
});
