import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import type { NextRequest } from "next/server";
import { FakeSupabase } from "../support/fake-supabase";
import { setLlmProvider } from "@/lib/providers/llm/registry";
import type { LLMProvider, LlmOptions, LlmStructuredResult } from "@/lib/providers/llm/types";
import { FactUpdateInput, buildFactUpdatePrompt } from "@/lib/agents/fact-update";
import { FACT_UPDATE_MAX_TOUCHED, checkFactRewrite, updateAboutYouFact } from "@/lib/voice/update-fact";
import { factKey, staleFacts } from "@/lib/voice/staleness";

/**
 * "What changed?" on Today's "Still true?" card (lib/voice/update-fact.ts,
 * docs/VOICE.md). Pinned: the model's rewrite is judged by code (the stale
 * sentence gone, few others touched, the limit kept); a good one is saved
 * the way a Settings edit is, so the new dated sentence counts as confirmed
 * today and the card goes; every failure saves nothing; the other site is
 * never touched.
 */

const m = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => m.db.from(table),
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => m.db }));
vi.mock("@/lib/paid-access", () => ({ requirePaidAccess: async () => null }));
vi.mock("@/lib/tenancy", () => ({
  selectedBusinessId: async () => "biz-1",
  NO_BUSINESS_RESPONSE: { error: "No site set up yet.", code: "no_business" },
}));

import { POST } from "@/app/api/business/voice-settings/about-you/update/route";

const NOW = new Date("2026-12-01T10:00:00Z");
const STALE = "Living in Porto since August 2026.";
const OTHER = "I run Lumen Bakery's blog.";
const ABOUT = `${OTHER} ${STALE}\nI write every post myself.`;
const NEW = "Living in Lisbon since November 2026.";
const REWRITTEN = `${OTHER} ${NEW}\nI write every post myself.`;

const stored = (id = "biz-1") => m.db.tables.businesses.find((b) => b.id === id)!.voice_settings as Record<string, unknown>;

function stubLlm(answer: (prompt: string) => unknown, seen: Array<{ prompt: string; options?: LlmOptions }> = []): void {
  const provider: LLMProvider = {
    name: "stub",
    async generateText() {
      throw new Error("not used");
    },
    async generateStructured<T>(prompt: string, schema: z.ZodType<T>, options?: LlmOptions): Promise<LlmStructuredResult<T>> {
      seen.push({ prompt, options });
      return { value: schema.parse(answer(prompt)), usage: { model: "stub", inputTokens: 300, outputTokens: 60, costUsd: 0.001 }, raw: "" };
    },
  };
  setLlmProvider(provider);
}

const run = (update = "now I'm in Lisbon since November") =>
  updateAboutYouFact({
    supabase: m.db as never,
    admin: () => m.db as never,
    userId: "user-1",
    businessId: "biz-1",
    sentence: STALE,
    update,
    source: "test",
    now: NOW,
  });

beforeEach(() => {
  m.db = new FakeSupabase({
    businesses: [
      {
        id: "biz-1",
        user_id: "user-1",
        voice_settings: { preset: "plain", aboutYou: ABOUT, instructions: "Lowercase.", confirmedFacts: { [factKey(STALE)]: "2026-10-01" } },
      },
      { id: "biz-2", user_id: "user-1", voice_settings: { preset: "warm", aboutYou: STALE } },
    ],
    agent_runs: [],
    account_limits: [],
    tool_calls: [],
  });
});

afterEach(() => setLlmProvider(null));

describe("the fact-update prompt", () => {
  it("hands the model About you, the stale sentence, the person's words and today, with the rules", () => {
    const prompt = buildFactUpdatePrompt(
      FactUpdateInput.parse({ aboutYou: ABOUT, sentence: STALE, update: "now I'm in Lisbon since November", today: "December 1, 2026", notes: "Lowercase." })
    );
    expect(prompt).toContain(ABOUT);
    expect(prompt).toContain(STALE);
    expect(prompt).toContain("now I'm in Lisbon since November");
    expect(prompt).toContain("written today (December 1, 2026)");
    expect(prompt).toContain("Invent nothing.");
    expect(prompt).toContain('"As of December 1, 2026:"');
    expect(prompt).toContain("No duplicate and no contradiction");
    expect(prompt).toContain("every other sentence stays word for word");
    expect(prompt).toContain("Lowercase.");
  });
});

describe("checkFactRewrite", () => {
  it("accepts a rewrite that replaces the stale sentence, and says what was written", () => {
    expect(checkFactRewrite(ABOUT, STALE, REWRITTEN)).toEqual({ ok: true, aboutYou: REWRITTEN, written: [NEW], removed: [STALE] });
  });

  it("accepts a removal: nothing written, the stale sentence gone", () => {
    const check = checkFactRewrite(ABOUT, STALE, `${OTHER}\nI write every post myself.`);
    expect(check).toMatchObject({ ok: true, written: [], removed: [STALE] });
  });

  it("refuses a rewrite that kept the stale sentence, an empty one, and one over the limit", () => {
    expect(checkFactRewrite(ABOUT, STALE, ABOUT).ok).toBe(false);
    expect(checkFactRewrite(ABOUT, STALE, "  ").ok).toBe(false);
    expect(checkFactRewrite(ABOUT, STALE, `${NEW} ${"x".repeat(2_000)}`)).toMatchObject({ ok: false, error: expect.stringContaining("2,000 characters") });
  });

  it(`refuses a rewrite that changed more than ${FACT_UPDATE_MAX_TOUCHED} sentences`, () => {
    const many = "One. Two. Three. Four. Five.";
    expect(checkFactRewrite(many, "Two.", "One. 2. 3. 4. 5.").ok).toBe(false);
    expect(checkFactRewrite(many, "Two.", "One. 2. 3. 4. Five.").ok).toBe(true);
    expect(checkFactRewrite(many, "Two.", "One. 2. Three. Four. Five.").ok).toBe(true);
  });
});

describe("updateAboutYouFact", () => {
  it("saves the rewrite the way a Settings edit does: the new sentence confirmed today, the stale one's confirmation gone, the card gone", async () => {
    const seen: Array<{ prompt: string; options?: LlmOptions }> = [];
    stubLlm(() => ({ aboutYou: REWRITTEN }), seen);
    const result = await run();
    expect(result).toEqual({ ok: true, aboutYou: REWRITTEN, written: [NEW], removed: [STALE], confirmedOn: "2026-12-01" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.options).toMatchObject({ temperature: 0.2, thinking: "low" });
    expect(stored().aboutYou).toBe(REWRITTEN);
    expect(stored().instructions).toBe("Lowercase.");
    expect(stored().confirmedFacts).toEqual({ [factKey(NEW)]: "2026-12-01" });
    const later = new Date("2026-12-20T10:00:00Z");
    expect(staleFacts(stored().aboutYou as string, later, { confirmations: stored().confirmedFacts as Record<string, string> })).toEqual([]);
    expect(m.db.tables.agent_runs).toHaveLength(1);
    expect(m.db.tables.agent_runs[0]).toMatchObject({ agent: "fact-update", user_id: "user-1", business_id: "biz-1" });
    expect(stored("biz-2")).toEqual({ preset: "warm", aboutYou: STALE });
  });

  it("asks nothing and saves nothing when the sentence is no longer in About you", async () => {
    const seen: Array<{ prompt: string }> = [];
    stubLlm(() => ({ aboutYou: REWRITTEN }), seen);
    const result = await updateAboutYouFact({
      supabase: m.db as never,
      admin: () => m.db as never,
      userId: "user-1",
      businessId: "biz-1",
      sentence: "Living in Rome since May 2026.",
      update: "Lisbon now",
      source: "test",
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(seen).toHaveLength(0);
    expect(stored().aboutYou).toBe(ABOUT);
  });

  it("saves nothing when the model fails, and says to try again or edit in Settings", async () => {
    setLlmProvider({
      name: "stub",
      async generateText() {
        throw new Error("not used");
      },
      async generateStructured() {
        throw new Error("the model returned nonsense");
      },
    });
    const result = await run();
    expect(result).toMatchObject({ ok: false, status: 500, error: expect.stringContaining("Settings → Voice") });
    expect(stored().aboutYou).toBe(ABOUT);
  });

  it("answers 503 when the provider did not answer", async () => {
    setLlmProvider({
      name: "stub",
      async generateText() {
        throw new Error("not used");
      },
      async generateStructured() {
        throw new Error("Gemini did not answer in time");
      },
    });
    expect(await run()).toMatchObject({ ok: false, status: 503 });
    expect(stored().aboutYou).toBe(ABOUT);
  });

  it("saves nothing when the rewrite fails the check", async () => {
    stubLlm(() => ({ aboutYou: `${ABOUT} ${NEW}` }));
    expect(await run()).toMatchObject({ ok: false, status: 409 });
    expect(stored().aboutYou).toBe(ABOUT);
  });

  it("does not overwrite a Settings save made while the model was writing", async () => {
    stubLlm(() => {
      const row = m.db.tables.businesses.find((b) => b.id === "biz-1")!;
      row.voice_settings = { ...(row.voice_settings as Record<string, unknown>), aboutYou: `${ABOUT} Edited meanwhile.` };
      return { aboutYou: REWRITTEN };
    });
    expect(await run()).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("changed while it was being rewritten") });
    expect(stored().aboutYou).toBe(`${ABOUT} Edited meanwhile.`);
  });
});

describe("POST /api/business/voice-settings/about-you/update", () => {
  const post = (body: unknown) =>
    POST(
      new Request("http://test/api/business/voice-settings/about-you/update", { method: "POST", body: JSON.stringify(body) }) as unknown as NextRequest
    );

  it("rewrites, saves and answers what was written; the call counts toward the account's daily cap", async () => {
    stubLlm(() => ({ aboutYou: REWRITTEN }));
    const response = await post({ sentence: STALE, update: "now I'm in Lisbon since November" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ aboutYou: REWRITTEN, written: [NEW], removed: [STALE], confirmedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(stored().aboutYou).toBe(REWRITTEN);
    await vi.waitFor(() => expect(m.db.tables.tool_calls).toEqual([expect.objectContaining({ tool: "update_about_you_fact", user_id: "user-1", status: "ok" })]));
  });

  it("refuses an empty update with a sentence, asking nothing", async () => {
    const seen: Array<{ prompt: string }> = [];
    stubLlm(() => ({ aboutYou: REWRITTEN }), seen);
    const response = await post({ sentence: STALE, update: "   " });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("Say what changed.");
    expect(seen).toHaveLength(0);
  });

  it("passes a refusal on as its sentence, nothing saved", async () => {
    stubLlm(() => ({ aboutYou: ABOUT }));
    const response = await post({ sentence: STALE, update: "Lisbon now" });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("kept the old sentence");
    expect(stored().aboutYou).toBe(ABOUT);
  });
});
