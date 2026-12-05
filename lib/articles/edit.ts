import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { CanonicalArticle } from "@/lib/content/types";
import { hasActiveJob } from "@/lib/jobs/queue";
import { PRODUCE_ARTICLE } from "@/lib/jobs/workflows/produce-article";
import { REFRESH_ARTICLE } from "@/lib/jobs/workflows/refresh-article";
import { FIX_OVERLAP } from "@/lib/keywords/overlap-fixes";
import { PUSH_ARTICLE } from "@/lib/lifecycle/push-store";
import { canonicalMetaDescription, canonicalMetaTitle, withDateModified } from "@/lib/publishing/seo";
import { canUpdate, canUpdateMeta, LIVE_ARTICLE_COLUMNS, siteDestination, updateLiveArticle, type LiveArticleRow } from "./live-update";

/**
 * A person's edit of an article's title (the headline, the H1), its meta
 * title and its meta description: the article modal's Edit and the
 * `update_article` tool (docs/LIFECYCLE.md, "Changing a live article").
 *
 * The edit goes through the one update path (lib/articles/live-update.ts):
 * the current document is archived in `article_versions`, the new one
 * stored, and a published article's post updated on the site's
 * destination. A destination that cannot take the update keeps the stored
 * change, and the answer says so in words.
 *
 * The slug is not editable: it is the article's address. Changing it moves
 * the page, so the Search Console history, the rank history, the links the
 * site's other articles hold and every link from outside point at the old
 * address; a webhook receiver has no rule to redirect it. A new address is a
 * new page, which is what a redirect exists for, and that is the site's
 * owner's decision on their own hosting, not an edit here.
 *
 * Every query runs on the service role (article_versions has no insert
 * policy for users, the delivery writes publish_attempts), so ownership is
 * stated in each: the user and the site.
 */

import { META_DESCRIPTION_MAX, META_DESCRIPTION_MIN, META_TITLE_MAX, META_TITLE_MIN, TITLE_MAX, TITLE_MIN } from "./edit-limits";

export { META_DESCRIPTION_MAX, META_DESCRIPTION_MIN, META_TITLE_MAX, META_TITLE_MIN, TITLE_MAX, TITLE_MIN };

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

function text(field: string, min: number, max: number) {
  return z
    .string()
    .transform(collapse)
    .pipe(
      z
        .string()
        .min(min, `${field} needs at least ${min} characters.`)
        .max(max, `${field} is at most ${max} characters.`)
        .refine((v) => !/[<>]/.test(v), `${field} is plain text: no < or >.`)
    );
}

/** What a person may change; at least one field. */
export const ArticleEdit = z
  .object({
    title: text("The title", TITLE_MIN, TITLE_MAX)
      .optional()
      .describe(`The headline (the page's H1, and WordPress's post title), ${TITLE_MIN} to ${TITLE_MAX} characters.`),
    metaTitle: text("The search title", META_TITLE_MIN, META_TITLE_MAX)
      .optional()
      .describe(`The title search results show (the <title> tag), ${META_TITLE_MIN} to ${META_TITLE_MAX} characters.`),
    metaDescription: text("The description", META_DESCRIPTION_MIN, META_DESCRIPTION_MAX)
      .optional()
      .describe(`The description search results show, ${META_DESCRIPTION_MIN} to ${META_DESCRIPTION_MAX} characters.`),
  })
  .strict();
export type ArticleEdit = z.output<typeof ArticleEdit>;

const EDITABLE = ["published", "generated", "needs_review"];

/**
 * Where the change went:
 *  - `updated`: the live post was updated;
 *  - `not_delivered`: the site refused the update; stored, the next delivery carries it;
 *  - `cannot_update`: the destination cannot update this post (WordPress without the post id);
 *  - `no_destination`: the site has no destination connected;
 *  - `not_live`: the article is not published yet; it goes out with the change.
 */
export type EditDestination = "updated" | "not_delivered" | "cannot_update" | "no_destination" | "not_live";

export interface EditedArticle {
  articleId: string;
  changed: Array<"title" | "metaTitle" | "metaDescription">;
  title: string;
  metaTitle: string | null;
  metaDescription: string | null;
  destination: EditDestination;
  /** Which destination, when one is connected. */
  destinationType: string | null;
  /** The answer in words, as the modal shows it. */
  message: string;
}

export type EditArticleResult =
  | ({ ok: true } & EditedArticle)
  | { ok: false; status: 400 | 404 | 409 | 500; code: "invalid_input" | "not_found" | "invalid_state" | "failed"; error: string };

/** The document with the edit applied, and which fields really changed. Pure. */
export function applyEdit(canonical: CanonicalArticle, edit: ArticleEdit, now: Date, live: boolean): { next: CanonicalArticle; changed: EditedArticle["changed"] } {
  const changed: EditedArticle["changed"] = [];
  let next: CanonicalArticle = { ...canonical };
  if (edit.title !== undefined && edit.title !== canonical.title) {
    next = { ...next, title: edit.title };
    changed.push("title");
  }
  if (edit.metaTitle !== undefined && edit.metaTitle !== (canonicalMetaTitle(canonical) ?? canonical.title)) {
    next = { ...next, metaTitle: edit.metaTitle };
    changed.push("metaTitle");
  }
  if (edit.metaDescription !== undefined && edit.metaDescription !== canonicalMetaDescription(canonical)) {
    next = { ...next, metaDescription: edit.metaDescription };
    changed.push("metaDescription");
  }
  // A document stored with the newer `seo` object keeps it in step, so no
  // reader finds the old value there.
  const seo = (next as unknown as { seo?: Record<string, unknown> }).seo;
  if (seo && typeof seo === "object") {
    (next as unknown as { seo: Record<string, unknown> }).seo = {
      ...seo,
      ...(changed.includes("metaTitle") ? { metaTitle: next.metaTitle } : {}),
      ...(changed.includes("metaDescription") ? { metaDescription: next.metaDescription } : {}),
    };
  }
  return { next: live && changed.length > 0 ? withDateModified(next, now) : next, changed };
}

/** The sentence for where the change went. Pure. */
export function editMessage(destination: EditDestination, params: { type: string | null; error?: string; metaTitleChanged: boolean }): string {
  switch (destination) {
    case "updated":
      return params.metaTitleChanged && params.type === "wordpress"
        ? "Saved and updated on your site. WordPress shows the headline as the search title unless an SEO plugin sets its own, so the separate search title is saved here only."
        : "Saved and updated on your site.";
    case "not_delivered":
      return `Saved here, but your site refused the update${params.error ? ` (${params.error})` : ""}. The next delivery carries it.`;
    case "cannot_update":
      return "Saved here. This WordPress post was published without the post id GetTrafficFast needs to update it, so the live post still shows the old title.";
    case "no_destination":
      return "Saved here. No destination is connected, so the live page was not changed.";
    case "not_live":
      return "Saved. The article goes to your site with the new text when it is published.";
  }
}

export async function editArticle(params: {
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  articleId: string;
  edit: unknown;
  now?: Date;
}): Promise<EditArticleResult> {
  const parsed = ArticleEdit.safeParse(params.edit);
  if (!parsed.success) {
    return { ok: false, status: 400, code: "invalid_input", error: parsed.error.issues.map((i) => i.message).join(" ") };
  }
  const edit = parsed.data;
  if (edit.title === undefined && edit.metaTitle === undefined && edit.metaDescription === undefined) {
    return { ok: false, status: 400, code: "invalid_input", error: "Say what changes: title, metaTitle or metaDescription." };
  }

  const { admin, userId, businessId, articleId } = params;
  const { data } = await admin
    .from("articles")
    .select(LIVE_ARTICLE_COLUMNS)
    .eq("id", articleId)
    .eq("user_id", userId)
    .eq("business_id", businessId)
    .maybeSingle();
  const row = data as LiveArticleRow | null;
  if (!row) return { ok: false, status: 404, code: "not_found", error: "Article not found" };
  if (!row.canonical || !EDITABLE.includes(row.status)) {
    return { ok: false, status: 409, code: "invalid_state", error: "Only a written or published article can be edited." };
  }
  for (const type of [PRODUCE_ARTICLE, REFRESH_ARTICLE, PUSH_ARTICLE, FIX_OVERLAP]) {
    if (await hasActiveJob(admin, articleId, type)) {
      return { ok: false, status: 409, code: "invalid_state", error: "The article is being rewritten or updated right now. Try again in a few minutes." };
    }
  }

  const live = row.status === "published" && Boolean(row.published_url);
  const { next, changed } = applyEdit(row.canonical, edit, params.now ?? new Date(), live);
  if (changed.length === 0) {
    return { ok: false, status: 400, code: "invalid_input", error: "Nothing changed: the article already says that." };
  }

  const integration = live ? await siteDestination(admin, businessId, userId) : null;
  const outcome = await updateLiveArticle(admin, {
    row,
    next,
    integration,
    reason: `edit by the owner: ${changed.join(", ")}`,
  });
  if (!outcome.stored) return { ok: false, status: 500, code: "failed", error: outcome.error ?? "The edit could not be saved." };

  const destination: EditDestination = !live
    ? "not_live"
    : !integration
      ? "no_destination"
      : !canUpdate(integration, row.external_post_id)
        ? "cannot_update"
        : outcome.delivered
          ? "updated"
          : "not_delivered";
  const type = integration?.type ?? null;
  return {
    ok: true,
    articleId,
    changed,
    title: next.title,
    metaTitle: canonicalMetaTitle(next),
    metaDescription: canonicalMetaDescription(next),
    destination,
    destinationType: type,
    message: editMessage(destination, {
      type,
      error: outcome.error,
      metaTitleChanged: changed.includes("metaTitle") && !canUpdateMeta(integration),
    }),
  };
}
