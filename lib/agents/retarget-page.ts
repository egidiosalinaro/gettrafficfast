import { z } from "zod";
import { getLlmProvider } from "@/lib/providers/llm/registry";
import { Agent, AgentContext, AgentResult } from "./contract";

/**
 * Retarget-page agent (the overlap fixes, docs/LIFECYCLE.md "Overlapping
 * articles"): ONE fast-tier call that rewrites a published page's headline,
 * search title and description around a search the page already gets
 * impressions for, so it stops competing with the site's stronger article
 * on the same topic.
 *
 * It decides nothing on its own: which page, which search and which article
 * it must stop competing with are code's (lib/keywords/overlap-fixes.ts),
 * and every line it returns is checked (lib/lifecycle/push.ts: length, the
 * search in it, no clickbait, no figure the article lacks) before anything
 * is stored. A line that fails is not used.
 */

export const RetargetPageInput = z.object({
  language: z.string().min(2),
  /** The search the page is to own. */
  query: z.string().min(1),
  title: z.string().min(1),
  metaTitle: z.string().nullable(),
  metaDescription: z.string().nullable(),
  /** The article's text, tags stripped. */
  bodyText: z.string(),
  /** The headline of the site's stronger article on the old topic: the new one must not promise the same. */
  avoidTitle: z.string().nullable(),
});
export type RetargetPageInput = z.infer<typeof RetargetPageInput>;

export const RetargetPageOutput = z.object({
  title: z.string().nullable(),
  metaTitle: z.string().nullable(),
  metaDescription: z.string().nullable(),
});
export type RetargetPageOutput = z.infer<typeof RetargetPageOutput>;

const LlmOutput = z.object({
  title: z.string().nullable().optional(),
  metaTitle: z.string().nullable().optional(),
  metaDescription: z.string().nullable().optional(),
});

export const retargetPageAgent: Agent<RetargetPageInput, RetargetPageOutput> = {
  name: "retarget-page",
  version: 1,
  inputSchema: RetargetPageInput,
  outputSchema: RetargetPageOutput,

  async run(input, ctx: AgentContext): Promise<AgentResult<RetargetPageOutput>> {
    const prompt = `This article competes with another article of the same site for one search topic. It already gets impressions for the search "${input.query}", which the other article does not cover. Refocus its headline and search snippet on that search, so the two articles stop competing.

Current headline: ${input.title}
Current search-result title: ${input.metaTitle ?? "(none: the headline is used)"}
Current description: ${input.metaDescription ?? "(none)"}
${input.avoidTitle ? `The other article (do not promise what it promises): ${input.avoidTitle}\n` : ""}Article text:
${input.bodyText.slice(0, 6000)}

1. title: the new headline, 20 to 110 characters, containing "${input.query}" exactly (any letter case), saying what this article delivers for that search.
2. metaTitle: at most 60 characters, containing "${input.query}" exactly.
3. metaDescription: 70 to 155 characters, containing "${input.query}", one or two plain sentences of what a reader gets.
The same promise as the text above: no claim, figure or benefit it does not support, no clickbait, no exclamation mark.

Write everything in ${input.language}. Return JSON: {"title": string, "metaTitle": string, "metaDescription": string}.`;

    const llm = getLlmProvider(undefined, ctx.llmArm);
    const { value, usage } = await llm.generateStructured(prompt, LlmOutput, {
      tier: "fast",
      temperature: 0.2,
      signal: ctx.signal,
    });
    return {
      output: {
        title: value.title?.trim() || null,
        metaTitle: value.metaTitle?.trim() || null,
        metaDescription: value.metaDescription?.trim() || null,
      },
      usage: [usage],
    };
  },
};
