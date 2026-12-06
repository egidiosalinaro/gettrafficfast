import { z } from "zod";
import { applyRevision, discardRevision, listVersions, openRevisionOf, restoreVersion, revisionView } from "@/lib/articles/revisions";
import { defineTool, ToolError } from "./tool";

/**
 * A published article's versions, as tools: the new version a rewrite
 * leaves waiting (docs/LIFECYCLE.md, "Regenerating a live article"), and
 * the archived versions a person can go back to. The article modal's "New
 * version ready" and "Versions" call the same functions
 * (lib/articles/revisions.ts) through their routes.
 *
 * apply_article_revision and restore_article_version change the live site:
 * the write scope, `confirm: true` on every call. discard_article_revision
 * and list_article_versions change nothing on the site.
 */

const ArticleId = z.string().uuid().describe("An article's id, from the calendar.");

export const RevisionViewSchema = z.object({
  id: z.string(),
  status: z
    .enum(["writing", "pending", "failed", "published", "discarded"])
    .describe("writing: being written. pending: waiting for the person. failed: the rewrite produced nothing usable (error). published, discarded: decided."),
  createdAt: z.string(),
  title: z.string().nullable(),
  metaTitle: z.string().nullable(),
  metaDescription: z.string().nullable(),
  holdReasons: z
    .array(z.string())
    .describe("The checks the new version failed, in words (an unsupported claim, a company no source names, a figure with no source…). Empty when it passed. Publishing it then needs acknowledgeQualityIssues: true."),
  instructions: z.string().nullable().describe("The instructions the rewrite was given."),
  error: z.string().nullable(),
  wordCount: z.number().nullable(),
});

const Destination = z
  .enum(["updated", "not_delivered", "cannot_update", "no_destination", "not_live"])
  .describe(
    "updated: the live post was updated. not_delivered: the site refused the update; it is stored and the next delivery carries it. cannot_update: the destination cannot update this post (a WordPress post without its id). no_destination: no destination connected. not_live: not published yet."
  );

function refusal(result: { code: string; error: string; status: number }): ToolError | Error {
  if (result.code === "not_found") return new ToolError("not_found", result.error, 404);
  if (result.code === "invalid_input") return new ToolError("invalid_input", result.error, 400);
  if (result.code === "acknowledge_required") {
    return new ToolError(
      "invalid_input",
      result.error,
      400,
      "Tell the person what the checks found. To publish it as it is, call again with acknowledgeQualityIssues: true after their yes; generate_article with instructions writes another version; update_article with bodyMarkdown applies a corrected text."
    );
  }
  if (result.code === "invalid_state") return new ToolError("invalid_state", result.error, 409);
  return new Error(result.error);
}

export const listArticleVersions = defineTool({
  name: "list_article_versions",
  title: "List an article's versions",
  description:
    "The versions of one article: the new version a rewrite left waiting for review (pendingRevision: title, the checks it failed, the instructions it was given), and every archived version, newest first. Each archived version is the article as it was before the change its kind names: regenerate (a rewritten version published), edit (a title or text change by the owner), push (Push page 3), grow (Grow what Google already shows: a title, an answer under the headline, a FAQ, or a link from another page), overlap_fix, refresh, restore, back_link. restore_article_version puts one back. Reads stored rows: nothing changes.",
  input: z.object({
    articleId: ArticleId,
    limit: z.number().int().min(1).max(100).default(30).describe("Archived versions to return, newest first."),
  }),
  output: z.object({
    articleId: z.string(),
    pendingRevision: RevisionViewSchema.nullable(),
    versions: z.array(
      z.object({
        id: z.string(),
        version: z.number().describe("The version's number, for restore_article_version."),
        createdAt: z.string().describe("When it was replaced."),
        kind: z.enum(["regenerate", "edit", "push", "grow", "overlap_fix", "refresh", "restore", "back_link", "other"]),
        reason: z.string().nullable().describe("The change that replaced it, as recorded."),
        title: z.string().nullable().describe("Its headline."),
        wordCount: z.number().nullable(),
      })
    ),
  }),
  scope: "read",
  paid: false,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const admin = ctx.admin();
    const params = { admin, userId: ctx.userId, businessId: ctx.businessId, articleId: input.articleId };
    const versions = await listVersions({ ...params, limit: input.limit });
    if (!versions) throw new ToolError("not_found", "No article with that articleId on this site.", 404);
    const open = await openRevisionOf(admin, params);
    return { articleId: input.articleId, pendingRevision: open ? revisionView(open) : null, versions };
  },
});

export const applyArticleRevision = defineTool({
  name: "apply_article_revision",
  title: "Publish an article's new version",
  description:
    "Publishes the new version a rewrite (generate_article on a published article) left waiting, as the article modal's Publish this version does: the live version is archived first, the new one stored, and the post updated on the site's connected destination. A version that failed checks (holdReasons in list_article_versions) needs acknowledgeQualityIssues: true: tell the person what was found first. It changes the customer's live site: the write scope and confirm: true, the person's yes to this version.",
  input: z.object({
    articleId: ArticleId,
    confirm: z
      .literal(true, { error: "confirm must be true: this replaces the article on the live site." })
      .describe("Must be true: the person's yes to putting this version on their live site."),
    acknowledgeQualityIssues: z
      .boolean()
      .default(false)
      .describe("True to publish a version that failed checks, after the person has read them and said yes."),
  }),
  output: z.object({
    articleId: z.string(),
    revisionId: z.string(),
    title: z.string(),
    destination: Destination,
    destinationType: z.string().nullable(),
    message: z.string().describe("What happened, in the words the screen uses."),
  }),
  scope: "write",
  publishes: true,
  paid: false,
  requiresSubscription: true,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const result = await applyRevision({
      admin: ctx.admin(),
      userId: ctx.userId,
      businessId: ctx.businessId,
      articleId: input.articleId,
      acknowledgeQualityIssues: input.acknowledgeQualityIssues,
    });
    if (!result.ok) throw refusal(result);
    const { ok: _ok, ...applied } = result;
    void _ok;
    return applied;
  },
});

export const discardArticleRevision = defineTool({
  name: "discard_article_revision",
  title: "Discard an article's new version",
  description:
    "Throws away the new version a rewrite left waiting, as the article modal's Discard does. The live article does not change. generate_article writes another one.",
  input: z.object({ articleId: ArticleId }),
  output: z.object({ articleId: z.string(), revisionId: z.string(), discarded: z.literal(true) }),
  scope: "write",
  paid: false,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const result = await discardRevision({ admin: ctx.admin(), userId: ctx.userId, businessId: ctx.businessId, articleId: input.articleId });
    if (!result.ok) throw refusal(result);
    return { articleId: input.articleId, revisionId: result.revisionId, discarded: true as const };
  },
});

export const restoreArticleVersion = defineTool({
  name: "restore_article_version",
  title: "Restore an earlier version of an article",
  description:
    "Puts an archived version of an article back (its version number from list_article_versions), as Restore in the article modal's Versions does: the current version is archived first, so nothing is lost, and a published article's post is updated on the site's connected destination. The address (slug) does not change. Use it when a live article was changed for the worse: never tell the person to edit their site by hand. It changes the customer's live site: the write scope and confirm: true, the person's yes.",
  input: z.object({
    articleId: ArticleId,
    version: z.number().int().min(1).describe("The number of the archived version to put back, from list_article_versions."),
    confirm: z
      .literal(true, { error: "confirm must be true: this replaces the article on the live site." })
      .describe("Must be true: the person's yes to putting this version back on their live site."),
  }),
  output: z.object({
    articleId: z.string(),
    restoredVersion: z.number(),
    title: z.string(),
    destination: Destination,
    destinationType: z.string().nullable(),
    message: z.string(),
  }),
  scope: "write",
  publishes: true,
  paid: false,
  requiresSubscription: true,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    const result = await restoreVersion({
      admin: ctx.admin(),
      userId: ctx.userId,
      businessId: ctx.businessId,
      articleId: input.articleId,
      version: input.version,
    });
    if (!result.ok) throw refusal(result);
    const { ok: _ok, ...restored } = result;
    void _ok;
    return restored;
  },
});

export const ARTICLE_VERSION_TOOLS = [listArticleVersions, applyArticleRevision, discardArticleRevision, restoreArticleVersion] as const;
