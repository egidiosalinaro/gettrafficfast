import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock("@/lib/notifications/email", () => ({ operatorEmailAddress: () => null, sendNotificationEmail: vi.fn() }));
vi.mock("@/lib/subscription", () => ({ hasActiveSubscription: async () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db }));

import { runTool } from "@/lib/tools/runner";
import { X_POSTING_TABLE, saveXConnection } from "@/lib/integrations/x-posting";
import { X_POST_USD_PER_LINK_POST, X_POST_USD_PER_POST } from "@/lib/providers/x/post";
import { LedgerFake } from "../placements/x-fake";
import type { FakeSupabase } from "../support/fake-supabase";
import { SITE_A, SITE_B, USER, apiCaller, businesses, uuid } from "./support";

/**
 * The site's own X post drafts as tools (lib/tools/x-post-drafts.ts and
 * post_on_x with postDraftId): listed, edited, skipped, and posted only on
 * the person's yes (publish scope, confirm: true), once, with the link
 * recorded and the post billed in the platform's X ledger at the configured
 * unit price (a link post at its own). Expired and other sites' drafts are
 * refused. X is a stubbed fetch; fictional accounts and sites.
 */

const FACT = uuid("e", 1);
const ARTICLE = uuid("e", 2);
const OLD = uuid("e", 3);
const OTHER_SITE = uuid("e", 4);
const LINK = "https://postwren.example/blog/release-notes";
const NOW = Date.now();

function draft(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    user_id: USER,
    business_id: SITE_A,
    for_day: new Date(NOW).toISOString().slice(0, 10),
    slot: 0,
    kind: "fact",
    source_key: `fact:facts:${id}`,
    sources: [{ id: "s1", type: "article_facts", label: "Facts for articles", text: "Postwren sends 2 digests a week.", url: null }],
    claims: [{ claim: "2 digests a week", source: "s1" }],
    body: "Postwren sends 2 digests a week, so nobody reads a changelog alone.",
    link_url: null,
    audit: { status: "passed", checks: [] },
    status: "ready",
    note: null,
    expires_at: new Date(NOW + 40 * 3_600_000).toISOString(),
    created_at: new Date(NOW - 3_600_000).toISOString(),
    ...over,
  };
}

async function seed() {
  const db = new LedgerFake({
    businesses: businesses(),
    subscriptions: [{ user_id: USER, status: "active", current_period_end: null }],
    x_post_drafts: [
      draft(FACT),
      draft(ARTICLE, { kind: "article", source_key: `article:a1`, body: `Lead release notes with what changed for the reader.\n\n${LINK}`, link_url: LINK, slot: 1 }),
      draft(OLD, { expires_at: new Date(NOW - 3_600_000).toISOString(), slot: 2 }),
      draft(OTHER_SITE, { business_id: SITE_B }),
    ],
    jobs: [],
    aeo_queries: [],
    placement_targets: [],
    placements: [],
    [X_POSTING_TABLE]: [],
  });
  await saveXConnection({
    admin: db as never,
    userId: USER,
    businessId: SITE_A,
    me: { id: "1001", username: "samrivdev" },
    tokens: { accessToken: "at-a", refreshToken: "rt-a", expiresAt: new Date(NOW + 7_200_000), scopes: [] },
  });
  mocks.db = db;
  return db;
}

const caller = (db: LedgerFake, scopes: Array<"read" | "write" | "spend" | "publish"> = ["read", "write", "publish"]) =>
  apiCaller(db as unknown as FakeSupabase, { scopes });
const row = (db: LedgerFake, id: string) => db.tables.x_post_drafts.find((r) => r.id === id)!;

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("INTEGRATIONS_ENCRYPTION_KEY", "ab".repeat(32));
  vi.stubEnv("X_OAUTH_CLIENT_ID", "test-client-id");
  vi.stubEnv("X_OAUTH_CLIENT_SECRET", "test-client-secret");
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { id: "1870000000000000001", text: "ok" } }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("list_x_post_drafts", () => {
  it("lists this site's drafts, an expired one as expired, and only the waiting ones on request", async () => {
    const db = await seed();
    const all = await runTool(caller(db), "list_x_post_drafts", {});
    expect(all.ok).toBe(true);
    const drafts = (all as unknown as { output: { drafts: Array<{ id: string; status: string; kindLabel: string }> } }).output.drafts;
    expect(drafts.map((d) => d.id).sort()).toEqual([FACT, ARTICLE, OLD].sort());
    expect(drafts.find((d) => d.id === OLD)?.status).toBe("expired");
    const ready = await runTool(caller(db, ["read"]), "list_x_post_drafts", { status: "ready" });
    expect((ready as unknown as { output: { drafts: Array<{ id: string }> } }).output.drafts.map((d) => d.id).sort()).toEqual([FACT, ARTICLE].sort());
  });
});

describe("edit_x_post_draft and skip_x_post_draft", () => {
  it("saves the person's words as written, and refuses what X would refuse", async () => {
    const db = await seed();
    expect(await runTool(caller(db), "edit_x_post_draft", { postDraftId: FACT, text: "Two digests a week beat one long changelog." })).toMatchObject({
      ok: true,
      output: { draft: { body: "Two digests a week beat one long changelog.", status: "ready" } },
    });
    expect(row(db, FACT).edited_at).toBeTruthy();
    expect(await runTool(caller(db), "edit_x_post_draft", { postDraftId: FACT, text: "x".repeat(281) })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await runTool(caller(db), "edit_x_post_draft", { postDraftId: OLD, text: "Too late." })).toMatchObject({ ok: false, error: { code: "invalid_state" } });
  });

  it("skips a draft: it leaves Today and is never posted", async () => {
    const db = await seed();
    expect(await runTool(caller(db), "skip_x_post_draft", { postDraftId: FACT })).toMatchObject({ ok: true, output: { draft: { status: "skipped" } } });
    expect(await runTool(caller(db), "post_on_x", { postDraftId: FACT, confirm: true })).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never reaches another site's draft", async () => {
    const db = await seed();
    expect(await runTool(caller(db), "skip_x_post_draft", { postDraftId: OTHER_SITE })).toMatchObject({ ok: false });
    expect(row(db, OTHER_SITE).status).toBe("ready");
  });
});

describe("post_on_x with postDraftId", () => {
  it("needs the publish scope and confirm: true", async () => {
    const db = await seed();
    expect(await runTool(caller(db, ["read", "write"]), "post_on_x", { postDraftId: FACT, confirm: true })).toMatchObject({ ok: false, status: 403 });
    expect(await runTool(caller(db), "post_on_x", { postDraftId: FACT })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts the stored text once, records the link, and bills it in the X ledger", async () => {
    const db = await seed();
    const run = await runTool(caller(db), "post_on_x", { postDraftId: FACT, confirm: true });
    expect(run).toMatchObject({
      ok: true,
      output: { posted: true, url: "https://x.com/samrivdev/status/1870000000000000001", postDraft: { status: "posted", postedUrl: "https://x.com/samrivdev/status/1870000000000000001" } },
    });
    expect(row(db, FACT)).toMatchObject({ status: "posted", x_post_id: "1870000000000000001" });
    const sent = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent).toEqual({ text: "Postwren sends 2 digests a week, so nobody reads a changelog alone." });
    const month = new Date(NOW).toISOString().slice(0, 7) + "-01";
    expect(Number(db.spend(month)?.cost_usd)).toBeCloseTo(X_POST_USD_PER_POST, 5);

    // A second press posts nothing.
    expect(await runTool(caller(db), "post_on_x", { postDraftId: FACT, confirm: true })).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("bills a post that carries the article's link at the link price", async () => {
    const db = await seed();
    await runTool(caller(db), "post_on_x", { postDraftId: ARTICLE, confirm: true });
    const month = new Date(NOW).toISOString().slice(0, 7) + "-01";
    expect(Number(db.spend(month)?.cost_usd)).toBeCloseTo(X_POST_USD_PER_LINK_POST, 5);
  });

  it("gives the draft back when X refuses, and refuses an expired one without calling X", async () => {
    const db = await seed();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ detail: "duplicate content" }), { status: 403 }));
    expect(await runTool(caller(db), "post_on_x", { postDraftId: FACT, confirm: true })).toMatchObject({ ok: false });
    expect(row(db, FACT).status).toBe("ready");
    fetchMock.mockClear();
    expect(await runTool(caller(db), "post_on_x", { postDraftId: OLD, confirm: true })).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
