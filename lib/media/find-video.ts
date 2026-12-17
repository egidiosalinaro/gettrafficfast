import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgentContext } from "@/lib/agents/contract";
import { runAgent, type AgentRecorder } from "@/lib/agents/runner";
import {
  VIDEO_CONFIDENCE_THRESHOLD,
  VIDEO_SEARCH_RESULTS,
  videoSearchQueries,
  videoSelectAgent,
} from "@/lib/agents/video-select";
import type { CanonicalVideo } from "@/lib/content/types";
import { loadNamedTools } from "@/lib/keywords/named-tools";
import type { VideoProvider } from "@/lib/providers/video/types";
import { recordVideoAsset } from "./storage";

/** A YouTube Short: its title or description carries the #shorts tag. */
export function isShort(video: { title: string; description: string }): boolean {
  return /#shorts?\b/i.test(`${video.title} ${video.description}`);
}

/**
 * Finds the one video an article embeds (docs/MEDIA.md, "Videos"): the
 * search ladder (title, keyword, sections, at most MAX_VIDEO_SEARCHES), each
 * search judged by the video-select agent on the candidates not judged yet,
 * and the first pick that passes ends it. A pick showing a rival's product
 * never passes (the agent drops it), nor one under the confidence threshold.
 *
 * Used by article production (the enrich step) and by the daily sweep that
 * adds a video to articles published before (lib/media/video-backfill.ts).
 * A provider error is thrown: the caller says what it means for its run.
 */
export async function findArticleVideo(params: {
  supabase: SupabaseClient;
  provider: VideoProvider;
  agentContext: AgentContext;
  recorder: AgentRecorder;
  article: {
    articleId: string;
    userId: string;
    businessId: string | null;
    keyword: string;
    language: string;
    title: string;
    headings: Array<{ id: string; level: number; text: string }>;
    businessName?: string;
    businessNiche?: string;
    websiteUrl?: string;
  };
  /** Lines added for the run's notes: refusals, and why nothing was found. */
  notes: string[];
  signal?: AbortSignal;
}): Promise<CanonicalVideo | null> {
  const { supabase, provider, article, notes } = params;
  const namedTools = article.businessId
    ? (await loadNamedTools(supabase, article.businessId, {
        businessName: article.businessName,
        websiteUrl: article.websiteUrl,
      })).map((t) => t.name)
    : [];
  const headings = article.headings.map((h) => ({ id: h.id, level: h.level, text: h.text }));
  const queries = videoSearchQueries({ title: article.title || article.keyword, keyword: article.keyword, headings });
  const judged = new Set<string>();
  let found = 0;

  for (const query of queries) {
    const results = await provider.search({
      query,
      language: article.language,
      maxResults: VIDEO_SEARCH_RESULTS,
      signal: params.signal,
    });
    // A YouTube Short teaches nothing a section explains, and plays as a
    // vertical clip (2026-12-17: one was picked for a platform comparison).
    const candidates = results.filter((c) => !judged.has(c.videoId) && !isShort(c));
    for (const c of candidates) judged.add(c.videoId);
    found += candidates.length;
    if (candidates.length === 0 || headings.length === 0) continue;

    const selection = await runAgent(
      videoSelectAgent,
      {
        keyword: article.keyword,
        businessName: article.businessName ?? "",
        businessNiche: article.businessNiche ?? "",
        namedTools,
        language: article.language,
        title: article.title,
        headings,
        candidates: candidates.map((c) => ({
          videoId: c.videoId,
          title: c.title,
          channel: c.channel,
          description: c.description,
          publishedAt: c.publishedAt,
        })),
        maxSelections: 1,
      },
      params.agentContext,
      params.recorder
    );
    for (const rival of selection.rivals) {
      notes.push(`video ${rival.videoId} refused: it shows a competitor's product (${rival.product || "unnamed"})`);
    }
    for (const pick of selection.selections) {
      if (pick.confidence < VIDEO_CONFIDENCE_THRESHOLD) {
        notes.push(`video ${pick.videoId} below confidence threshold (${pick.confidence})`);
        continue;
      }
      const candidate = candidates.find((c) => c.videoId === pick.videoId);
      if (!candidate) continue;
      await recordVideoAsset({
        supabase,
        userId: article.userId,
        businessId: article.businessId,
        articleId: article.articleId,
        provider: "youtube",
        url: candidate.url,
        meta: { video_id: candidate.videoId, slot: pick.headingId, confidence: pick.confidence, reason: pick.reason, query },
      });
      return {
        provider: "youtube",
        videoId: candidate.videoId,
        url: candidate.url,
        embedUrl: candidate.embedUrl,
        title: candidate.title,
        thumbnailUrl: candidate.thumbnailUrl,
        slot: pick.headingId,
      };
    }
  }

  notes.push(
    found === 0
      ? "video: the search found no candidates for the title, the keyword or the sections"
      : `video: none of ${found} candidates from ${queries.length} searches fit the article without a competitor`
  );
  return null;
}
