import { z } from "zod";
import { clampText } from "@/lib/content/text";
import {
  ALT_MAX_LENGTH,
  FALLBACK_HERO_SCENE,
  OFF_TOPIC,
  altIsFraming,
  relevanceProblems,
  sceneProblems,
  topicWords,
} from "@/lib/media/scene-check";
import { IMAGE_STYLES, MAX_INLINE_IMAGES } from "@/lib/media/settings";
import {
  NO_STYLE_CONSTRAINTS,
  StyleConstraints,
  styleConstraintsOf,
  styleForbids,
  styleProblems,
} from "@/lib/media/style-constraints";
import { getLlmProvider } from "@/lib/providers/llm/registry";
import { Agent, AgentContext, AgentResult } from "./contract";

/**
 * Image-brief agent — decides WHAT each image shows, and HOW MANY in-article
 * pictures this article is worth.
 *
 * The hero is a product decision: when images are on, every article is asked
 * for one. Inline count is a judgement about the article under a ceiling the
 * business set: code hands the agent that ceiling and enforces it, and the
 * agent may return no inline images.
 *
 * It also says what KIND of business this is to picture (`subject`): one with
 * something physical a camera can be pointed at, or a digital one. Code uses
 * that to keep the look coherent with the scene (lib/media/prompt.ts): a
 * "professional photograph" of software has no subject.
 *
 * Every scene is checked in code before it leaves (lib/media/scene-check.ts):
 * abstract vocabulary and text-bearing surfaces are rejected, the model is
 * asked ONCE more with the reasons, and a scene that still fails is dropped
 * and reported in `rejected`. Nothing is rendered from it, the hero included:
 * a missing image the owner is told about is better than a paid stock-AI
 * picture.
 *
 * Since 12 November 2026 the scene must also belong to the article: it
 * shares at least one concept with the title or the keyword (or, inline,
 * the section's heading), or it is the generic "person at a desk with a
 * laptop" (lib/media/scene-check.ts, `relevanceProblems`). That day an
 * article about AI SEO content writers got a florist arranging tulips. A
 * hero still refused after the second ask (off-topic or, since 14 December
 * 2026, for any other problem) is replaced by one fixed scene,
 * `FALLBACK_HERO_SCENE`, recorded in `fallbacks`; it is not made from the
 * title. For a digital subject a laptop or monitor is allowed when its
 * screen shows only blurred shapes.
 *
 * Since 6 December 2026 it is told the look the business chose (`look`),
 * and a custom style's explicit "no X" rules ("no people, no office
 * scenes") are checked in code on every scene, like the abstract
 * vocabulary (lib/media/style-constraints.ts): a scene that breaks one is
 * asked again, then dropped. The fixed desk scene is not used when the
 * style forbids what it shows. That day a site whose style said "no
 * people, no office stock scenes" got two people at a wooden desk as its
 * featured image: the agent had never seen the style, and its own prompt
 * suggested exactly that scene. What a custom style asks for (abstract
 * motifs, charts, nodes) is allowed in its scenes; legible text never is.
 *
 * Since 8 December 2026 the scene is grounded in the article from the first
 * ask. The day after the look was added, that site's article got no
 * featured image at all: both scenes were the style's motifs alone (glass
 * panels, flow nodes), naming nothing of its title (a comparison of email
 * tools by cost), the desk scene was forbidden, and nothing was left.
 * Now every ask names the article's words a scene must use (`topicWords`),
 * a style made of motifs is told the motifs carry the subject, and the
 * second ask says per slot what to change, with the words again for an
 * off-topic one. A hero still refused is no longer the end: the enrich step
 * draws the article's title card (lib/media/title-card.tsx).
 *
 * It renders nothing and knows nothing about providers: the scene is
 * inference, the look is settings applied by code, the rendering is a
 * provider call — three concerns, three places.
 */

export const ImageBriefInput = z.object({
  keyword: z.string().min(1),
  language: z.string().min(2),
  title: z.string().min(1),
  excerpt: z.string(),
  headings: z.array(z.object({ id: z.string(), level: z.number(), text: z.string() })),
  /**
   * The opening text of each section, by heading id ({} when the caller has
   * no body). With it the inline scenes are about what the section says, not
   * what its heading suggests.
   */
  sections: z.record(z.string(), z.string()),
  /** What the business is and does: what decides `subject`. */
  businessName: z.string().optional(),
  businessNiche: z.string().optional(),
  businessDescription: z.string().optional(),
  /**
   * The look the business chose (its media settings' style and, for a custom
   * style, its own words). The scene must fit it; a custom style's "no X"
   * rules are checked in code. Absent: no style rules beyond the scene check.
   */
  look: z
    .object({ style: z.string(), styleInstructions: z.string().default("") })
    .optional(),
  /** Ceiling for in-article images: the business's cap and the article's shape. */
  maxInline: z.number().int().min(0).max(MAX_INLINE_IMAGES),
});
export type ImageBriefInput = z.infer<typeof ImageBriefInput>;

const Brief = z.object({
  /** Scene description only — no style words, those are applied downstream. */
  scene: z.string().min(10).max(600),
  /** Accessibility text: what the scene literally contains, in the article's language. */
  alt: z.string().min(5).max(ALT_MAX_LENGTH),
  caption: z.string().max(200).nullable().default(null),
});
export type ImageBrief = z.infer<typeof Brief>;

const Subject = z.enum(["physical", "digital"]);

export const ImageBriefOutput = z.object({
  /** Whether the business has something physical to picture. */
  subject: Subject,
  /** Null when no acceptable hero scene came back after the second ask. */
  hero: Brief.nullable(),
  inline: z
    .array(Brief.extend({ headingId: z.string().min(1) }))
    .max(MAX_INLINE_IMAGES)
    .default([]),
  /** Scenes dropped by the check, with why. `slot` is "hero" or a heading id. */
  rejected: z
    .array(z.object({ slot: z.string(), scene: z.string(), problems: z.array(z.string()) }))
    .default([]),
  /** Refused hero scenes replaced by the fixed desk scene, with the scene that was replaced and why. */
  fallbacks: z
    .array(z.object({ slot: z.string(), scene: z.string(), problems: z.array(z.string()) }))
    .default([]),
});
export type ImageBriefOutput = z.infer<typeof ImageBriefOutput>;

/**
 * What the MODEL is asked for: minimums only. Models cannot count characters
 * or items, so every maximum of the output contract is enforced by
 * deterministic clamping at the boundary, never by asking.
 */
const LlmBrief = z.object({
  scene: z.string().min(10),
  alt: z.string().min(5),
  caption: z.string().nullable().default(null),
});
const LlmImageBriefOutput = z.object({
  subject: Subject.default("physical"),
  hero: LlmBrief.nullable().default(null),
  inline: z.array(LlmBrief.extend({ headingId: z.string().min(1) })).default([]),
});

type LlmBriefValue = z.infer<typeof LlmBrief>;
type LlmPlan = z.infer<typeof LlmImageBriefOutput>;

/** The first sentence of a scene, as alt text of last resort. */
function altFromScene(scene: string): string {
  const first = scene.split(/(?<=[.!?])\s/)[0] ?? scene;
  return clampText(first.replace(/[.!?]+$/, ""), ALT_MAX_LENGTH);
}

/**
 * Clamps a brief to the contract. Alt text that frames instead of describing
 * ("an abstract representation of…") is replaced by the scene's own first
 * sentence: the scene has passed the check, so it says what is in the frame.
 */
function clampBrief(brief: LlmBriefValue): ImageBrief {
  const alt = altIsFraming(brief.alt) ? altFromScene(brief.scene) : clampText(brief.alt, ALT_MAX_LENGTH);
  return {
    scene: clampText(brief.scene, 600),
    alt,
    caption: brief.caption ? clampText(brief.caption, 200) : null,
  };
}

interface Candidate {
  /** "hero" or the heading id. */
  slot: string;
  brief: LlmBriefValue | null;
  problems: string[];
}

/**
 * The plan as slots, after boundary validation: a brief slotted against a
 * heading that does not exist — or a second brief for a section that already
 * has one — would trigger a paid render for an image the body can never
 * embed. Neither leaves the agent.
 */
function constraintsOf(input: ImageBriefInput): StyleConstraints {
  return input.look ? styleConstraintsOf(input.look) : NO_STYLE_CONSTRAINTS;
}

/**
 * Every reason a scene may not be rendered for this article and this style:
 * the scene check (less what the style itself asks for), relevance, and the
 * style's explicit "no X" rules.
 */
export function briefSceneProblems(
  scene: string,
  subject: "physical" | "digital",
  article: { title: string; keyword: string; heading?: string },
  constraints: StyleConstraints
): string[] {
  const allowed = new Set(constraints.allowed);
  return [
    ...sceneProblems(scene, subject).filter((label) => !allowed.has(label)),
    ...relevanceProblems(scene, article),
    ...styleProblems(scene, constraints),
  ];
}

/**
 * The hero for a style that forbids the desk scene (2026-12-15): a still
 * life of the article's own words, in the style's motifs when the style is
 * made of motifs, else as plain objects. The look itself is applied by code
 * (lib/media/prompt.ts), so the scene names no colour or finish. It goes
 * through the same checks as the model's scenes; null when it fails them,
 * and the enrich step draws the title card. That day a site whose style
 * says "no people, no office stock scenes" got the title card twice: its
 * hero was refused, and the desk scene was the only fallback.
 */
export function styleFallbackHero(
  input: ImageBriefInput,
  subject: "physical" | "digital"
): { scene: string; alt: string; caption: null } | null {
  const constraints = constraintsOf(input);
  // Only the words the checks accept on their own: "customers" is people
  // to a style that says "no people", "dashboard" is a written surface.
  const article = { title: input.title, keyword: input.keyword };
  const words = topicWords(article)
    .filter((word) => sceneProblems(word, subject).length === 0 && styleProblems(word, constraints).length === 0)
    .slice(0, 4);
  if (words.length === 0) return null;
  const topic = words.join(", ");
  const scene =
    constraints.allowed.length > 0
      ? `A calm composition of the image style's own motifs for ${topic}, set on a plain backdrop with lots of negative space`
      : `A still life of everyday objects tied to ${topic}, arranged on a plain surface in soft light with lots of negative space`;
  if (briefSceneProblems(scene, subject, article, constraints).length > 0) return null;
  return { scene, alt: clampText(input.title, ALT_MAX_LENGTH), caption: null };
}

function candidatesOf(plan: LlmPlan, input: ImageBriefInput): Candidate[] {
  const headingIds = new Set(input.headings.map((h) => h.id));
  const subject = plan.subject;
  const article = { title: input.title, keyword: input.keyword };
  const constraints = constraintsOf(input);
  const problemsOf = (scene: string, heading?: string) =>
    briefSceneProblems(scene, subject, { ...article, heading }, constraints);
  const used = new Set<string>();
  const inline = plan.inline
    .filter((item) => {
      if (!headingIds.has(item.headingId) || used.has(item.headingId)) return false;
      used.add(item.headingId);
      return true;
    })
    .slice(0, input.maxInline);

  return [
    {
      slot: "hero",
      brief: plan.hero,
      problems: plan.hero ? problemsOf(plan.hero.scene) : ["no hero scene was returned"],
    },
    ...inline.map((item) => ({
      slot: item.headingId,
      brief: item as LlmBriefValue,
      problems: problemsOf(item.scene, input.headings.find((h) => h.id === item.headingId)?.text),
    })),
  ];
}

/** What the agent is told about the look, and what it may not show. */
function lookSection(input: ImageBriefInput, constraints: StyleConstraints): string {
  if (!input.look) return "";
  const preset = IMAGE_STYLES.find((s) => s.value === input.look?.style);
  const own = input.look.style === "custom" ? input.look.styleInstructions.trim() : "";
  const lines = [
    own
      ? `The look the images will be rendered in, as the business wrote it:\n"${own}"`
      : `The look the images will be rendered in: ${preset ? `${preset.label} (${preset.description})` : input.look.style}.`,
    "Every scene must fit this look: describe what a picture in this look would show. The look itself is applied later, so write no style words.",
  ];
  if (constraints.forbidden.length > 0) {
    lines.push(
      `The look FORBIDS: ${constraints.forbidden.map((rule) => rule.label).join(", ")}. A scene with any of these is refused, even in the background; never put them in a scene.`
    );
  }
  if (constraints.allowed.length > 0) {
    lines.push(
      `The look ASKS FOR: ${constraints.allowed.join(", ")}. These are allowed in a scene despite the rules below, as long as nothing in it carries legible writing.`
    );
  }
  if (own) {
    lines.push(
      "The look's motifs carry the article's subject, they never replace it: a scene of the look's motifs alone (panels, nodes, glows) belongs to no article and is refused. Put the thing the title names into the motifs."
    );
  }
  return `\n${lines.join("\n")}\n`;
}

/** The article's words a scene in this slot may name to belong: the title and keyword, and an inline slot's heading. */
function wordsFor(input: ImageBriefInput, slot: string): string[] {
  return topicWords({
    title: input.title,
    keyword: input.keyword,
    heading: slot === "hero" ? undefined : input.headings.find((h) => h.id === slot)?.text,
  });
}

/**
 * What the second ask tells the model to change in a refused slot, one
 * instruction per problem: the reason itself, turned into the edit that
 * removes it, so the rewrite is not the same scene asked for again.
 */
export function retryChanges(input: ImageBriefInput, item: { slot: string; problems: string[] }): string[] {
  const changes = new Set<string>();
  for (const problem of item.problems) {
    if (problem === OFF_TOPIC) {
      changes.add(
        `show what the article is about: name at least one of ${wordsFor(input, item.slot).join(", ")}, as a thing in the frame${
          input.look?.style === "custom" ? ", drawn with the look's motifs, never the motifs alone" : ""
        }`
      );
    } else if (problem.startsWith("the image style forbids")) {
      changes.add(`remove it: ${problem.replace(/^the image style forbids /, "")} must not be in the scene at all`);
    } else if (problem === "no hero scene was returned") {
      changes.add("write a hero scene; it is required");
    } else {
      changes.add(`replace "${problem}" with a physical object from the article's situation`);
    }
  }
  return [...changes];
}

function buildPrompt(input: ImageBriefInput, feedback: Candidate[]): string {
  const constraints = constraintsOf(input);
  const noPeople = styleForbids(constraints, "people");
  const deskAllowed =
    !noPeople && !styleForbids(constraints, "office scenes") && !styleForbids(constraints, "stock scenes");
  const outline = input.headings
    .map((h) => {
      const text = input.sections[h.id];
      return `- [${h.id}] ${"#".repeat(h.level)} ${h.text}${text ? `\n  ${text}` : ""}`;
    })
    .join("\n");

  const business = [
    input.businessName ? `Name: ${input.businessName}` : "",
    input.businessNiche ? `Niche: ${input.businessNiche}` : "",
    input.businessDescription ? `What it does: ${input.businessDescription}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const heroWords = wordsFor(input, "hero");
  const retry =
    feedback.length === 0
      ? ""
      : `

YOUR PREVIOUS PLAN WAS REJECTED. These scenes cannot be rendered:
${feedback
  .map(
    (item) =>
      `- [${item.slot}] ${item.brief ? `"${item.brief.scene}"` : "(missing)"} — problem: ${item.problems.join(", ")} — change: ${retryChanges(input, item).join("; ")}`
  )
  .join("\n")}
Write the whole plan again. For each rejected slot describe a DIFFERENT scene: ${noPeople ? "places, objects and motifs only" : "real people, places and objects only"}, none of the things named as problems, and do not mention those things even to say they are absent. An off-topic scene is replaced by one about this article's subject${deskAllowed ? ", or by a person working at a desk with a laptop" : ""}.`;

  return `You are an art director planning images for a blog article.

The business this article is published by:
${business || "(not described)"}

${lookSection(input, constraints)}
Article title: ${input.title}
Target keyword: ${input.keyword}
Excerpt: ${input.excerpt}

Sections (each is [headingId] level heading, then how the section begins):
${outline}

First decide "subject":
- "physical" when the business makes, sells or does something that exists in front of a camera: a shop, a restaurant, a clinic, a trade, a product you can hold, a place people go.
- "digital" when it is software, an online service, an API, a marketplace or advice with nothing physical of its own.

Plan:
- ALWAYS one hero image that captures the article's core idea. The hero is required; never omit it and never return null for it.
- ${
    input.maxInline === 0
      ? "NO in-article images. Return an empty inline list."
      : `Up to ${input.maxInline} in-article image(s) — YOU decide how many this article genuinely deserves, including none. Add one only where a picture makes a section easier to grasp: concrete, visual, physical sections earn images; abstract or purely procedural ones do not. Base each on what the section's text says, not on its heading alone. Never illustrate two sections that would get near-identical pictures, and never put more than one image in the same section. Use the exact headingId from the list.`
  }

Rules for every scene (write scenes in English):
- A scene is something that could be in front of a camera: ${noPeople ? "places, tools, materials, objects (NO people, no hands, no faces)" : "real people, places, tools, materials, objects"}, with a setting, a composition and a mood.
- The scene is about THIS article's subject, "${input.title}" (keyword: ${input.keyword}): it shows something the title or the keyword names, and its description names at least one of these words: ${heroWords.join(", ")} (an in-article scene may use its section heading's words instead). A scene that names none of them is refused. A florist, a café, a garden, a shop or any other business is NOT allowed unless the article is about that business, even when such businesses are among the publisher's customers.
${
    noPeople
      ? `- For a "physical" business: show the business's own world as the article describes it, without people: its products, its tools, its materials, its place.
- For a "digital" business: show the objects and motifs of the article's subject${deskAllowed ? "" : ", never a desk or an office"}, without people.`
      : deskAllowed
        ? `- For a "physical" business: show the business's own world as the article describes it: its workplace, its products, its customers, the work being done.
- For a "digital" business: show the person the article is about doing that work. A person working at a desk with a laptop or a monitor is fine: describe the screen as out of focus, showing only soft blurred shapes. A writer with a notebook beside a laptop: the situation of the article, not the software.`
        : `- For a "physical" business: show the business's own world as the article describes it: its products, its customers, the work being done, never an office.
- For a "digital" business: show the objects and motifs of the article's subject, never a desk, an office or a meeting.`
  }
- NEVER anything abstract or invented: nothing glowing, holographic, futuristic or floating, no brains, robots, networks, nodes, data streams, digital landscapes, icons or symbols, and no scene that "represents" or "symbolises" an idea. If the idea cannot be photographed, show a person or an object from the situation the article describes instead.
- NEVER anything that carries legible writing: no dashboards, apps, websites, user interfaces, charts, graphs, spreadsheets, calendars, planners, signs, posters, whiteboards, logos, text, words or numbers. A screen or monitor only for a "digital" business and only out of focus, with soft blurred shapes on it; a closed laptop or one seen from the side or behind is fine for anyone.
- Describe only what IS in the frame. Do not list what is absent.
- No style directives (no "photograph of", "illustration of", camera or art-style words) — style is applied elsewhere.
- The scene must make sense to a reader of THIS article; generic stock scenes ("business people shaking hands") are failures.
- alt: in ${input.language}, at most ${ALT_MAX_LENGTH} characters, naming only what the scene literally contains (who, what, where). Never "image of", never "representation of", never what the picture means.
- caption: only when it adds context beyond the alt; otherwise null.${retry}`;
}

export const imageBriefAgent: Agent<ImageBriefInput, ImageBriefOutput> = {
  name: "image-brief",
  version: 8,
  inputSchema: ImageBriefInput,
  outputSchema: ImageBriefOutput,

  async run(input, ctx: AgentContext): Promise<AgentResult<ImageBriefOutput>> {
    const llm = getLlmProvider(undefined, ctx.llmArm);
    const ask = (feedback: Candidate[]) =>
      llm.generateStructured(buildPrompt(input, feedback), LlmImageBriefOutput, {
        tier: "fast",
        temperature: 0.6,
        signal: ctx.signal,
      });

    const first = await ask([]);
    const usage = [first.usage];
    let subject = first.value.subject;
    let candidates = candidatesOf(first.value, input);

    // One more ask, and only when something failed: the second call is paid
    // for too, so a clean plan costs exactly one.
    const failed = candidates.filter((c) => c.problems.length > 0);
    if (failed.length > 0) {
      const second = await ask(failed);
      usage.push(second.usage);
      subject = second.value.subject;
      const retried = new Map(candidatesOf(second.value, input).map((c) => [c.slot, c]));
      // Slot by slot: a scene that was fine the first time is kept as it was;
      // a rejected one is replaced by its rewrite, acceptable or not.
      candidates = candidates.map((c) =>
        c.problems.length === 0 ? c : (retried.get(c.slot) ?? c)
      );
    }

    // A hero still refused after the second ask gets the one fixed desk
    // scene: a picture that fits a software article, never a florist.
    // Since 14 December 2026 for any refusal, not only an off-topic one:
    // that day a hero refused for "sticky notes" (signage) sent the article
    // out with its title card and an operator alert, when the desk scene
    // fit the style. Not when the style forbids what that scene shows ("no
    // people", "no office scenes"): the hero is then refused, never drawn
    // against the style, and the enrich step gives the article its title
    // card instead (lib/media/title-card.tsx).
    // When the style forbids the desk scene, the style's own fallback
    // (styleFallbackHero) stands in; the title card only when that fails
    // the checks too (2026-12-15).
    const fallbacks: ImageBriefOutput["fallbacks"] = [];
    const fallbackFits = styleProblems(FALLBACK_HERO_SCENE.scene, constraintsOf(input)).length === 0;
    const fallbackHero = fallbackFits ? { ...FALLBACK_HERO_SCENE } : styleFallbackHero(input, subject);
    candidates = candidates.map((c) => {
      if (c.slot !== "hero" || c.problems.length === 0 || !fallbackHero) return c;
      fallbacks.push({ slot: c.slot, scene: c.brief ? clampText(c.brief.scene, 600) : "", problems: c.problems });
      return { slot: c.slot, brief: { ...fallbackHero }, problems: [] };
    });

    const accepted = candidates.filter((c) => c.brief && c.problems.length === 0);
    const hero = accepted.find((c) => c.slot === "hero");
    const inline = accepted
      .filter((c) => c.slot !== "hero")
      .map((c) => ({ ...clampBrief(c.brief as LlmBriefValue), headingId: c.slot }));
    const rejected = candidates
      .filter((c) => c.problems.length > 0)
      .map((c) => ({
        slot: c.slot,
        scene: c.brief ? clampText(c.brief.scene, 600) : "",
        problems: c.problems,
      }));

    return {
      output: {
        subject,
        hero: hero?.brief ? clampBrief(hero.brief) : null,
        inline,
        rejected,
        fallbacks,
      },
      usage,
    };
  },
};
