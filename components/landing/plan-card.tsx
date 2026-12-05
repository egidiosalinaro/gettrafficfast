import type { ReactNode } from "react";
import { engineNames, type AnswerEngine } from "@/components/landing/engines";

/**
 * The one plan, in one place.
 *
 * The landing section and /pricing used to carry two hand-maintained copies of
 * this block, which is how they ended up advertising features the product does
 * not have. There is a single price and a single feature list; the only thing
 * that differs between the two pages is the button, so that is the only thing
 * passed in.
 *
 * Every line below is something the product actually does today. A feature
 * that is planned belongs in the roadmap, not on the price card.
 */

// The numbers live in lib/plan.ts, shared with the metadata and JSON-LD.
import { PLAN_NAME, PLAN_PRICE_USD, TRIAL_DAYS } from "@/lib/plan";
import { planTermsLine } from "@/lib/seo/json-ld";
export { PLAN_NAME, PLAN_PRICE_USD, TRIAL_DAYS };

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

export function PlanCard({
  action,
  engines,
  headingLevel = "h3",
}: {
  /** The button: a link on the landing, the real checkout on /pricing. */
  action: ReactNode;
  /** The answer engines this server asks, from `enabledAnswerEngines()`. */
  engines: readonly AnswerEngine[];
  headingLevel?: "h2" | "h3";
}) {
  const Heading = headingLevel;

  return (
    <div className="bg-card border-2 border-primary rounded-xl p-8 mb-8">
      <div className="flex flex-col md:flex-row items-center justify-between mb-8 gap-6">
        <div className="flex-1">
          <span className="text-sm text-muted-foreground">1 website</span>
          <Heading className="text-2xl font-bold mb-2">{PLAN_NAME}</Heading>
          <p className="text-foreground/70 text-sm">
            Everything the product does, for one site. There is no other plan.
          </p>
        </div>
        <div className="text-center md:text-right">
          <div className="flex items-baseline justify-center md:justify-end gap-2">
            <span className="text-4xl font-bold">${PLAN_PRICE_USD}</span>
            <span className="text-muted-foreground">/month</span>
          </div>
          <div className="mt-4">{action}</div>
          <p className="text-xs text-muted-foreground mt-2">
            {/* The same line the /pricing Offer JSON-LD states (lib/seo/json-ld.ts). */}
            {planTermsLine()}
          </p>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-3">
        {planGroups(engines).map((group) => (
          <div key={group.title}>
            <h4 className="font-semibold mb-3">{group.title}</h4>
            <ul className="space-y-2">
              {group.features.map((feature) => (
                <li key={feature} className="flex items-start gap-2">
                  <span className="text-green-600 dark:text-green-400">✓</span>
                  <span className="text-sm">{feature}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <p className="mt-8 pt-6 border-t text-center text-sm text-muted-foreground">
        Replies, articles and AI answer checks in one subscription, plus email
        support from the person who builds it.
      </p>
    </div>
  );
}
