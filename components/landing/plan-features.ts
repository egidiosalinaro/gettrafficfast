import { engineNames, type AnswerEngine } from "@/components/landing/engines";

/**
 * What the one plan includes, as data: the price card on the landing and
 * /pricing (components/landing/plan-card.tsx) renders it, /about lists it,
 * /llms.txt writes it out and /pricing's SoftwareApplication JSON-LD states
 * it as `featureList`. One list, so none of them can describe a product the
 * others do not.
 *
 * Every line is something the product actually does today. A feature that
 * is planned belongs in the roadmap, not here.
 */

export interface PlanGroup {
  title: string;
  features: string[];
}

/**
 * The feature list, grouped the way the landing presents the product. The
 * AI answers line names only the engines this deployment asks; with none on,
 * it is left out rather than promised.
 */
export function planGroups(engines: readonly AnswerEngine[]): PlanGroup[] {
  const aiAnswers =
    engines.length > 0
      ? [
          `Your prompts asked of ${engineNames(engines)}, sampled, one rate per engine`,
          "The sources and competitors each engine cited instead of you",
          "Citation checks on every published article",
        ]
      : ["Citation checks on published articles, once an answer engine is on"];
  return [
    {
      title: "Replies",
      features: [
        "Daily threads on Reddit, X, LinkedIn, Hacker News, Quora, GitHub, Indie Hackers and DEV",
        "Reply drafts in your voice, with no product name and no link",
        "Original Reddit posts, and articles for LinkedIn and DEV",
        "You post them yourself, or with one press on X where X allows it",
        "Views, likes and followers your replies on X brought",
      ],
    },
    {
      title: "SEO",
      features: [
        "A keyword plan built from your site, with model-estimated volume and difficulty",
        "One article a day, planned against the current Google results, 900 to 1,500 words",
        "Images in the style you pick, and a YouTube video when one fits",
        "Internal links to your other articles, placed automatically",
        "Auto-publishing to WordPress, or to any platform via webhook",
        "Autopilot: keeps the calendar filled so no day goes empty",
        "Articles that slip are rewritten; pages stuck on page 2 or 3 get a sharper title and links from your best pages",
        "Google rank, Search Console clicks and impressions, and indexing status",
      ],
    },
    { title: "AI answers", features: aiAnswers },
  ];
}

/** Every feature line, in the order the card prints them: the JSON-LD's featureList. */
export function planFeatureList(engines: readonly AnswerEngine[]): string[] {
  return planGroups(engines).flatMap((group) => group.features);
}
