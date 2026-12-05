import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

vi.mock("@/lib/limits/owners", () => ({
  spendingOwners: () => ({ verdict: async (userId: string) => (userId === "unpaid-user" ? "no_active_subscription" : true) }),
  isSpendSkip: () => false,
  logOwnerSkip: () => undefined,
}));
vi.mock("@/lib/llm-billing", () => ({ llmPausedUntil: async () => null }));

import { setLlmProvider } from "@/lib/providers/llm/registry";
import type { LLMProvider, LlmStructuredResult, LlmTextResult } from "@/lib/providers/llm/types";
import type { StepContext } from "@/lib/jobs/types";
import { NO_MATERIAL_NOTE, X_OWN_POST, xOwnPostWorkflow } from "@/lib/jobs/workflows/x-own-post";
import { X_OWN_POST_MAX_SITES_PER_RUN, runXOwnPosts } from "@/lib/x-posts/daily";
import { buildXOwnPostPrompt } from "@/lib/agents/x-own-post";
import { DEFAULT_VOICE_SETTINGS } from "@/lib/voice/settings";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * The day's posts of the site's own on X (docs/X_POSTS.md): the job writes
 * one draft per slot from the site's material with one model call each,
 * appends an article's link, keeps only what passes the check, says why when
 * there is nothing, and is safe to retry; the run picks the sites with a
 * connected account, once a UTC day, bounded per run. Fictional sites.
 */

const DAY = new Date().toISOString().slice(0, 10);
const LINK = "https://postwren.example/blog/release-notes";

function business(over: Record<string, unknown> = {}) {
  return {
    id: "biz-1",
    user_id: "user-1",
    name: "Postwren",
    niche: "changelogs for small software teams",
    website_url: "https://postwren.example",
    content_language: "en",
    voice_settings: { aboutYou: "I run Postwren.", articleFacts: "" },
    ...over,
  };
}

function seed(over: { business?: Record<string, unknown>; articles?: unknown[]; connected?: boolean } = {}) {
  return new FakeSupabase({
    businesses: [business(over.business)],
    x_posting_connections: over.connected === false ? [] : [{ business_id: "biz-1", user_id: "user-1", username: "samrivdev", status: "connected" }],
    articles: (over.articles ?? []) as Array<Record<string, unknown>>,
    x_post_drafts: [],
    placement_targets: [],
    placement_metrics: [],
    placements: [],
    keywords: [],
    agent_runs: [],
    jobs: [],
  });
}

const freshArticle = {
  id: "a1",
  business_id: "biz-1",
  status: "published",
  published_url: LINK,
  scheduled_date: DAY,
  title: "How to write release notes people read",
  excerpt: "Lead with what changed for the reader, in 3 lines or fewer.",
  body: "<p>Lead with what changed for the reader. Keep each entry to 3 lines or fewer.</p>",
};

function ctx(db: FakeSupabase, slots = 1): StepContext {
  return {
    job: { id: "job-1", user_id: "user-1", article_id: null, type: X_OWN_POST, input: {}, status: "running", current_step: "draft", attempts: 1, max_attempts: 2, last_error: null },
    supabase: db as unknown as SupabaseClient,
    input: { businessId: "biz-1", forDay: DAY, slots },
    outputs: {},
  };
}

function stubLlm(answers: Array<{ text: string; claims?: Array<{ claim: string; source: string }> }>): LLMProvider & { prompts: string[] } {
  const usage = { model: "stub", inputTokens: 10, outputTokens: 10, costUsd: 0.001 };
  const llm = {
    name: "stub",
    prompts: [] as string[],
    async generateText(): Promise<LlmTextResult> {
      return { text: "", usage };
    },
    async generateStructured<T>(prompt: string, schema: z.ZodType<T>): Promise<LlmStructuredResult<T>> {
      llm.prompts.push(prompt);
      const answer = answers[llm.prompts.length - 1] ?? answers[answers.length - 1];
      return { value: schema.parse({ claims: [], ...answer }), usage, raw: "" };
    },
  };
  return llm;
}

const step = xOwnPostWorkflow.steps[0];
beforeEach(() => {
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  setLlmProvider(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the x-own-post job", () => {
  it("announces a fresh article with one model call, its link added once, and writes nothing more when retried", async () => {
    const db = seed({ articles: [freshArticle] });
    const llm = stubLlm([{ text: "Release notes work when they lead with what changed for the reader. 3 lines or fewer.", claims: [{ claim: "3 lines or fewer", source: "s1" }] }]);
    setLlmProvider(llm);
    expect(await step.run(ctx(db))).toMatchObject({ written: 1, kinds: ["article"] });
    expect(llm.prompts).toHaveLength(1);
    const row = db.tables.x_post_drafts[0];
    expect(row).toMatchObject({ kind: "article", status: "ready", source_key: "article:a1", link_url: LINK, slot: 0, for_day: DAY });
    expect(String(row.body).endsWith(`\n\n${LINK}`)).toBe(true);
    expect(Date.parse(String(row.expires_at)) - Date.now()).toBeGreaterThan(47 * 3_600_000);

    expect(await step.run(ctx(db))).toMatchObject({ skipped: "already drafted" });
    expect(llm.prompts).toHaveLength(1);
  });

  it("says why on a day with no material, and calls no model", async () => {
    const db = seed();
    const llm = stubLlm([{ text: "unused" }]);
    setLlmProvider(llm);
    expect(await step.run(ctx(db))).toMatchObject({ none: 1, written: 0 });
    expect(llm.prompts).toHaveLength(0);
    expect(db.tables.x_post_drafts[0]).toMatchObject({ status: "none", note: NO_MATERIAL_NOTE });
  });

  it("keeps no draft that states a figure the material does not, and says why", async () => {
    const db = seed({ articles: [freshArticle] });
    setLlmProvider(stubLlm([{ text: "Release notes that lead with the change get 70% more reads." }]));
    expect(await step.run(ctx(db))).toMatchObject({ blocked: 1, written: 0 });
    const row = db.tables.x_post_drafts[0];
    expect(row).toMatchObject({ status: "none", kind: "article", source_key: "article:a1" });
    expect(row.body).toBeUndefined();
    expect(String(row.note)).toContain("70");
  });

  it("gives two drafts of the same day two different kinds", async () => {
    const db = seed({ articles: [freshArticle], business: { voice_settings: { aboutYou: "I run Postwren.", articleFacts: "Postwren groups every change by the team that shipped it.", xPostsPerDay: 2 } } });
    setLlmProvider(stubLlm([{ text: "Lead release notes with what changed for the reader." }, { text: "Group every change by the team that shipped it." }]));
    const out = (await step.run(ctx(db, 2))) as { kinds: string[] };
    expect(out.kinds).toHaveLength(2);
    expect(new Set(out.kinds).size).toBe(2);
  });

  it("does nothing for a site that turned them off, or has no connected account", async () => {
    setLlmProvider(stubLlm([{ text: "unused" }]));
    expect(await step.run(ctx(seed({ articles: [freshArticle], business: { voice_settings: { xPostsPerDay: 0 } } })))).toMatchObject({ skipped: "off for this site" });
    expect(await step.run(ctx(seed({ articles: [freshArticle], connected: false })))).toMatchObject({ skipped: "no connected X account" });
  });

  it("tells the writer the site's voice and material, and that it may name its own product but never hype it", () => {
    const prompt = buildXOwnPostPrompt({
      business: { name: "Postwren", domain: "postwren.example", niche: null },
      kind: "lesson",
      sources: [{ id: "s1", type: "reply", label: "A reply", text: "ship the changelog first", url: null }],
      voice: { ...DEFAULT_VOICE_SETTINGS, instructions: "Lowercase, short lines." },
      language: "en",
      maxChars: 280,
      previousText: null,
    });
    expect(prompt).toContain("ship the changelog first");
    expect(prompt).toContain("Lowercase, short lines.");
    expect(prompt).toContain("never quote or mention the post it answered");
    expect(prompt).toMatch(/No hype/);
  });
});

describe("the daily run", () => {
  function runDb(sites: number, over: { drafts?: unknown[]; perDay?: number } = {}) {
    const ids = Array.from({ length: sites }, (_, i) => `site-${String(i).padStart(3, "0")}`);
    return new FakeSupabase({
      x_posting_connections: ids.map((id, i) => ({ business_id: id, user_id: i === 1 ? "unpaid-user" : `user-${i}`, status: "connected", created_at: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z` })),
      businesses: ids.map((id, i) => ({ id, user_id: i === 1 ? "unpaid-user" : `user-${i}`, voice_settings: i === 2 ? { xPostsPerDay: 0 } : { xPostsPerDay: over.perDay ?? 1 } })),
      x_post_drafts: (over.drafts ?? []) as Array<Record<string, unknown>>,
      jobs: [],
      llm_billing_pauses: [],
    });
  }

  it("is off where the deployment does not offer posting on X", async () => {
    vi.stubEnv("X_OAUTH_CLIENT_ID", "");
    const db = runDb(3);
    expect(await runXOwnPosts({ admin: db as unknown as SupabaseClient })).toMatchObject({ skipped: "x_posting_unavailable", enqueued: 0 });
    expect(db.tables.jobs).toHaveLength(0);
  });

  it("queues one job per connected site, at most 20 a run, skipping the off, the unpaid and the ones already drafted today", async () => {
    vi.stubEnv("X_OAUTH_CLIENT_ID", "test-client-id");
    vi.stubEnv("X_OAUTH_CLIENT_SECRET", "test-client-secret");
    const today = { business_id: "site-003", for_day: DAY, created_at: new Date().toISOString(), status: "ready", expires_at: new Date(Date.now() + 3_600_000).toISOString() };
    const small = runDb(5, { drafts: [today] });
    expect(await runXOwnPosts({ admin: small as unknown as SupabaseClient })).toMatchObject({ connected: 5, enqueued: 2, off: 1, skippedUnpaid: 1, alreadyToday: 1 });

    // Thirty sites: twenty a run, the one drafted most recently last in the rotation.
    const db = runDb(30, { drafts: [today] });
    const out = await runXOwnPosts({ admin: db as unknown as SupabaseClient });
    expect(out).toMatchObject({ connected: 30, enqueued: X_OWN_POST_MAX_SITES_PER_RUN, off: 1, skippedUnpaid: 1 });
    const queued = db.tables.jobs.map((j) => j.business_id);
    expect(queued).toHaveLength(20);
    expect(queued).not.toContain("site-001");
    expect(queued).not.toContain("site-002");
    expect(queued).not.toContain("site-003");
    expect(db.tables.jobs[0]).toMatchObject({ type: X_OWN_POST, input: { forDay: DAY, slots: 1 } });
  });

  it("marks the drafts past their 48 hours as expired", async () => {
    vi.stubEnv("X_OAUTH_CLIENT_ID", "");
    const db = runDb(1, { drafts: [{ id: "d1", business_id: "site-000", status: "ready", expires_at: "2026-01-01T00:00:00Z" }] });
    expect(await runXOwnPosts({ admin: db as unknown as SupabaseClient })).toMatchObject({ expired: 1 });
    expect(db.tables.x_post_drafts[0].status).toBe("expired");
  });
});
