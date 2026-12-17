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
  /**
   * Products and platforms the site's own data names
   * (lib/keywords/named-tools.ts). Rules cannot tell a rival from a platform
   * the audience works in; the judge is given the names and says, per pick.
   */
  namedTools: z.array(z.string()).max(40).optional(),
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
  /** Picks dropped because the video shows or promotes a rival's product. */
  rivals: z.array(z.object({ videoId: z.string(), product: z.string() })).default([]),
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
        /** The product the video shows, demonstrates or promotes; "" when none. */
        product: z.string().default(""),
        /** That product competes with the business. Asked of every pick. */
        rival: z.boolean(),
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

/**
 * Searches one article may make before it goes without a video: the title,
 * the keyword, then the article's sections (owner's decision, 2026-12-17: a
 * video on every article). Each search is 100 units of the YouTube Data API
 * daily quota and is followed by one fast judge call; the ladder stops at
 * the first video that passes, so most articles still cost one of each.
 */
export const MAX_VIDEO_SEARCHES = 4;

/** Sections whose heading says nothing a search could find a video for. */
const GENERIC_HEADING = /^(faqs?\b|frequently asked|conclusion|summary|final thoughts|key takeaways|wrapping up|next steps|sources|references)/i;

/** The searches an article tries, in order, unique, at most MAX_VIDEO_SEARCHES. */
export function videoSearchQueries(input: {
  title: string;
  keyword: string;
  headings: Array<{ level: number; text: string }>;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (q: string) => {
    const query = q.replace(/\s+/g, " ").trim();
    const key = query.toLowerCase();
    if (query.length < 3 || seen.has(key) || out.length >= MAX_VIDEO_SEARCHES) return;
    seen.add(key);
    out.push(query);
  };
  add(input.title);
  add(input.keyword);
  for (const h of input.headings) if (h.level === 2 && !GENERIC_HEADING.test(h.text.trim())) add(h.text);
  return out;
}

export const videoSelectAgent: Agent<VideoSelectInput, VideoSelectOutput> = {
  name: "video-select",
  version: 3,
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

    const business = (input.businessName ?? "").trim() || "the business";
    const niche = (input.businessNiche ?? "").trim();
    const names = (input.namedTools ?? []).filter((n) => n.trim()).slice(0, 40);
    const prompt = `An article for ${business}${niche ? ` (${niche})` : ""} is being published with a YouTube video. The video has to serve the same search the article answers, so a reader who searched "${input.keyword}" finds it useful, and it must never send that reader to a competitor of ${business}.

Article: ${input.title}
Target keyword: ${input.keyword}
Sections (each line is [headingId] text):
${outline}
${names.length ? `\nProducts and platforms this site's data names (some compete with ${business}, some are platforms its customers work in; you decide which):\n${names.join(", ")}\n` : ""}
Candidate videos:
${list}

Select AT MOST ${input.maxSelections} video(s):
- Pick a video that teaches what a section explains: a walkthrough, a strategy explained, a demonstration. It must match a SPECIFIC section: assign the headingId it belongs under.
- For every pick, name the product the video shows, demonstrates, reviews or promotes in product ("" when it is about no product), and set rival to true when that product competes with ${business}: it sells what ${business} sells, or does the job ${business} does for its customers. A tutorial, demo, setup guide, review or comparison featuring a rival is rival: true, WHOEVER made it, an independent creator included. A video about ${business}'s own product, about a platform ${business} works with and does not compete with, or about no product at all, is rival: false.
- Prefer a video that is about no product: the article's readers must learn the method, not a rival's software.
- Off-topic, clickbait, a pure advert with nothing to learn, or a video about an older version of the thing that no longer applies are rejections.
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
    // A pick the judge marked as a rival's product never leaves the agent
    // either (owner's decision, 2026-12-17: no video that pushes a
    // competitor, whoever made it).
    const real = value.selections.filter((s) => candidateIds.has(s.videoId) && headingIds.has(s.headingId));
    const rivals = real.filter((s) => s.rival).map((s) => ({ videoId: s.videoId, product: s.product.trim() }));
    const selections = real
      .filter((s) => !s.rival)
      .map((s) => ({
        videoId: s.videoId,
        headingId: s.headingId,
        reason: s.reason,
        confidence: Math.max(0, Math.min(1, s.confidence)),
      }))
      .slice(0, input.maxSelections);

    return { output: { selections, rivals }, usage: [usage] };
  },
};
