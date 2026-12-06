import { z } from "zod";
import { getLlmProvider } from "@/lib/providers/llm/registry";
import { Agent, AgentContext, AgentResult } from "./contract";

/**
 * Grow-answer agent (Grow what Google already shows, docs/LIFECYCLE.md):
 * ONE fast-tier call per grown article, made only when the plan asks for an
 * answer under the headline or FAQ questions. It proposes
 *
 * - `answer`: 2 or 3 sentences that answer the article's main search
 *   directly, written from the article's own text; null when the text does
 *   not answer it;
 * - `faq`: for each search code chose (the page's other searches), the
 *   search asked as a plain question and its answer from the article's
 *   text; answer null when the text does not answer it (the question is
 *   then skipped).
 *
 * Nothing here decides: code checks every sentence (lib/lifecycle/grow.ts:
 * `checkAnswer`, `checkFaqItem`: the search in it, the lengths, every figure
 * and most words the article's own) and the fact gate holds anything the
 * business never said (lib/articles/fact-gate.ts).
 */

export const GrowAnswerInput = z.object({
  language: z.string().min(2),
  mainQuery: z.string().min(1),
  wantAnswer: z.boolean(),
  /** The searches a FAQ question is asked from, chosen by code. */
  questions: z.array(z.string().min(1)).max(6),
  /** The article's text, tags stripped. */
  bodyText: z.string(),
});
export type GrowAnswerInput = z.infer<typeof GrowAnswerInput>;

export const GrowAnswerOutput = z.object({
  answer: z.string().nullable(),
  faq: z.array(z.object({ query: z.string(), question: z.string(), answer: z.string().nullable() })),
});
export type GrowAnswerOutput = z.infer<typeof GrowAnswerOutput>;

const LlmGrowAnswerOutput = z.object({
  answer: z.string().nullable().optional(),
  faq: z
    .array(z.object({ query: z.string(), question: z.string().nullable().optional(), answer: z.string().nullable().optional() }))
    .default([]),
});

export const growAnswerAgent: Agent<GrowAnswerInput, GrowAnswerOutput> = {
  name: "grow-answer",
  version: 1,
  inputSchema: GrowAnswerInput,
  outputSchema: GrowAnswerOutput,

  async run(input, ctx: AgentContext): Promise<AgentResult<GrowAnswerOutput>> {
    const tasks: string[] = [];
    if (input.wantAnswer) {
      tasks.push(
        `answer: 2 or 3 plain sentences that answer the search "${input.mainQuery}" directly, as the first thing a reader sees under the title. Use only what the article text says, in its own words where possible: no figure, name, feature or claim it does not state. If the text does not answer the search, null.`
      );
    } else {
      tasks.push("answer: null (the article already answers its search).");
    }
    if (input.questions.length > 0) {
      tasks.push(
        `faq: one entry per search below, in the same order, with "query" copied exactly. "question": the search asked as one plain question (3 to 20 words, ending with "?"). "answer": 1 to 3 plain sentences answering it from the article text only; null if the text does not answer it. Never answer from general knowledge.
${input.questions.map((q) => `- ${q}`).join("\n")}`
      );
    } else {
      tasks.push("faq: an empty list.");
    }

    const prompt = `An article on this site is shown by Google for "${input.mainQuery}". Improve how it answers the searches that already show it, using ONLY the article's own text.

Article text:
${input.bodyText.slice(0, 8000)}

Write:
${tasks.map((t, i) => `${i + 1}. ${t}`).join("\n")}

No exclamation marks, no links, no markup. Write in ${input.language}. Return JSON: {"answer": string|null, "faq": [{"query", "question", "answer"}]}.`;

    const llm = getLlmProvider(undefined, ctx.llmArm);
    const { value, usage } = await llm.generateStructured(prompt, LlmGrowAnswerOutput, { tier: "fast", temperature: 0.1, signal: ctx.signal });

    // Boundary: only the searches code asked about, once each.
    const asked = new Set(input.questions);
    const seen = new Set<string>();
    const faq: GrowAnswerOutput["faq"] = [];
    for (const item of value.faq) {
      const query = item.query.trim();
      if (!asked.has(query) || seen.has(query) || !item.question?.trim()) continue;
      seen.add(query);
      faq.push({ query, question: item.question.trim(), answer: item.answer?.trim() || null });
    }
    return {
      output: { answer: input.wantAnswer ? value.answer?.trim() || null : null, faq },
      usage: [usage],
    };
  },
};
