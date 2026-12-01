import { z } from "zod";
import { getLlmProvider } from "@/lib/providers/llm/registry";
import { ABOUT_YOU_MAX, INSTRUCTIONS_MAX } from "@/lib/voice/settings";
import { Agent, AgentContext, AgentResult } from "./contract";

/**
 * About you fact update agent.
 *
 * Today's "Still true?" card asks about a dated sentence of About you
 * (lib/voice/staleness.ts). When it is not true any more, the person says
 * what changed in their own words ("now I'm in Lisbon since November"), and
 * this one call rewrites About you so the new information replaces the old
 * sentence, or merges with it, coherently with the rest: no duplicate, no
 * contradiction, the writer's own voice. It returns the whole text; what it
 * may change is judged by code before anything is saved (`checkFactRewrite`,
 * lib/voice/update-fact.ts), and the save is the one a Settings edit makes.
 *
 * Invent nothing: the only new information is the person's update. The new
 * sentence carries a date (the update's own, else "As of <today>"), so the
 * staleness rule can ask about it again once it is a month old.
 */

/** The longest update the card, the API and MCP accept. */
export const FACT_UPDATE_MAX = 500;

export const FactUpdateInput = z.object({
  /** About you as stored, the text that is rewritten. */
  aboutYou: z.string().trim().min(1).max(ABOUT_YOU_MAX),
  /** The stale sentence, exactly as About you has it. */
  sentence: z.string().trim().min(1).max(ABOUT_YOU_MAX),
  /** What changed, in the person's words. */
  update: z.string().trim().min(1).max(FACT_UPDATE_MAX),
  /** Today, "December 1, 2026": the date a sentence with none of its own is given. */
  today: z.string().min(1),
  /** The writer's own notes (Settings → Voice): how they write. */
  notes: z.string().max(INSTRUCTIONS_MAX).default(""),
});
export type FactUpdateInput = z.infer<typeof FactUpdateInput>;

export const FactUpdateOutput = z.object({
  aboutYou: z.string().min(1).max(ABOUT_YOU_MAX * 2),
});
export type FactUpdateOutput = z.infer<typeof FactUpdateOutput>;

/** The prompt, exported so a test can read what the model is told. */
export function buildFactUpdatePrompt(input: FactUpdateInput): string {
  const notes = input.notes.trim();
  return `You maintain "About you": the facts a person wrote about themselves, the only first-hand facts anything written in their name may state. One of its sentences is out of date, and they told you what changed. Rewrite About you so it is true today.

About you, as they wrote it:
"""
${input.aboutYou}
"""

The sentence that is out of date:
"""
${input.sentence}
"""

What changed, in their words, written today (${input.today}). It may be in any language and as casual as a chat message:
"""
${input.update}
"""
${notes ? `\nHow they write (their own notes):\n"""\n${notes}\n"""\n` : ""}
Rules:
1. The update replaces the out-of-date sentence, or is merged with it where part of it is still true. Write it as a fact in About you's own voice, person, casing and language, never as a quote of the message.
2. Invent nothing. The only new information is the update: no detail, number, place, reason or feeling it does not state.
3. Give the new sentence a date, so it can be asked about again later: the date the update names, with its year ("since November 2026"), or "As of ${input.today}:" in front when it names none. Never a relative date ("last month", "recently").
4. No duplicate and no contradiction: if another sentence says the same thing, or something the update makes false, change or remove that one too. Touch nothing else: every other sentence stays word for word, in its place, with the same line breaks.
5. Keep it under ${ABOUT_YOU_MAX.toLocaleString("en-US")} characters.

Return JSON: { "aboutYou": "the whole text, rewritten" }.`;
}

export const factUpdateAgent: Agent<FactUpdateInput, FactUpdateOutput> = {
  name: "fact-update",
  version: 1,
  inputSchema: FactUpdateInput,
  outputSchema: FactUpdateOutput,

  async run(input, ctx: AgentContext): Promise<AgentResult<FactUpdateOutput>> {
    const llm = getLlmProvider();
    // One short text against one sentence: little thinking, low temperature,
    // since everything but the update has to come back as it was.
    const { value, usage } = await llm.generateStructured(buildFactUpdatePrompt(input), FactUpdateOutput, {
      tier: "quality",
      temperature: 0.2,
      thinking: "low",
      signal: ctx.signal,
    });
    return { output: { aboutYou: value.aboutYou.trim() }, usage: [usage] };
  },
};
