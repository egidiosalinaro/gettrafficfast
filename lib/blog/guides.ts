import { createAdminClient } from "@/lib/supabase/admin";
import type { BlogPostListing } from "./posts";

/**
 * The guides the home page and the /blog index put first: this site's own
 * published posts that Google showed most often in the last 28 days, by
 * Search Console impressions, then the newest to fill the rest.
 *
 * Computed, never a hand-kept list of slugs: a list goes stale the week it
 * is written, and the posts that earn impressions change. The impressions
 * are the ones the platform already ingests for the article each post was
 * delivered from (`content_metrics`, source `search_console`, keyed by the
 * article id the receiver stores as `blog_posts.gtf_article_id`). No call
 * to Google is made here.
 *
 * Honest about what is measured: a post with no Search Console row in the
 * window is "not measured", not "0 impressions", and is never ranked above
 * or below a measured one by a number it does not have; it can only fill a
 * place as one of the newest. A deployment whose blog is delivered by
 * another instance has no such rows, and its guides are simply the newest.
 * The pages say which of the two the list is (`basis`), and show no number.
 */

/** How many guides the home page and the /blog index show. */
export const GUIDES_COUNT = 5;

/** The window the impressions are summed over: Search Console's own default view. */
export const GUIDES_WINDOW_DAYS = 28;

export interface GuideSelection {
  posts: BlogPostListing[];
  /** How many of `posts`, from the first, were ranked by impressions; the rest are the newest. */
  rankedByImpressions: number;
}

/**
 * Pure: the posts with the most impressions first (ties: the newer first),
 * then the newest of the rest, `count` in all. Only a measured total above
 * zero ranks a post; `impressions` holds no entry for an unmeasured one.
 * `posts` is newest first, as every listing is.
 */
export function selectGuides(
  posts: readonly BlogPostListing[],
  impressions: ReadonlyMap<string, number>,
  count: number = GUIDES_COUNT
): GuideSelection {
  const order = new Map(posts.map((post, index) => [post.slug, index]));
  const ranked = posts
    .filter((post) => (impressions.get(post.slug) ?? 0) > 0)
    .sort((a, b) => impressions.get(b.slug)! - impressions.get(a.slug)! || order.get(a.slug)! - order.get(b.slug)!)
    .slice(0, count);
  const chosen = new Set(ranked.map((post) => post.slug));
  const newest = posts.filter((post) => !chosen.has(post.slug)).slice(0, count - ranked.length);
  return { posts: [...ranked, ...newest], rankedByImpressions: ranked.length };
}

/** The first day of the window ending today, as an ISO day. */
export function windowStart(now: Date, days: number = GUIDES_WINDOW_DAYS): string {
  return new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
}

/** Article ids per `in` filter: keeps the request URL short. */
const ID_CHUNK = 30;
/** Rows per request, under PostgREST's default cap of 1000. */
const ROW_PAGE = 1000;

/**
 * Search Console impressions per post slug over the window, summed from the
 * stored daily rows. Posts with no row are absent from the map. One read of
 * the posts' article ids, then one read per 30 posts (more only past 1000
 * rows): bounded by the number of posts, never per post.
 */
export async function loadGuideImpressions(now: Date = new Date()): Promise<Map<string, number>> {
  const admin = createAdminClient();
  const slugByArticle = new Map<string, string>();
  for (let from = 0; ; from += ROW_PAGE) {
    const { data, error } = await admin
      .from("blog_posts")
      .select("slug, gtf_article_id")
      .order("slug", { ascending: true })
      .range(from, from + ROW_PAGE - 1);
    if (error) throw new Error(`guides: ${error.message}`);
    const rows = (data ?? []) as Array<{ slug: string; gtf_article_id: string | null }>;
    for (const row of rows) if (row.gtf_article_id) slugByArticle.set(row.gtf_article_id, row.slug);
    if (rows.length < ROW_PAGE) break;
  }

  const since = windowStart(now);
  const ids = [...slugByArticle.keys()];
  const totals = new Map<string, number>();
  for (let at = 0; at < ids.length; at += ID_CHUNK) {
    const chunk = ids.slice(at, at + ID_CHUNK);
    for (let from = 0; ; from += ROW_PAGE) {
      const { data, error } = await admin
        .from("content_metrics")
        .select("article_id, impressions")
        .eq("source", "search_console")
        .gte("captured_on", since)
        .in("article_id", chunk)
        .order("article_id", { ascending: true })
        .order("captured_on", { ascending: true })
        .range(from, from + ROW_PAGE - 1);
      if (error) throw new Error(`guides: ${error.message}`);
      const rows = (data ?? []) as Array<{ article_id: string; impressions: number | null }>;
      for (const row of rows) {
        // A row with no impressions is a day measured without a count: it adds nothing.
        if (typeof row.impressions !== "number") continue;
        const slug = slugByArticle.get(row.article_id);
        if (slug) totals.set(slug, (totals.get(slug) ?? 0) + row.impressions);
      }
      if (rows.length < ROW_PAGE) break;
    }
  }
  return totals;
}

/**
 * The guides for a page. When the impressions cannot be read the list is
 * the newest posts, as with none measured: a page never fails for them.
 */
export async function loadGuides(posts: readonly BlogPostListing[], count: number = GUIDES_COUNT): Promise<GuideSelection> {
  let impressions = new Map<string, number>();
  try {
    impressions = await loadGuideImpressions();
  } catch (error) {
    console.error("guides: could not read Search Console impressions", error);
  }
  return selectGuides(posts, impressions, count);
}
