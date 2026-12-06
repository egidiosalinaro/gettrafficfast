import type { SupabaseClient } from "@supabase/supabase-js";
import type { CanonicalArticle } from "@/lib/content/types";
import { holdReasons } from "@/lib/content/hold-reasons";
import { transitionArticle } from "@/lib/domain/lifecycle";
import { hasActiveJob } from "@/lib/jobs/queue";
import { canonicalMetaDescription, canonicalMetaTitle, withDateModified } from "@/lib/publishing/seo";
import { renderFullHtml } from "@/lib/publishing/types";
import { canUpdate, LIVE_ARTICLE_COLUMNS, siteDestination, updateLiveArticle, type LiveArticleRow } from "./live-update";

/**
 * Regenerating a published article (docs/LIFECYCLE.md, "Regenerating a live
 * article"), and the versions a person can go back to.
 *
 * Until 2026-12-05 a Regenerate on a published article rewrote it in place:
 * the rewrite became `generated`, and the next publishing tick delivered it
 * as an update of the live post, within minutes and with nobody asked. A
 * test regeneration replaced a live page with a text that described
 * channels the business does not have. Now:
 *
 * ```
 * open     generate_article / Regenerate on a published article opens a
 *          revision (`writing`) holding the live document, and the job
 *          carries `revision: true`
 * write    the production job runs as for any article (the article reads
 *          `generating` meanwhile; nothing publishes an article whose job
 *          is live)
 * finish   when the job ends, however it ends, the rewrite moves to the
 *          revision (`pending`, with the checks it failed as hold reasons,
 *          or `failed`) and the article gets its live document back,
 *          `published` again. The site was never called.
 * decide   the person publishes it (`apply_article_revision`, "Publish this
 *          version": the shared update path, old version archived) or
 *          discards it.
 * ```
 *
 * Versions: every replaced document is archived in `article_versions`
 * (lib/articles/live-update.ts); `restoreVersion` puts one back through the
 * same path, archiving the current one first.
 *
 * Every query runs on the service role, so ownership is stated in each.
 */

export const REVISION_COLUMNS =
  "id, article_id, user_id, business_id, job_id, status, instructions, canonical, content, quality_report, hold_reasons, error, created_at, updated_at, decided_at";

/** The longest instructions a rewrite takes, in characters. */
export const INSTRUCTIONS_MAX = 2000;

export interface RevisionRow {
  id: string;
  article_id: string;
  user_id: string;
  business_id: string | null;
  job_id: string | null;
  status: "writing" | "pending" | "failed" | "published" | "discarded";
  instructions: string | null;
  canonical: CanonicalArticle | null;
  content: string | null;
  quality_report: Record<string, unknown> | null;
  hold_reasons: string[] | null;
  error: string | null;
  created_at: string;
  updated_at?: string | null;
  decided_at?: string | null;
}

/** A revision as the tools and the modal show it. */
export interface RevisionView {
  id: string;
  status: RevisionRow["status"];
  createdAt: string;
  title: string | null;
  metaTitle: string | null;
  metaDescription: string | null;
  /** The checks it failed, in words: empty when it passed them. Publishing it then needs them acknowledged. */
  holdReasons: string[];
  instructions: string | null;
  error: string | null;
  wordCount: number | null;
}

export function revisionView(row: RevisionRow): RevisionView {
  const c = row.canonical;
  return {
    id: row.id,
    status: row.status,
    createdAt: row.created_at,
    title: c?.title ?? null,
    metaTitle: c ? canonicalMetaTitle(c) : null,
    metaDescription: c ? canonicalMetaDescription(c) : null,
    holdReasons: row.hold_reasons ?? [],
    instructions: row.instructions ?? null,
    error: row.error ?? null,
    wordCount: typeof c?.wordCount === "number" ? c.wordCount : null,
  };
}

/** True for a production job that writes a revision of a published article. */
export function isRevisionJob(input: Record<string, unknown> | undefined): boolean {
  return input?.revision === true;
}

// ── Open ────────────────────────────────────────────────────────────────────

/**
 * Opens a revision for a published article whose rewrite job `jobId` was
 * just enqueued: an earlier pending revision is discarded (a newer rewrite
 * replaces it), and the live document is kept on the new row.
 */
export async function openRevision(
  admin: SupabaseClient,
  params: { articleId: string; userId: string; businessId: string | null; jobId: string; instructions?: string }
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { data: live } = await admin
    .from("articles")
    .select("canonical, content, quality_report")
    .eq("id", params.articleId)
    .eq("user_id", params.userId)
    .maybeSingle();
  const now = new Date().toISOString();
  await admin
    .from("article_revisions")
    .update({ status: "discarded", error: "Replaced by a newer rewrite.", decided_at: now, updated_at: now })
    .eq("article_id", params.articleId)
    .eq("user_id", params.userId)
    .in("status", ["pending", "writing"]);
  const { data, error } = await admin
    .from("article_revisions")
    .insert({
      article_id: params.articleId,
      user_id: params.userId,
      business_id: params.businessId,
      job_id: params.jobId,
      status: "writing",
      created_at: now,
      updated_at: now,
      instructions: params.instructions?.slice(0, INSTRUCTIONS_MAX) ?? null,
      live_canonical: live?.canonical ?? null,
      live_content: live?.content ?? null,
      live_quality_report: live?.quality_report ?? null,
    })
    .select("id")
    .maybeSingle();
  if (error || !data) return { ok: false, error: `could not open the revision: ${error?.message ?? "no row"}` };
  return { ok: true, id: data.id as string };
}

// ── Finish (the production job's end) ───────────────────────────────────────

/** Why a revision holds when its job stopped before the checks had settled it. */
export const STOPPED_REASON = "The rewrite stopped before every check ran, so it has not been fully checked.";

/**
 * The end of a revision job, however it ended (completed, failed, paused):
 * the rewrite the job left on the article moves to the revision, and the
 * article gets its live document back, `published`. Nothing is delivered.
 * A no-op when the job has no open revision (already finished).
 */
export async function finishRevision(
  supabase: SupabaseClient,
  params: { jobId: string; articleId: string; error?: string }
): Promise<{ status: "pending" | "failed" } | null> {
  const { data: revData } = await supabase
    .from("article_revisions")
    .select("id, user_id, business_id, live_canonical, live_content, live_quality_report")
    .eq("job_id", params.jobId)
    .eq("article_id", params.articleId)
    .eq("status", "writing")
    .maybeSingle();
  const revision = revData as {
    id: string;
    user_id: string;
    business_id: string | null;
    live_canonical: CanonicalArticle | null;
    live_content: string | null;
    live_quality_report: Record<string, unknown> | null;
  } | null;
  if (!revision) return null;

  const { data: rowData } = await supabase
    .from("articles")
    .select("status, canonical, content, quality_report, last_error")
    .eq("id", params.articleId)
    .maybeSingle();
  const row = (rowData ?? {}) as {
    status?: string;
    canonical?: CanonicalArticle | null;
    content?: string | null;
    quality_report?: Record<string, unknown> | null;
    last_error?: string | null;
  };

  const rewritten = Boolean(row.canonical) && JSON.stringify(row.canonical) !== JSON.stringify(revision.live_canonical);
  const now = new Date().toISOString();
  let status: "pending" | "failed";
  if (rewritten) {
    let reasons = row.status === "generated" ? [] : holdReasons({ qualityReport: row.quality_report, lastError: row.last_error });
    if (row.status === "generating") reasons = [STOPPED_REASON, ...reasons];
    status = "pending";
    await supabase
      .from("article_revisions")
      .update({
        status,
        canonical: row.canonical,
        content: row.content ?? (row.canonical ? renderFullHtml(row.canonical) : null),
        quality_report: row.quality_report ?? null,
        hold_reasons: reasons,
        error: params.error?.slice(0, 2000) ?? null,
        updated_at: now,
      })
      .eq("id", revision.id);
  } else {
    status = "failed";
    await supabase
      .from("article_revisions")
      .update({
        status,
        error: (params.error ?? "The rewrite produced no new version.").slice(0, 2000),
        decided_at: now,
        updated_at: now,
      })
      .eq("id", revision.id);
  }

  // The live document back on the article: what the site shows, again.
  await transitionArticle({
    supabase,
    articleId: params.articleId,
    userId: revision.user_id,
    businessId: revision.business_id,
    from: null,
    to: "published",
    cause:
      status === "pending"
        ? "rewrite stored as a new version for the owner to review; the live article is unchanged"
        : "rewrite produced no new version; the live article is unchanged",
    actor: "system",
    metadata: { job_id: params.jobId, revision_id: revision.id },
    patch: {
      ...(revision.live_canonical ? { canonical: revision.live_canonical } : {}),
      ...(revision.live_content !== null ? { content: revision.live_content } : {}),
      quality_report: revision.live_quality_report,
      last_error: null,
      failed_at: null,
    },
  });
  return { status };
}

/** The ids of the given articles that have a revision being written: never published by the automatic run. */
export async function articlesBeingRevised(supabase: SupabaseClient, articleIds: string[]): Promise<Set<string>> {
  if (articleIds.length === 0) return new Set();
  const { data } = await supabase.from("article_revisions").select("article_id").in("article_id", articleIds).eq("status", "writing");
  return new Set(((data ?? []) as Array<{ article_id: string }>).map((r) => r.article_id));
}

// ── Read ────────────────────────────────────────────────────────────────────

/** The article's open revision (being written, or waiting for the person), or null. */
export async function openRevisionOf(
  admin: SupabaseClient,
  params: { userId: string; businessId: string; articleId: string }
): Promise<RevisionRow | null> {
  const { data } = await admin
    .from("article_revisions")
    .select(REVISION_COLUMNS)
    .eq("article_id", params.articleId)
    .eq("user_id", params.userId)
    .eq("business_id", params.businessId)
    .in("status", ["writing", "pending"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as RevisionRow | null) ?? null;
}

/** The article's latest revision whatever its status (a failed one says why), or null. */
export async function latestRevisionOf(
  admin: SupabaseClient,
  params: { userId: string; businessId: string; articleId: string }
): Promise<RevisionRow | null> {
  const { data } = await admin
    .from("article_revisions")
    .select(REVISION_COLUMNS)
    .eq("article_id", params.articleId)
    .eq("user_id", params.userId)
    .eq("business_id", params.businessId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as RevisionRow | null) ?? null;
}

// ── Where a change went ─────────────────────────────────────────────────────

/** Where a change to a live article went; the same values `update_article` answers with. */
export type LiveDestination = "updated" | "not_delivered" | "cannot_update" | "no_destination" | "not_live";

export function destinationOf(params: {
  live: boolean;
  integration: { type: string } | null;
  externalPostId: string | null;
  delivered: boolean;
}): LiveDestination {
  if (!params.live) return "not_live";
  if (!params.integration) return "no_destination";
  if (!canUpdate(params.integration as never, params.externalPostId)) return "cannot_update";
  return params.delivered ? "updated" : "not_delivered";
}

/** The sentence for where a whole new version went. Pure. */
export function versionMessage(destination: LiveDestination, error?: string): string {
  switch (destination) {
    case "updated":
      return "Saved and updated on your site. The previous version is kept in Versions.";
    case "not_delivered":
      return `Saved here, but your site refused the update${error ? ` (${error})` : ""}. The next delivery carries it.`;
    case "cannot_update":
      return "Saved here. This WordPress post was published without the post id GetTrafficFast needs to update it, so the live post still shows the previous version.";
    case "no_destination":
      return "Saved here. No destination is connected, so the live page was not changed.";
    case "not_live":
      return "Saved. The article goes to your site with this text when it is published.";
  }
}

export interface AppliedVersion {
  articleId: string;
  title: string;
  destination: LiveDestination;
  destinationType: string | null;
  message: string;
}

type Refusal = { ok: false; status: 400 | 404 | 409 | 500; code: "invalid_input" | "not_found" | "invalid_state" | "failed" | "acknowledge_required"; error: string; reasons?: string[] };

const BUSY_JOBS = ["produce-article", "refresh-article", "push-article", "grow-article", "fix-overlap"];

async function loadArticle(admin: SupabaseClient, params: { userId: string; businessId: string; articleId: string }): Promise<LiveArticleRow | null> {
  const { data } = await admin
    .from("articles")
    .select(LIVE_ARTICLE_COLUMNS)
    .eq("id", params.articleId)
    .eq("user_id", params.userId)
    .eq("business_id", params.businessId)
    .maybeSingle();
  return (data as LiveArticleRow | null) ?? null;
}

async function busy(admin: SupabaseClient, articleId: string): Promise<boolean> {
  for (const type of BUSY_JOBS) if (await hasActiveJob(admin, articleId, type)) return true;
  return false;
}

/** Stores `next` on the article through the shared path, and says where it went. */
async function putLive(
  admin: SupabaseClient,
  row: LiveArticleRow,
  next: CanonicalArticle,
  reason: string,
  businessId: string,
  extra?: Record<string, unknown>
): Promise<({ ok: true } & AppliedVersion) | Refusal> {
  const live = row.status === "published" && Boolean(row.published_url);
  const integration = live ? await siteDestination(admin, businessId, row.user_id) : null;
  const outcome = await updateLiveArticle(admin, { row, next, integration, reason });
  if (!outcome.stored) return { ok: false, status: 500, code: "failed", error: outcome.error ?? "The version could not be saved." };
  if (extra) await admin.from("articles").update(extra).eq("id", row.id).eq("business_id", businessId);
  const destination = destinationOf({ live, integration, externalPostId: row.external_post_id, delivered: outcome.delivered });
  return {
    ok: true,
    articleId: row.id,
    title: next.title,
    destination,
    destinationType: integration?.type ?? null,
    message: versionMessage(destination, outcome.error),
  };
}

// ── Decide ──────────────────────────────────────────────────────────────────

/**
 * "Publish this version": the pending revision becomes the article, through
 * the shared update path (the live version archived first, the post updated
 * where the destination can take it). One that failed checks needs
 * `acknowledgeQualityIssues`, as publishing a held article does.
 */
export async function applyRevision(params: {
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  articleId: string;
  acknowledgeQualityIssues?: boolean;
  now?: Date;
}): Promise<({ ok: true; revisionId: string } & AppliedVersion) | Refusal> {
  const { admin } = params;
  const row = await loadArticle(admin, params);
  if (!row) return { ok: false, status: 404, code: "not_found", error: "Article not found" };
  const revision = await openRevisionOf(admin, params);
  if (!revision) return { ok: false, status: 409, code: "invalid_state", error: "This article has no new version waiting. generate_article on a published article writes one." };
  if (revision.status === "writing") return { ok: false, status: 409, code: "invalid_state", error: "The new version is still being written. Try again in a few minutes." };
  if (!revision.canonical) return { ok: false, status: 409, code: "invalid_state", error: "The new version has no text." };
  const reasons = revision.hold_reasons ?? [];
  if (reasons.length > 0 && !params.acknowledgeQualityIssues) {
    return {
      ok: false,
      status: 400,
      code: "acknowledge_required",
      error: `The new version failed these checks: ${reasons.join("; ").slice(0, 1500)}`,
      reasons,
    };
  }
  if (await busy(admin, params.articleId)) {
    return { ok: false, status: 409, code: "invalid_state", error: "The article is being rewritten or updated right now. Try again in a few minutes." };
  }
  const live = row.status === "published" && Boolean(row.published_url);
  const next = live ? withDateModified(revision.canonical, params.now ?? new Date()) : revision.canonical;
  const result = await putLive(admin, row, next, "regenerated version published by the owner", params.businessId, {
    quality_report: revision.quality_report ?? null,
  });
  if (!result.ok) return result;
  const at = new Date().toISOString();
  await admin.from("article_revisions").update({ status: "published", decided_at: at, updated_at: at }).eq("id", revision.id);
  return { ...result, revisionId: revision.id };
}

/** "Discard": the pending revision is thrown away; the article does not change. */
export async function discardRevision(params: {
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  articleId: string;
}): Promise<{ ok: true; revisionId: string } | Refusal> {
  const row = await loadArticle(params.admin, params);
  if (!row) return { ok: false, status: 404, code: "not_found", error: "Article not found" };
  const revision = await openRevisionOf(params.admin, params);
  if (!revision || revision.status !== "pending") {
    return { ok: false, status: 409, code: "invalid_state", error: revision ? "The new version is still being written." : "This article has no new version waiting." };
  }
  const at = new Date().toISOString();
  await params.admin.from("article_revisions").update({ status: "discarded", decided_at: at, updated_at: at }).eq("id", revision.id);
  return { ok: true, revisionId: revision.id };
}

// ── Versions ────────────────────────────────────────────────────────────────

/** What kind of change archived a version, read from its recorded reason. */
export type VersionKind = "regenerate" | "edit" | "push" | "grow" | "overlap_fix" | "refresh" | "restore" | "back_link" | "other";

export function versionKind(reason: string | null): VersionKind {
  const r = (reason ?? "").toLowerCase();
  if (r.startsWith("regenerated version")) return "regenerate";
  if (r.startsWith("edit by the owner") || r.startsWith("body pasted by the owner")) return "edit";
  if (r.startsWith("push:")) return "push";
  if (r.startsWith("grow:")) return "grow";
  if (r.startsWith("overlap:")) return "overlap_fix";
  if (r.startsWith("restored version")) return "restore";
  if (r.startsWith("back-link")) return "back_link";
  if (r.includes("refresh") || r.includes("decay")) return "refresh";
  return "other";
}

export interface VersionView {
  id: string;
  version: number;
  createdAt: string;
  /** The change that replaced this version. */
  kind: VersionKind;
  reason: string | null;
  title: string | null;
  wordCount: number | null;
}

/** The archived versions of an article, newest first. Each is the document as it was before the change its reason names. */
export async function listVersions(params: {
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  articleId: string;
  limit?: number;
}): Promise<VersionView[] | null> {
  const row = await loadArticle(params.admin, params);
  if (!row) return null;
  const { data } = await params.admin
    .from("article_versions")
    .select("id, version, created_at, reason, canonical")
    .eq("article_id", params.articleId)
    .eq("user_id", params.userId)
    .order("version", { ascending: false })
    .limit(Math.min(Math.max(params.limit ?? 30, 1), 100));
  return ((data ?? []) as Array<{ id: string; version: number; created_at: string; reason: string | null; canonical: CanonicalArticle | null }>).map(
    (v) => ({
      id: v.id,
      version: Number(v.version),
      createdAt: v.created_at,
      kind: versionKind(v.reason),
      reason: v.reason ?? null,
      title: v.canonical?.title ?? null,
      wordCount: typeof v.canonical?.wordCount === "number" ? v.canonical.wordCount : null,
    })
  );
}

/**
 * Puts an archived version back: through the shared update path, so the
 * current document is archived first and the live post updated where the
 * destination can take it.
 */
export async function restoreVersion(params: {
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  articleId: string;
  /** The version's number for this article (article_versions.version). */
  version: number;
  now?: Date;
}): Promise<({ ok: true; restoredVersion: number } & AppliedVersion) | Refusal> {
  const { admin } = params;
  const row = await loadArticle(admin, params);
  if (!row) return { ok: false, status: 404, code: "not_found", error: "Article not found" };
  if (!["published", "generated", "needs_review"].includes(row.status)) {
    return { ok: false, status: 409, code: "invalid_state", error: "Only a written or published article can be restored." };
  }
  const { data } = await admin
    .from("article_versions")
    .select("id, version, canonical")
    .eq("version", params.version)
    .eq("article_id", params.articleId)
    .eq("user_id", params.userId)
    .maybeSingle();
  const version = data as { id: string; version: number; canonical: CanonicalArticle | null } | null;
  if (!version) return { ok: false, status: 404, code: "not_found", error: "No version with that number for this article: list_article_versions lists them." };
  if (!version.canonical?.bodyHtml) return { ok: false, status: 409, code: "invalid_state", error: "That version has no text to restore." };
  if (await busy(admin, params.articleId)) {
    return { ok: false, status: 409, code: "invalid_state", error: "The article is being rewritten or updated right now. Try again in a few minutes." };
  }
  // The address never changes: a version from before a slug change keeps today's.
  const restored: CanonicalArticle = { ...version.canonical, slug: row.canonical?.slug ?? version.canonical.slug };
  const live = row.status === "published" && Boolean(row.published_url);
  const next = live ? withDateModified(restored, params.now ?? new Date()) : restored;
  const result = await putLive(admin, row, next, `restored version ${version.version} by the owner`, params.businessId);
  if (!result.ok) return result;
  return { ...result, restoredVersion: Number(version.version) };
}
