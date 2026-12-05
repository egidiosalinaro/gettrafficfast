import { z } from "zod";
import { HINTS } from "@/lib/api-errors";
import { requestArticleGeneration } from "@/lib/articles/generate-now";
import { publishArticleNow, type PublishIssue, type PublishNowResult } from "@/lib/articles/publish-now";
import { resettleArticle } from "@/lib/articles/resettle";
import { ArticleEdit, editArticle } from "@/lib/articles/edit";
import { latestRevisionOf, revisionView } from "@/lib/articles/revisions";
import { RevisionViewSchema } from "./article-versions";
import { JobView, WaitSeconds, readJob, runJobWithin } from "./jobs";
import { defineTool, ToolError } from "./tool";
import { reportJobCost } from "./usage";

/**
 * Producing and publishing an article, as tools: the calendar's
 * "Generate now" / "Regenerate" and "Publish".
 *
 * Each handler calls the function the screen's route calls
 * (lib/articles/generate-now.ts, lib/articles/publish-now.ts) and maps its
 * result; none holds a rule of its own. The runner has already checked the
 * key's scopes, the site, that `articleId` is an article of this account and
 * this site (`owns`), the paywall, and the key's limits.
 *
 * `publish_article` and `update_article` are the tools that write to the
 * customer's own site. Each takes the `write` scope like every change, `confirm: true` on every
 * call (the person's yes to that publication), and, for an article waiting
 * in `needs_review`, `acknowledgeQualityIssues: true`: the override a person makes on the
 * screen by pressing Publish after reading the quality report, said out
 * loud. Nothing here posts on X, Reddit or anywhere but the site's own
 * connected destination.
 */

/** Under the REST and MCP routes' 120 s, as a draft is (lib/tools/replies.ts). */
const GENERATE_BUDGET_MS = 105_000;

const ArticleId = z.string().uuid().describe("An article's id, from the calendar.");

// ── Generating (paid) ───────────────────────────────────────────────────────

export const generateArticle = defineTool({
  name: "generate_article",
  title: "Generate an article",
  description:
    "Writes one article on the calendar now, as Generate now / Regenerate does: research, outline, writing, the quality gates (the fact gate among them), then images (a durable job, several model calls). instructions (optional, up to 2,000 characters) tell the writer what to change, what to keep and which facts to respect; they are guidance, never a source: a feature or figure is written only when Facts for articles, About you or the business profile state it. On a PUBLISHED article it never touches the live page: the rewrite becomes a new version waiting for the person (pendingRevision, with the checks it failed in holdReasons), shown in the article's modal as New version ready; apply_article_revision publishes it after the person's yes, discard_article_revision throws it away. If a production job for it is already queued or running, reports that one instead of starting another. Answers with the job after waiting up to waitSeconds; it keeps running after that, and get_job says how it ended (list_article_versions then shows the pending version). On an article not yet published, generating publishes nothing itself: the daily run publishes a generated article on its date, and publish_article publishes it now.",
  input: z.object({
    articleId: ArticleId,
    instructions: z
      .string()
      .trim()
      .max(2000, "instructions are at most 2,000 characters.")
      .optional()
      .describe("What the person wants from this rewrite: what to change, what to keep, facts to respect. Guidance for the writer, never a source of facts."),
    waitSeconds: WaitSeconds,
  }),
  output: z.object({
    jobId: z.string().nullable(),
    status: z.string().describe("The job's status: pending, running, completed or failed."),
    alreadyRunning: z.boolean(),
    job: JobView.nullable(),
    articleStatus: z
      .string()
      .nullable()
      .describe("The article's status now: generating, generated, needs_review (the gates want a look), failed, …; a published article being rewritten reads generating, then published again."),
    revision: z.boolean().describe("True when the article is published: the rewrite becomes a version waiting for the person, the live page is unchanged."),
    pendingRevision: RevisionViewSchema.nullable().describe(
      "The new version once it is written (status pending; holdReasons are the checks it failed), or still being written (status writing); a failed one says why in error. Null for an article not published."
    ),
  }),
  scope: "write",
  paid: true,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const admin = ctx.admin();
    const started = await requestArticleGeneration({
      supabase: ctx.client,
      admin,
      userId: ctx.userId,
      businessId: ctx.businessId,
      articleId: input.articleId,
      instructions: input.instructions,
    });
    if (!started.ok) {
      if (started.code === "invalid_input") throw new ToolError("invalid_input", started.error, 400);
      if (started.code === "failed") throw new Error(started.error);
      if (started.code === "overlapping") {
        throw new ToolError(
          "invalid_state",
          started.error,
          409,
          "GetTrafficFast keeps one article per topic and resolves overlaps on its own; list_duplicate_keywords shows the overlap status. Nothing needs doing on the site."
        );
      }
      throw started.code === "not_found"
        ? new ToolError("not_found", "No article with that articleId on this site.", 404)
        : new ToolError(
            "invalid_state",
            started.error,
            409,
            "Only a queued, failed, generated, needs_review or published article can be generated."
          );
    }

    if (!started.alreadyRunning) {
      await runJobWithin(admin, started.jobId, { budgetMs: GENERATE_BUDGET_MS, waitMs: input.waitSeconds * 1000 });
    }
    const job = started.jobId ? await readJob(ctx.client, ctx.businessId, started.jobId) : null;
    if (!started.alreadyRunning) await reportJobCost(ctx.reportCost, admin, job);

    const { data: article } = await ctx.client
      .from("articles")
      .select("status")
      .eq("id", input.articleId)
      .eq("business_id", ctx.businessId)
      .maybeSingle();

    const revision = started.revision
      ? await latestRevisionOf(admin, { userId: ctx.userId, businessId: ctx.businessId, articleId: input.articleId })
      : null;

    return {
      jobId: started.jobId,
      status: job?.status ?? "running",
      alreadyRunning: started.alreadyRunning,
      job,
      articleStatus: (article?.status as string | undefined) ?? null,
      revision: started.revision,
      pendingRevision: revision ? revisionView(revision) : null,
    };
  },
});

// ── Publishing (the one tool that writes to the customer's site) ────────────

function issuesLine(issues: PublishIssue[] | undefined): string {
  const list = (issues ?? []).map((i) => i.message).filter(Boolean);
  return list.length ? ` What the checks found: ${list.join("; ").slice(0, 1000)}` : "";
}

/** The function's refusal as the API's error. */
function publishRefusal(result: Extract<PublishNowResult, { ok: false }>): ToolError {
  switch (result.code) {
    case "not_found":
      return new ToolError("not_found", "No article with that articleId on this site.", 404);
    case "acknowledge_required":
      return new ToolError(
        "invalid_input",
        `${result.error}${issuesLine(result.issues)}`,
        400,
        "Read the issues; to publish it as it is, call publish_article again with acknowledgeQualityIssues: true. generate_article rewrites it instead."
      );
    case "needs_review":
      return new ToolError(
        "invalid_state",
        `${result.error} It was moved to needs_review and nothing was published.${issuesLine(result.issues)}`,
        409,
        "To publish it anyway, call publish_article with acknowledgeQualityIssues: true; generate_article rewrites it instead."
      );
    case "no_content":
      return new ToolError("invalid_state", `${result.error}${issuesLine(result.issues)}`, 409, "Call generate_article.");
    case "still_producing":
      return new ToolError("invalid_state", result.error, 409, "Poll get_job until production completes, then publish.");
    case "no_destination":
      return new ToolError("prerequisite_missing", result.error, 409, HINTS.integrations);
    case "delivery_failed":
      return new ToolError("delivery_failed", result.error, 502, HINTS.integrations);
    case "overlapping":
      return new ToolError(
        "invalid_state",
        result.error,
        409,
        "GetTrafficFast keeps one article per topic and resolves overlaps on its own; list_duplicate_keywords shows the overlap status. Nothing needs doing on the site."
      );
    case "no_site":
    case "not_publishable":
    default:
      return new ToolError("invalid_state", result.error, 409);
  }
}

export const publishArticle = defineTool({
  name: "publish_article",
  title: "Publish an article",
  description:
    "Publishes one generated article to the site's connected destination (WordPress, the webhook) now, as Publish does on the calendar; a published article is republished, updating its post. It writes to the customer's live site (as update_article does for a title): it needs the write scope and confirm: true, the person's yes to this publication. An article that fails the quality checks is moved to needs_review instead of being published; publishing one from needs_review overrides the checks and needs acknowledgeQualityIssues: true. Republishing a published article sends its current version again; a rewritten version waiting for review is published with apply_article_revision instead. Answers with the live URL.",
  input: z.object({
    articleId: ArticleId,
    confirm: z
      .literal(true, { error: "confirm must be true: this publishes the article on the live site." })
      .describe("Must be true: this puts the article on the customer's live site."),
    acknowledgeQualityIssues: z
      .boolean()
      .default(false)
      .describe("True to publish an article waiting in needs_review despite the quality checks it failed, as pressing Publish on it does."),
  }),
  output: z.object({
    articleId: z.string(),
    url: z.string().describe("The live URL of the published post."),
    republished: z.boolean().describe("True when the article was already published and its post was updated."),
  }),
  scope: "write",
  publishes: true,
  paid: false,
  requiresSubscription: true,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const result = await publishArticleNow({
      admin: ctx.admin(),
      userId: ctx.userId,
      businessId: ctx.businessId,
      articleId: input.articleId,
      acknowledgeQualityIssues: input.acknowledgeQualityIssues,
    });
    if (!result.ok) throw publishRefusal(result);
    return { articleId: input.articleId, url: result.url, republished: result.republished };
  },
});

// ── Re-settling a held article (free) ───────────────────────────────────────

export const resettleArticleTool = defineTool({
  name: "resettle_article",
  title: "Re-check a held article",
  description:
    "Re-checks one article waiting in needs_review under the current rules, from what is stored and without calling a model: the deterministic quality gates run again on the stored document (with Facts for articles, About you and the research the production job stored), the stored audit findings are read again (only an invented fact, a wrong link, a factual error or unsafe content holds an article; the author's own figures never do), and the hold is decided again. Asks no model. Publishes nothing: an article with no reason left becomes generated and the daily run publishes it on its date; one still held stays needs_review with its reasons brought up to date. generate_article rewrites it instead (AI work, counted against the daily caps).",
  input: z.object({ articleId: ArticleId }),
  output: z.object({
    articleId: z.string(),
    status: z.enum(["generated", "needs_review"]).describe("The article's status now."),
    changed: z.boolean().describe("True when the status or the recorded reasons changed."),
    reasons: z.array(z.string()).describe("Why it is still held, as the calendar shows it; empty when it became generated."),
    previousReasons: z.array(z.string()).describe("Why it was held before this call."),
    evidenceFound: z
      .boolean()
      .describe("False when the research it was written from could not be read back: figures are then checked against Facts for articles alone."),
  }),
  scope: "write",
  paid: false,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const result = await resettleArticle({
      admin: ctx.admin(),
      userId: ctx.userId,
      businessId: ctx.businessId,
      articleId: input.articleId,
    });
    if (!result.ok) {
      throw result.code === "not_found"
        ? new ToolError("not_found", result.error, 404)
        : new ToolError("invalid_state", result.error, 409, "generate_article rewrites the article instead.");
    }
    const { articleId, status, changed, reasons, previousReasons, evidenceFound } = result;
    return { articleId, status, changed, reasons, previousReasons, evidenceFound };
  },
});

// ── Editing a written or published article (free; changes the live site) ────

export const updateArticle = defineTool({
  name: "update_article",
  title: "Edit an article's text, title and description",
  description:
    "Changes a written or published article's title (the headline, the page's H1), its search title (the <title> search results show), its meta description and, with bodyMarkdown, its whole body (the person's own corrected text, pasted as Markdown or HTML), as the article modal's Edit does. A pasted body is applied as written after the same cleaning every article gets; the checks run on it (the fact gate among them: a feature, channel, integration, price or rating the site's Facts for articles, About you and business profile do not state, a company no source names) and their findings come back in warnings, for you to tell the person: they do not stop it. The current version is archived first (article_versions), the new one stored, and a published article's post is updated on the site's connected destination (the webhook: all three; WordPress with the post id: the headline and the description, WordPress building the search title from the headline unless an SEO plugin sets one). Where the destination cannot update the post (none connected, or a WordPress post without its id) the change is kept here and the answer says so in `destination` and `message`. The address (slug) never changes: it is the page's identity. It changes the customer's live site, so it needs the write scope and confirm: true, the person's yes to this change: ask them first. Use it when the person wants a title fixed now, or has a corrected text ready (theirs, or one you drafted with them from their facts): never tell them to edit their site by hand. restore_article_version puts back an earlier version instead; overlapping articles are fixed by GetTrafficFast's own daily run and need no edit.",
  input: z.object({
    articleId: ArticleId,
    title: ArticleEdit.shape.title,
    metaTitle: ArticleEdit.shape.metaTitle,
    metaDescription: ArticleEdit.shape.metaDescription,
    bodyMarkdown: ArticleEdit.shape.bodyMarkdown,
    confirm: z
      .literal(true, { error: "confirm must be true: this changes the article on the live site." })
      .describe("Must be true: the person's yes to changing this article on their live site."),
  }),
  output: z.object({
    articleId: z.string(),
    changed: z.array(z.enum(["title", "metaTitle", "metaDescription", "body"])).describe("The fields that changed."),
    title: z.string(),
    metaTitle: z.string().nullable(),
    metaDescription: z.string().nullable(),
    destination: z
      .enum(["updated", "not_delivered", "cannot_update", "no_destination", "not_live"])
      .describe(
        "updated: the live post was updated. not_delivered: the site refused the update; it is stored and the next delivery carries it. cannot_update: the destination cannot update this post (a WordPress post without its id). no_destination: no destination connected. not_live: not published yet; it goes out with the change."
      ),
    destinationType: z.string().nullable(),
    message: z.string().describe("What happened, in the words the screen uses."),
    warnings: z
      .array(z.string())
      .describe("What the checks found in a pasted body, in words (applied all the same: it is the person's text). Tell the person; empty when nothing was found or no body was given."),
  }),
  scope: "write",
  publishes: true,
  paid: false,
  requiresSubscription: true,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const { articleId, confirm: _confirm, ...edit } = input;
    void _confirm;
    const result = await editArticle({ admin: ctx.admin(), userId: ctx.userId, businessId: ctx.businessId, articleId, edit });
    if (!result.ok) {
      if (result.code === "not_found") throw new ToolError("not_found", "No article with that articleId on this site.", 404);
      if (result.code === "invalid_input") throw new ToolError("invalid_input", result.error, 400);
      if (result.code === "invalid_state") throw new ToolError("invalid_state", result.error, 409);
      throw new Error(result.error);
    }
    const { ok: _ok, ...edited } = result;
    void _ok;
    return edited;
  },
});

export const ARTICLE_PRODUCE_TOOLS = [generateArticle, publishArticle, resettleArticleTool, updateArticle] as const;
