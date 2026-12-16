import { z } from "zod";
import { getLlmProvider } from "@/lib/providers/llm/registry";
import { Agent, AgentContext, AgentResult } from "./contract";

/**
 * Video-select agent — the relevance judgement, and only that.
 *
 * The application searches the provider and hands over candidates; this agent
 * decides whether any of them genuinely serves a section of the article. An
 * irrelevant embed hurts both the reader and SEO, so the default answer is
 * "none": selecting nothing is success, not failure.
 */

export const VideoSelectInput = z.object({
  keyword: z.string().min(1),
  /** The business the article is for: a rival's own channel is never embedded. */
  businessName: z.string().optional(),
  businessNiche: z.string().optional(),
  language: z.string().min(2),
  title: z.string().min(1),
  headings: z.array(z.object({ id: z.string(), level: z.number(), text: z.string() })),
  candidates: z
    .array(
      z.object({
        videoId: z.string().min(1),
        title: z.string(),
        channel: z.string(),
        description: z.string(),
        publishedAt: z.string(),
      })
    )
    .min(1),
  maxSelections: z.number().int().min(1).max(2).default(1),
});
export type VideoSelectInput = z.infer<typeof VideoSelectInput>;

export const VideoSelectOutput = z.object({
  selections: z
    .array(
      z.object({
        videoId: z.string().min(1),
        /** Heading id of the section the video belongs under. */
        headingId: z.string().min(1),
        /** Why this video helps THIS section's reader. */
        reason: z.string().min(10),
        /** 0-1; the workflow only embeds above a threshold. */
        confidence: z.number().min(0).max(1),
      })
    )
    .max(2)
    .default([]),
});
export type VideoSelectOutput = z.infer<typeof VideoSelectOutput>;

/** Model-facing: no count/range caps — enforced deterministically below. */
const LlmVideoSelectOutput = z.object({
  selections: z
    .array(
      z.object({
        videoId: z.string().min(1),
        headingId: z.string().min(1),
        reason: z.string().min(10),
        confidence: z.number(),
      })
    )
    .default([]),
});

/** Below this the workflow does not embed, whatever the agent picked. */
// 0.7 until 2026-12-16: that day the judge picked a video that showed the
// section's exact step and gave it 0.55, and nothing was embedded.
export const VIDEO_CONFIDENCE_THRESHOLD = 0.5;

/** Candidates asked of the video search: one call, the same quota at 6 or 15. */
export const VIDEO_SEARCH_RESULTS = 15;

export const videoSelectAgent: Agent<VideoSelectInput, VideoSelectOutput> = {
  name: "video-select",
  version: 2,
  inputSchema: VideoSelectInput,
  outputSchema: VideoSelectOutput,

  async run(input, ctx: AgentContext): Promise<AgentResult<VideoSelectOutput>> {
    const outline = input.headings
      .map((h) => `- [${h.id}] ${h.text}`)
      .join("\n");
    const list = input.candidates
      .map(
        (c, i) =>
          `${i + 1}. videoId: ${c.videoId}
   title: ${c.title}
   channel: ${c.channel}
   published: ${c.publishedAt}
   description: ${c.description.slice(0, 200)}`
      )
      .join("\n");

    const business = (input.businessName ?? "").trim();
    const niche = (input.businessNiche ?? "").trim();
    const rival = business
      ? `- A video from a company that sells what ${business} sells${niche ? ` (${niche})` : ""}, or that promotes such a product, is a rejection: the article must not send its readers to ${business}'s competitors. A neutral creator comparing or reviewing tools is fine.\n`
      : "";
    const prompt = `An article is being published and MAY include a YouTube video, when one helps its readers.

Article: ${input.title}
Target keyword: ${input.keyword}
Sections (each line is [headingId] text):
${outline}

Candidate videos:
${list}

Select AT MOST ${input.maxSelections} video(s):
- Pick a video that shows what a section explains: a walkthrough, a setup tutorial, a demonstration. The official tutorial of a tool the section is about counts: showing how it is done is the point, not promotion.
- It must match a SPECIFIC section: assign the headingId it belongs under.
${rival}- Off-topic, clickbait, a pure advert with nothing to learn, or a video about an older version of the thing that no longer applies are rejections.
- If no candidate fits, return an empty selections list.

confidence is your honest probability (0-1) that a reader of that section would thank you for the embed. Write reason in ${input.language}.`;

    const llm = getLlmProvider(undefined, ctx.llmArm);
    const { value, usage } = await llm.generateStructured(prompt, LlmVideoSelectOutput, {
      tier: "fast",
      temperature: 0.2,
      signal: ctx.signal,
    });

    // Discard hallucinated ids/slots at the boundary: a selection that does
    // not reference a real candidate and a real section never leaves the agent.
    // Counts and ranges are enforced here too — never asked of the model.
    const candidateIds = new Set(input.candidates.map((c) => c.videoId));
    const headingIds = new Set(input.headings.map((h) => h.id));
    const selections = value.selections
      .filter((s) => candidateIds.has(s.videoId) && headingIds.has(s.headingId))
      .map((s) => ({ ...s, confidence: Math.max(0, Math.min(1, s.confidence)) }))
      .slice(0, input.maxSelections);

    return { output: { selections }, usage: [usage] };
  },
};
