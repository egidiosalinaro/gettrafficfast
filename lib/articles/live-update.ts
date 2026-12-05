import type { SupabaseClient } from "@supabase/supabase-js";
import { publishArticle } from "@/lib/content/service";
import type { CanonicalArticle } from "@/lib/content/types";
import type { IntegrationRow } from "@/lib/integrations/types";
import { renderFullHtml } from "@/lib/publishing/types";
import type { GateContext } from "@/lib/content/quality/claims";
import { factIssuesLine, newFactIssues } from "./fact-gate";

/**
 * The one path that changes an article already written, and, when it is
 * live, the post on the customer's site (docs/LIFECYCLE.md, "Changing a
 * live article"). Push page 3 (lib/jobs/workflows/push-article.ts), a
 * person's edit (`update_article`, lib/articles/edit.ts) and the overlap
 * fixes (lib/jobs/workflows/fix-overlap.ts) all go through it:
 *
 * ```
 * archive  the current document as a new article_versions row (reason said)
 * store    the new document and its rendered HTML on the article
 * deliver  through the site's destination, as an update of the same post
 *          (the webhook upserts on article_id; WordPress with the post id)
 * ```
 *
 * The automatic callers pass `gate`: a change that adds a claim the
 * business never made, or a company no source names, is not stored
 * (2026-12-05). A regenerated article never comes here by itself: it waits
 * as a revision (lib/articles/revisions.ts) until the person publishes it.
 *
 * The archive comes first: a document that could not be archived is not
 * replaced (AGENTS §23). A destination that refuses the update leaves the
 * new document stored; the next delivery carries it.
 */

const INTEGRATION_COLUMNS = "id, user_id, business_id, type, config, status, last_error, last_sync_at, created_at, updated_at";

/** The article columns the update path needs. */
export const LIVE_ARTICLE_COLUMNS = "id, user_id, business_id, keyword_id, status, published_url, external_post_id, canonical";

export interface LiveArticleRow {
  id: string;
  user_id: string;
  business_id: string | null;
  keyword_id: string | null;
  status: string;
  published_url: string | null;
  external_post_id: string | null;
  canonical: CanonicalArticle | null;
}

/** The destination connected to the site, the oldest first; null when the site has none. */
export async function siteDestination(supabase: SupabaseClient, businessId: string, userId: string): Promise<IntegrationRow | null> {
  const { data } = await supabase
    .from("integrations")
    .select(INTEGRATION_COLUMNS)
    .eq("business_id", businessId)
    .eq("user_id", userId)
    .in("status", ["connected", "error"])
    .order("created_at", { ascending: true })
    .limit(1);
  return ((data?.[0] ?? null) as IntegrationRow | null) ?? null;
}

/** Whether the destination can update this article in place: a webhook always (it upserts on article_id), WordPress only with the post id. */
export function canUpdate(integration: IntegrationRow | null, externalPostId: string | null): boolean {
  if (!integration) return false;
  if (integration.type === "webhook") return true;
  if (integration.type === "wordpress") return Boolean(externalPostId);
  return false;
}

/**
 * Whether the destination shows a meta title of its own. Only the webhook
 * carries it (`seo.meta_title`); WordPress builds its `<title>` from the post
 * title (the headline) unless the person's SEO plugin sets one.
 */
export function canUpdateMeta(integration: IntegrationRow | null): boolean {
  return integration?.type === "webhook";
}

/** What `archiveAndStore` and `updateLiveArticle` did. */
export interface LiveUpdateOutcome {
  /** The new document is stored (and the old one archived). */
  stored: boolean;
  /** The destination took the update. */
  delivered: boolean;
  /** Why it was not stored or not delivered, in words. */
  error?: string;
  /** True when the fact gate refused the change (`gate` given): nothing was stored. */
  heldByFactGate?: boolean;
}

/** Archives the current document as a new version and stores `next`. Nothing is delivered. */
export async function archiveAndStore(
  supabase: SupabaseClient,
  params: { row: LiveArticleRow; next: CanonicalArticle; reason: string }
): Promise<LiveUpdateOutcome> {
  const { row, next } = params;
  if (row.canonical) {
    const { data: latest } = await supabase
      .from("article_versions")
      .select("version")
      .eq("article_id", row.id)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    const { error: versionError } = await supabase.from("article_versions").insert({
      article_id: row.id,
      user_id: row.user_id,
      business_id: row.business_id,
      version: Number(latest?.version ?? 0) + 1,
      canonical: row.canonical,
      reason: params.reason.slice(0, 500),
    });
    if (versionError) return { stored: false, delivered: false, error: `could not archive the previous version: ${versionError.message}` };
  }
  let update = supabase
    .from("articles")
    .update({ canonical: next, content: renderFullHtml(next), updated_at: new Date().toISOString() })
    .eq("id", row.id);
  if (row.business_id) update = update.eq("business_id", row.business_id);
  const { error } = await update;
  if (error) return { stored: false, delivered: false, error: `could not store the new version: ${error.message}` };
  return { stored: true, delivered: false };
}

/**
 * Archives, stores, and delivers `next` as an update of the live post when
 * the destination can take one (`canUpdate`). Without a destination that
 * can, the change is stored and `delivered` is false with no error: the
 * caller says what that means for its surface.
 */
export async function updateLiveArticle(
  supabase: SupabaseClient,
  params: {
    row: LiveArticleRow;
    next: CanonicalArticle;
    integration: IntegrationRow | null;
    reason: string;
    jobId?: string;
    /**
     * The site's sources (lib/articles/fact-gate.ts `siteGateContext`): the
     * automatic updates pass it, and a change that ADDS a claim the
     * business never made or a company no source names is refused, nothing
     * stored. A person's own change does not: it is theirs.
     */
    gate?: GateContext;
  }
): Promise<LiveUpdateOutcome> {
  if (params.gate) {
    const issues = newFactIssues(params.next, params.row.canonical, params.gate);
    if (issues.length > 0) {
      return { stored: false, delivered: false, heldByFactGate: true, error: `held by the fact gate: ${factIssuesLine(issues)}` };
    }
  }
  const stored = await archiveAndStore(supabase, params);
  if (!stored.stored) return stored;
  const { row, next, integration } = params;
  if (!integration || !canUpdate(integration, row.external_post_id) || row.status !== "published") return stored;
  const outcome = await publishArticle({
    supabase,
    articleId: row.id,
    userId: row.user_id,
    businessId: row.business_id,
    keywordId: row.keyword_id ?? "",
    canonical: next,
    integration,
    jobId: params.jobId,
    externalPostId: row.external_post_id,
  });
  return outcome.ok ? { stored: true, delivered: true } : { stored: true, delivered: false, error: outcome.error };
}
