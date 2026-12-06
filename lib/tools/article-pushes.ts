import { z } from "zod";
import { listArticlePushes, resolveArticlePush } from "@/lib/lifecycle/push-store";
import { listGrowthOpportunities, requestArticleGrowth } from "@/lib/lifecycle/grow-store";
import { defineTool, ToolError } from "./tool";

/**
 * Grow what Google already shows, and Push page 3 before it, as tools
 * (docs/LIFECYCLE.md; docs/API.md): the opportunities and what GTF changed
 * (`list_growth_opportunities`), the record of every growth and push
 * (`list_article_pushes`), one article improved now (`push_article`, the
 * modal's "Push this article"), and the answer to a proposal
 * (`resolve_article_push`, Today's "I added it" / "Dismiss"). Each handler
 * calls the function the routes call (lib/lifecycle/grow-store.ts,
 * push-store.ts).
 */

const After = z
  .object({
    start: z.string(),
    end: z.string(),
    days: z.number(),
    position: z.number().nullable().describe("Impression-weighted average position in the window; null when the article had no impression."),
    impressions: z.number(),
    clicks: z.number(),
    measuredAt: z.string(),
  })
  .nullable()
  .describe("Null until Search Console's data covers the window: not measured yet, never 0.");

const GrowActionView = z.object({
  action: z.enum(["title", "answer", "links", "faq"]).describe("title: headline, search title and description around the search; answer: 2 or 3 sentences under the headline; links: from the site's other pages; faq: questions from the page's other searches."),
  status: z
    .enum(["applied", "proposed", "not_delivered", "held", "skipped", "not_needed"])
    .describe("applied: live; proposed: for the person to add (the site takes no update); not_delivered: stored, the site refused; held: the fact gate refused it; skipped: nothing passed the checks; not_needed: the article already does it."),
  reason: z.string().nullable(),
  before: z.string().nullable(),
  after: z.string().nullable(),
});

const Outcome = z
  .object({
    page: z.object({
      start: z.string(),
      end: z.string(),
      days: z.number(),
      position: z.number().nullable(),
      impressions: z.number(),
      clicks: z.number(),
      ctr: z.number().nullable().describe("null with no impression, never 0."),
    }),
    query: z
      .object({ start: z.string(), end: z.string(), impressions: z.number(), clicks: z.number(), ctr: z.number().nullable(), position: z.number().nullable() })
      .nullable()
      .describe("The main search over Search Console's newest 7 days, when they all fall after the change; null when not measured."),
    measuredAt: z.string(),
  })
  .nullable()
  .describe("Growth only: the outcome 21 days after it went live. Null until then: not measured yet.");

export const PushView = z.object({
  id: z.string(),
  articleId: z.string(),
  program: z.enum(["push", "grow"]).describe("grow: Grow what Google already shows (since 2026-12-06); push: Push page 3's rows from before."),
  origin: z.enum(["sweep", "on_demand"]),
  status: z
    .enum(["selected", "proposed", "applied", "skipped", "failed", "dismissed"])
    .describe("selected: running. proposed: for the person to apply on their site. applied: live (by the platform, or marked by the person). skipped: not pushed, see skipReason."),
  skipReason: z.string().nullable(),
  mainQuery: z.string().nullable().describe("The Search Console query with the most impressions for the page over 28 days."),
  query: z.object({ impressions: z.number().nullable(), clicks: z.number().nullable(), position: z.number().nullable() }),
  before: z
    .object({
      start: z.string().nullable(),
      end: z.string().nullable(),
      position: z.number().nullable(),
      impressions: z.number().nullable(),
      clicks: z.number().nullable(),
    })
    .describe("The 28 days before the push, from Search Console."),
  links: z.array(
    z.object({
      fromArticleId: z.string(),
      fromUrl: z.string(),
      fromTitle: z.string(),
      anchor: z.string().nullable(),
      mode: z.enum(["existing", "sentence"]).nullable().describe("existing: the page's own words became the link; sentence: one short sentence added."),
      sentence: z.string().nullable(),
      status: z.enum(["applied", "proposed", "not_delivered", "skipped"]),
      reason: z.string().nullable(),
    })
  ),
  title: z.object({ old: z.string().nullable(), new: z.string().nullable() }).describe("The meta title (search results); the headline and the URL never change."),
  metaDescription: z.object({ old: z.string().nullable(), new: z.string().nullable() }),
  appliedBy: z.enum(["platform", "customer"]).nullable(),
  appliedAt: z.string().nullable(),
  after14: After,
  after28: After,
  opportunity: z
    .object({
      impressions: z.number(),
      clicks: z.number(),
      ctr: z.number().nullable(),
      position: z.number().nullable(),
      expectedCtr: z.number().nullable(),
      missedClicks: z.number().nullable(),
      score: z.number().nullable(),
      otherQueries: z.array(z.object({ query: z.string(), impressions: z.number(), clicks: z.number(), position: z.number().nullable() })),
    })
    .nullable()
    .describe("Growth only: the main search's numbers when chosen, the click-through rate its position should earn (expectedCtr, a fixed table), and the clicks it was missing over 28 days."),
  actions: z.array(GrowActionView).describe("Growth only: each action in order with what it changed; empty for a push."),
  headline: z.object({ old: z.string().nullable(), new: z.string().nullable() }).describe("The page's H1; new is null when it did not change."),
  after21: Outcome,
  line: z.string().nullable().describe("What Growth prints: 'Improved Dec 6: CTR 0% → 2.1%, position 7 → 6', 'outcome on Dec 27', 'Pushed Nov 16: 37 → 29', 'not measured yet'."),
  createdAt: z.string(),
});

export const listArticlePushesTool = defineTool({
  name: "list_article_pushes",
  title: "List article pushes",
  description:
    "The record of what GTF changed on the site's articles to win the clicks Google's impressions should bring, newest first: growths (program grow, daily since 2026-12-06: the actions title, answer, links and faq, each with its status and the text before and after, the main search's numbers when chosen, and the outcome 21 days after) and Push page 3's pushes before them (program push). Also the 28-day baseline, the links added (or proposed, for the person to add), the old and new search title, description and headline, and the position, impressions and clicks 14 and 28 days after (null until measured, never invented). Reads stored rows only.",
  input: z.object({
    articleId: z.string().uuid().optional(),
    status: z.enum(["selected", "proposed", "applied", "skipped", "failed", "dismissed"]).optional(),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  output: z.object({ pushes: z.array(PushView) }),
  scope: "read",
  paid: false,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    return { pushes: await listArticlePushes(ctx.client, ctx.businessId, input) };
  },
});

export const pushArticleTool = defineTool({
  name: "push_article",
  title: "Improve an article for its Google search now",
  description:
    "Grows one published article now, as the daily sweep would (Grow what Google already shows): its main Search Console search is read, and only what it needs is done, in order: a headline, search title (the search first) and description that say the search; 2 or 3 sentences answering it under the headline, from the article's own text; one link to it from up to 3 of the site's related pages; a short FAQ from the other searches that show it. Every text is checked (the search in it, lengths, no clickbait, no figure or year the article lacks) and the fact gate applies; the URL never changes. Where the site takes updates (webhook, WordPress with the post id) the changes are delivered; otherwise they are stored as a proposal. GTF already does this every day for the best opportunities: call it only when the person asks for one article. Needs Search Console; refused for an article improved in the last 21 days or changed in the last 14. At most two model calls; runs as a job (status 'selected' until it finishes).",
  input: z.object({ articleId: z.string().uuid() }),
  output: z.object({ push: PushView }),
  scope: "write",
  paid: true,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const result = await requestArticleGrowth({ admin: ctx.admin(), userId: ctx.userId, businessId: ctx.businessId, articleId: input.articleId });
    if (!result.ok) throw new ToolError(result.code === "not_found" ? "not_found" : "invalid_state", result.error, result.status);
    return { push: result.push };
  },
});

export const resolveArticlePushTool = defineTool({
  name: "resolve_article_push",
  title: "Answer a push proposal",
  description:
    "Answers a proposed push (one the site could not take as an update): action 'applied' once the person added the links and title on their site (the measurement starts that day), or 'dismissed'. Only a push in status 'proposed'.",
  input: z.object({ pushId: z.string().uuid(), action: z.enum(["applied", "dismissed"]) }),
  output: z.object({ push: PushView }),
  scope: "write",
  paid: false,
  owns: { pushId: "article_pushes" },
  async handler(ctx, input) {
    const result = await resolveArticlePush({ admin: ctx.admin(), userId: ctx.userId, businessId: ctx.businessId, pushId: input.pushId, action: input.action });
    if (!result.ok) throw new ToolError(result.code === "not_found" ? "not_found" : "invalid_state", result.error, result.status);
    return { push: result.push };
  },
});

const OpportunityView = z.object({
  articleId: z.string(),
  title: z.string(),
  keyword: z.string(),
  publishedUrl: z.string().nullable(),
  state: z
    .enum(["waiting", "growing", "not_eligible"])
    .describe("waiting: GTF grows it on a coming day (at most 2 a site a day, the largest first); growing: changed in the last 21 days, being measured; not_eligible: left out, reason says why."),
  reason: z.string().nullable(),
  query: z.string().nullable().describe("The search the page gets most impressions for over 28 days; null when Search Console lists none (not measured)."),
  impressions: z.number().nullable(),
  clicks: z.number().nullable(),
  ctr: z.number().nullable().describe("clicks / impressions; null when not measured, never 0 for that."),
  position: z.number().nullable(),
  expectedCtr: z.number().nullable().describe("What its position should earn, from a fixed table (docs/LIFECYCLE.md); waiting items only."),
  missedClicks: z.number().nullable().describe("impressions × (expected − actual CTR): the clicks it misses over 28 days; waiting items only."),
  score: z.number().nullable().describe("missedClicks, half weight at positions 21 to 40: the order GTF grows them in."),
  latest: PushView.nullable().describe("Its newest growth or push: what GTF changed, when, and the outcome."),
});

export const listGrowthOpportunitiesTool = defineTool({
  name: "list_growth_opportunities",
  title: "List growth opportunities",
  description:
    "Grow what Google already shows: every published article with the search Google shows it for most, its impressions, clicks, CTR against what its position should earn, and its state: waiting (GTF improves it on a coming day, at most 2 a site a day, the largest opportunity first), growing (changed in the last 21 days, with what changed and, after 21 days, the outcome), or not eligible (with the reason: top 3, too few impressions, not measured…). Also how many wait, the Autopilot cadence they set (one new article every 2 days while 5 or more wait), and how many articles GTF improved today. GTF does all of this itself, every day: report it, never ask the person to edit titles or pages by hand. Reads stored rows only.",
  input: z.object({ limit: z.number().int().min(1).max(200).default(50) }),
  output: z.object({
    state: z.enum(["no_search_console", "ready"]).describe("no_search_console: nothing to measure from; connect Search Console."),
    waiting: z.number().nullable(),
    cadenceDays: z.number().describe("Autopilot writes one new article every this many days."),
    improvedToday: z.number().describe("Articles GTF improved today (UTC)."),
    dailyCap: z.number(),
    items: z.array(OpportunityView),
  }),
  scope: "read",
  paid: false,
  async handler(ctx, input) {
    return listGrowthOpportunities(ctx.admin(), ctx.businessId, { limit: input.limit });
  },
});

export const ARTICLE_PUSH_TOOLS = [listGrowthOpportunitiesTool, listArticlePushesTool, pushArticleTool, resolveArticlePushTool] as const;
