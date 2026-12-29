import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { setLlmProvider } from "@/lib/providers/llm/registry";
import type { LlmStructuredResult, LlmTextResult } from "@/lib/providers/llm/types";
import { loadQuestionVerdicts, passesQuestionGate, questionJudge, questionKey } from "@/lib/keywords/question-gate";
import { MAX_QUESTIONS_JUDGED } from "@/lib/agents/question-relevance";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * The judge of a question's relevance and what its answers become: one
 * fast-tier call told what the site sells, a yes only with both answers a
 * yes, no verdict for a question it left out or answered two ways, and
 * every verdict stored so it is never paid for twice.
 */

const usage = { model: "stub", inputTokens: 100, outputTokens: 50, costUsd: 0.0005 };
const site = { id: "biz", userId: "owner", name: "Kilnhand", niche: "pottery studio software", description: "Class booking for pottery studios" };

let prompts: string[];
let tiers: Array<string | undefined>;
let answer: unknown;
let db: FakeSupabase;

beforeEach(() => {
  prompts = [];
  tiers = [];
  db = new FakeSupabase({ question_verdicts: [] });
  setLlmProvider({
    name: "stub",
    async generateText(): Promise<LlmTextResult> {
      return { text: "", usage };
    },
    async generateStructured<T>(prompt: string, schema: z.ZodType<T>, options?: { tier?: string }): Promise<LlmStructuredResult<T>> {
      prompts.push(prompt);
      tiers.push(options?.tier);
      return { value: schema.parse(answer), usage, raw: "" };
    },
  });
});
afterEach(() => setLlmProvider(null));

const QUESTIONS = [
  "How do I take deposits for pottery classes?",
  "Which one did you end up with?",
  "What does the Potter class unlock at level 20?",
  "How do studios handle no-shows?",
  "Is a waitlist worth it for a small studio?",
];

describe("the question gate's judge", () => {
  it("says yes only with both answers a yes, and stores each verdict", async () => {
    answer = {
      verdicts: [
        { n: 1, reason: "a studio owner's job", selfContained: true, buyerWouldSearch: true },
        { n: 2, reason: "needs its thread", selfContained: false, buyerWouldSearch: true },
        { n: 3, reason: "a game", selfContained: true, buyerWouldSearch: false },
        // 4 left out; 5 answered both ways; 9 was never asked.
        { n: 5, reason: "yes", selfContained: true, buyerWouldSearch: true },
        { n: 5, reason: "no", selfContained: true, buyerWouldSearch: false },
        { n: 9, reason: "?", selfContained: true, buyerWouldSearch: true },
      ],
    };
    const verdicts = await questionJudge(db as never, site)(QUESTIONS);
    expect(tiers).toEqual(["fast"]);
    expect(prompts[0]).toContain("pottery studio software");
    expect(prompts[0]).toContain("Class booking for pottery studios");
    expect(QUESTIONS.map((q) => verdicts.get(questionKey(q)))).toEqual([true, false, false, undefined, undefined]);

    const read = await loadQuestionVerdicts(db as never, "biz");
    expect([...read].sort()).toEqual([...verdicts].sort());
    const passes = QUESTIONS.filter((keyword) => passesQuestionGate({ keyword, source: "question" }, read));
    expect(passes).toEqual([QUESTIONS[0]]);
    // The gate is only for questions.
    expect(passesQuestionGate({ keyword: QUESTIONS[1], source: "manual" }, read)).toBe(true);
  });

  it("asks about a bounded number at once, and each wording once", async () => {
    answer = { verdicts: [] };
    const many = Array.from({ length: MAX_QUESTIONS_JUDGED + 20 }, (_, i) => `How do I fire kiln number ${i}?`);
    await questionJudge(db as never, site)([many[0].toUpperCase(), ...many]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0].match(/^\d+\. "/gm)).toHaveLength(MAX_QUESTIONS_JUDGED);
  });

  it("asks nothing for a site that does not say what it does", async () => {
    const verdicts = await questionJudge(db as never, { ...site, niche: " ", description: null })(QUESTIONS);
    expect(verdicts.size).toBe(0);
    expect(prompts).toEqual([]);
  });
});
