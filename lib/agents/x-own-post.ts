import { z } from "zod";
import { contentLanguageName } from "@/lib/content-language";
import { getLlmProvider } from "@/lib/providers/llm/registry";
import { X_POST_KINDS } from "@/lib/x-posts/kinds";
import { VoiceSettings, describeVoice, notesAsRules } from "@/lib/voice/settings";
import { Agent, AgentContext, AgentResult } from "./contract";

/**
 * The site's own X post agent (docs/X_POSTS.md).
 *
 * One call writes one post for the site's own X account, from the material
 * the job chose for the day (a new article, a point from the articles or
 * Facts for articles, a question people ask, the idea of a reply that did
 * well), in the site's voice (Settings → Voice: the preset, the person, the
 * notes as hard rules, About you). It returns the post's text and every
 * factual claim with the id of the material it rests on.
 *
 * It decides nothing else: which material, which kind, the link, the check
 * and the save are the job's (lib/jobs/workflows/x-own-post.ts), and the
 * deterministic check (lib/x-posts/gate.ts) judges what comes back. It
 * never posts: a person presses Post on X.
 *
 * Unlike a reply, the post is the site's own account speaking: it may name
 * its own product, plainly, but makes no claim it cannot back.
 */

export const XOwnPostSourceInput = z.object({
  id: z.string().min(1).max(8),
  type: z.enum(["article", "article_facts", "question", "thread", "reply"]),
  label: z.string().max(300),
  text: z.string().max(4000),
  url: z.string().nullable(),
});

export const XOwnPostInput = z.object({
  business: z.object({
    name: z.string().min(1),
    domain: z.string().nullable(),
    niche: z.string().nullable(),
  }),
  kind: z.enum(X_POST_KINDS),
  sources: z.array(XOwnPostSourceInput).min(1).max(6),
  voice: VoiceSettings,
  /** Output language code, e.g. "en". */
  language: z.string().min(2).max(10),
  /** The characters the text may take, the link left aside: X's 280, less the link's 23 and its spacing on an announcement. */
  maxChars: z.number().int().min(60).max(4000),
  /** The text of the post this site posted or drafted last, so today's does not open the same way. Optional. */
  previousText: z.string().max(4000).nullable().default(null),
});
export type XOwnPostInput = z.infer<typeof XOwnPostInput>;

export const XOwnPostOutput = z.object({
  text: z.string().trim().min(1).max(1500),
  claims: z
    .array(z.object({ claim: z.string().trim().min(1).max(300), source: z.string().trim().min(1).max(8) }))
    .max(4)
    .default([]),
});
export type XOwnPostOutput = z.infer<typeof XOwnPostOutput>;

const KIND_BRIEF: Record<XOwnPostInput["kind"], string> = {
  article:
    "The site just published the article below. Give its main answer in one or two sentences, the answer itself, not a teaser (\"new post!\", \"read more\", \"find out\" are not answers). The link is added after your text by the platform: do not write it, and do not write \"link below\".",
  fact: "Pick ONE concrete, true point from the material below, the most useful to a stranger in this niche, and state it plainly. One point, not a summary of everything. No link.",
  question:
    "People in this niche ask the question below. Answer it in the site's voice, as a post: the answer first, concrete. You may open with the question in a few words. Say only what the material supports, or plain general knowledge with no figures; no link.",
  lesson:
    "Below is a reply this account posted on X that did well. Turn its core idea into a post of its own that stands without the conversation: never quote or mention the post it answered, never name or describe that person, no @. No link.",
};

/** The prompt, exported so a test can read what the model is told. */
export function buildXOwnPostPrompt(input: XOwnPostInput): string {
  const rules = notesAsRules(input.voice);
  const voice = describeVoice(input.voice, { notes: rules ? "elsewhere" : "inline" });
  const site = [input.business.name, input.business.domain ? `(${input.business.domain})` : null, input.business.niche ? `: ${input.business.niche}` : null]
    .filter(Boolean)
    .join(" ");
  const material = input.sources
    .map((s) => `[${s.id}] ${s.label}${s.url ? ` (${s.url})` : ""}\n"""\n${s.text}\n"""`)
    .join("\n\n");
  return `You write one post for the X account of ${site}, in its own voice. It is the site's own account speaking: it may name its own product, plainly, when that is natural, but it never sells and never brags.
${rules ? `\n${rules}\n` : ""}
${KIND_BRIEF[input.kind]}

The material, the only facts you may state:
${material}

${voice.join("\n")}

Rules:
1. Invent nothing. Every fact, number, result, date or name in the post comes from the material above, About you, or is plain general knowledge with no figure in it. List each factual claim with the id of the material it rests on ("s1"). No claim you cannot point to.
2. No hype: no "#1", "best-in-class", "revolutionary", "game-changer", "guaranteed", no promise of results.
3. At most ${input.maxChars} characters. Short sentences, a person's register: no hashtags, no emoji unless the notes ask for them, no "Here's", no "Let's dive in", no closing moral, no question chain.
4. No @, no link, no URL.
5. Write in ${contentLanguageName(input.language)}.${input.previousText ? `\n6. The account's previous post, for contrast: open differently and say something else.\n"""\n${input.previousText}\n"""` : ""}

Return JSON: { "text": "the post", "claims": [{ "claim": "what the post states", "source": "s1" }] }.`;
}

export const xOwnPostAgent: Agent<XOwnPostInput, XOwnPostOutput> = {
  name: "x-own-post",
  version: 1,
  inputSchema: XOwnPostInput,
  outputSchema: XOwnPostOutput,

  async run(input, ctx: AgentContext): Promise<AgentResult<XOwnPostOutput>> {
    const llm = getLlmProvider();
    // One short post: little thinking, some freedom in the wording.
    const { value, usage } = await llm.generateStructured(buildXOwnPostPrompt(input), XOwnPostOutput, {
      tier: "quality",
      temperature: 0.6,
      thinking: "low",
      signal: ctx.signal,
    });
    return { output: { text: value.text.trim(), claims: value.claims ?? [] }, usage: [usage] };
  },
};
