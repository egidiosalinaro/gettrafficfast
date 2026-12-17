import type { SupabaseClient } from "@supabase/supabase-js";
import { createBudget } from "@/lib/agents/contract";
import { supabaseRecorder } from "@/lib/agents/runner";
import { LIVE_ARTICLE_COLUMNS, siteDestination, updateLiveArticle, type LiveArticleRow } from "@/lib/articles/live-update";
import type { CanonicalArticle, CanonicalVideo } from "@/lib/content/types";
import type { VideoProvider } from "@/lib/providers/video/types";
import { findArticleVideo } from "./find-video";
import { parseMediaSettings } from "./settings";

/**
 * A video on every article, the ones published before too (owner's
 * decision, 2026-12-17; docs/MEDIA.md, "Videos").
 *
 * Each day, a few published articles of sites with videos on are given the
 * same search and judgement new articles get (lib/media/find-video.ts):
 *
 * ```
 * first   articles whose video was chosen before 2026-12-17, by the rule that
 *         let an independent creator's tutorial of a rival through: the
 *         ladder runs again and its answer replaces the old pick, or removes
 *         it when no video passes
 * then    articles with no video, the newest first; one that gets none is
 *         looked at again after VIDEO_RECHECK_DAYS
 * ```
 *
 * A changed article goes through the one live-update path (archive, store,
 * deliver as an update of the same post): the receiver gets the video in the
 * body (webhook v8). Its text does not change, so no fact gate applies.
 *
 * Cost: at most VIDEO_BACKFILL_DAILY_ARTICLES articles a day for the whole
 * platform, each at most MAX_VIDEO_SEARCHES searches (100 units of the
 * YouTube Data API's 10,000 a day each) and as many fast judge calls: at
 * most 4,000 units a day, leaving the rest to new articles. A provider error
 * (a used-up quota) stops the run; the articles left go first tomorrow.
 */

export const VIDEO_BACKFILL_DAILY_ARTICLES = 10;
export const VIDEO_RECHECK_DAYS = 30;
/** Judge spend allowed per article: four fast calls cost about $0.04. */
const BACKFILL_BUDGET_USD = 0.1;

export interface VideoBackfillResult {
  checked: number;
  added: number;
  replaced: number;
  removed: number;
  unchanged: number;
  notDelivered: number;
  stopped?: "deadline" | "provider_error";
  notes: string[];
}

interface Pending {
  id: string;
  businessId: string;
  publishedAt: string | null;
  hasVideo: boolean;
}

/** Which published articles the sweep looks at today, in order. Pure. */
export function videoBackfillOrder(
  rows: Array<{ id: string; business_id: string | null; published_at: string | null; video_checked_at: string | null; videos: unknown }>,
  enabledSites: Set<string>,
  now: Date,
  limit = VIDEO_BACKFILL_DAILY_ARTICLES
): Pending[] {
  const recheckBefore = now.getTime() - VIDEO_RECHECK_DAYS * 86_400_000;
  const pending: Pending[] = [];
  for (const row of rows) {
    if (!row.business_id || !enabledSites.has(row.business_id)) continue;
    const hasVideo = Array.isArray(row.videos) && row.videos.length > 0;
    const checked = row.video_checked_at ? Date.parse(row.video_checked_at) : null;
    // Never looked at by the sweep: every article, with a video or not.
    // Looked at: only one still without a video, after the recheck delay.
    if (checked !== null && (hasVideo || checked > recheckBefore)) continue;
    pending.push({ id: row.id, businessId: row.business_id, publishedAt: row.published_at, hasVideo: hasVideo && checked === null });
  }
  pending.sort(
    (a, b) =>
      Number(b.hasVideo) - Number(a.hasVideo) ||
      (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") ||
      a.id.localeCompare(b.id)
  );
  return pending.slice(0, Math.max(0, limit));
}

function sameVideo(a: CanonicalVideo[], b: CanonicalVideo[]): boolean {
  return a.length === b.length && a.every((v, i) => v.videoId === b[i]?.videoId && v.slot === b[i]?.slot);
}

export async function addVideosToPublished(params: {
  admin: SupabaseClient;
  provider: VideoProvider;
  deadline: number;
  now?: Date;
  limit?: number;
}): Promise<VideoBackfillResult> {
  const { admin, provider } = params;
  const now = params.now ?? new Date();
  const result: VideoBackfillResult = { checked: 0, added: 0, replaced: 0, removed: 0, unchanged: 0, notDelivered: 0, notes: [] };

  const { data: sites, error: sitesError } = await admin
    .from("businesses")
    .select("id, name, niche, website_url, content_language, media_settings");
  if (sitesError) throw new Error(`could not read the sites: ${sitesError.message}`);
  const siteById = new Map((sites ?? []).map((s) => [s.id as string, s]));
  const enabled = new Set(
    (sites ?? []).filter((s) => parseMediaSettings(s.media_settings).videosEnabled).map((s) => s.id as string)
  );
  if (enabled.size === 0) return result;

  const rows: Array<{ id: string; business_id: string | null; published_at: string | null; video_checked_at: string | null; videos: unknown }> = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin
      .from("articles")
      .select("id, business_id, published_at:created_at, video_checked_at, videos:canonical->media->videos")
      .eq("status", "published")
      .not("canonical", "is", null)
      .in("business_id", [...enabled])
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(`could not read the published articles: ${error.message}`);
    rows.push(...((data ?? []) as typeof rows));
    if ((data ?? []).length < 1000) break;
  }

  for (const pending of videoBackfillOrder(rows, enabled, now, params.limit)) {
    if (Date.now() >= params.deadline) {
      result.stopped = "deadline";
      break;
    }
    // The foreign key is named: articles has more than one relationship with
    // keywords, and an unnamed embed is refused as ambiguous (2026-12-17:
    // the first run read no article and said nothing).
    const { data: full, error: readError } = await admin
      .from("articles")
      .select(`${LIVE_ARTICLE_COLUMNS}, keywords!articles_keyword_id_fkey(keyword)`)
      .eq("id", pending.id)
      .maybeSingle();
    if (readError) throw new Error(`could not read article ${pending.id}: ${readError.message}`);
    const row = full as (LiveArticleRow & { keywords?: { keyword?: string } | null }) | null;
    const canonical = row?.canonical as CanonicalArticle | null | undefined;
    if (!row || !canonical || row.status !== "published") continue;
    const site = siteById.get(pending.businessId);
    const notes: string[] = [];
    let video: CanonicalVideo | null;
    try {
      video = await findArticleVideo({
        supabase: admin,
        provider,
        agentContext: {
          userId: row.user_id,
          businessId: row.business_id,
          articleId: row.id,
          language: (site?.content_language as string) ?? "en",
          runId: `video-backfill:${row.id}`,
          budget: createBudget(BACKFILL_BUDGET_USD),
        },
        recorder: supabaseRecorder(admin),
        article: {
          articleId: row.id,
          userId: row.user_id,
          businessId: row.business_id,
          keyword: row.keywords?.keyword || canonical.title,
          language: (site?.content_language as string) ?? "en",
          title: canonical.title,
          headings: canonical.headings ?? [],
          businessName: (site?.name as string) ?? undefined,
          businessNiche: (site?.niche as string) ?? undefined,
          websiteUrl: (site?.website_url as string) ?? undefined,
        },
        notes,
      });
    } catch (err) {
      result.stopped = "provider_error";
      result.notes.push(`${row.id}: ${err instanceof Error ? err.message : String(err)}`);
      break;
    }
    result.checked += 1;

    const before = canonical.media?.videos ?? [];
    const after = video ? [video] : [];
    if (!sameVideo(before, after)) {
      const next: CanonicalArticle = {
        ...canonical,
        media: { hero: canonical.media?.hero ?? null, images: canonical.media?.images ?? [], ...canonical.media, videos: after },
      };
      const outcome = await updateLiveArticle(admin, {
        row,
        next,
        integration: await siteDestination(admin, pending.businessId, row.user_id),
        reason: video
          ? `video: ${before.length ? `replaced ${before[0].videoId} with` : "added"} ${video.videoId}`
          : `video: removed ${before[0]?.videoId ?? ""}, no video fits without a competitor`,
      });
      if (!outcome.stored) {
        result.notes.push(`${row.id}: ${outcome.error ?? "not stored"}`);
        continue;
      }
      if (!video) result.removed += 1;
      else if (before.length) result.replaced += 1;
      else result.added += 1;
      if (!outcome.delivered) result.notDelivered += 1;
    } else {
      result.unchanged += 1;
    }
    await admin.from("articles").update({ video_checked_at: now.toISOString() }).eq("id", row.id);
    if (notes.length) result.notes.push(`${row.id}: ${notes.slice(-1)[0]}`);
  }
  result.notes = result.notes.slice(0, 20);
  return result;
}
