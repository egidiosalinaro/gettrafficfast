import { createAdminClient } from "@/lib/supabase/admin";
import { extractDataset, extractFaq, type ArticleDataset, type FaqPair } from "@/lib/publishing/seo";
import { embedVideoFigures } from "@/lib/media/embed";
import { faqFrom, sanitizeBlogHtml } from "./receive";

/**
 * The public blog of gettrafficfa.st.
 *
 * There is no CMS and no hand-written posts: every row in `blog_posts` arrived
 * through the ordinary Webhooks integration, delivered by the same pipeline a
 * customer pays for. If the product cannot write and deliver a decent article
 * to its own site, the blog is empty — which is the honest state to show, and
 * a much louder signal than a page of invented samples.
 *
 * Reads go through the admin client because a visitor has no session. The
 * table holds nothing private: it IS the published blog.
 */

export interface BlogHero {
  url: string;
  alt: string;
  caption: string | null;
  /** True when the hero is already inside body_html, so it is not rendered twice. */
  embedded: boolean;
}

export interface BlogPostSummary {
  slug: string;
  title: string;
  excerpt: string;
  /** ISO day (YYYY-MM-DD), or null when the delivery carried no date. */
  date: string | null;
  hero: BlogHero | null;
}

export interface BlogPost extends BlogPostSummary {
  bodyHtml: string;
  metaDescription: string;
  /** The article's own title for search; null when the delivery only had the headline. */
  metaTitle: string | null;
  /** The FAQ as pairs: the delivery's, or read from the stored body for rows older than payload v5. */
  faq: FaqPair[];
  /**
   * ISO day the published article last changed, when the sender said so and
   * it is later than `date`; null otherwise. Never the delivery time: a
   * retried delivery is not an update.
   */
  modified: string | null;
  /**
   * The article's own data, read from its "From our data" section on the
   * stored body (lib/publishing/seo.ts); null when it has none. Read on the
   * body, not stored, so no column is needed and every row has it.
   */
  dataset: ArticleDataset | null;
}

export interface PostRow {
  slug: string;
  title: string;
  body_html: string;
  excerpt: string | null;
  meta_description: string | null;
  hero: unknown;
  published_on: string | null;
  updated_at: string | null;
  /** Added by 20261110200000_blog_posts_seo.sql: absent on a database that has not run it. */
  meta_title?: string | null;
  faq?: unknown;
  modified_at?: string | null;
  /** The delivery's media.videos, as received. */
  videos?: unknown;
}

/**
 * Every column, not a list: the three SEO columns arrive with a migration
 * applied after the deploy, and naming a column that does not exist yet
 * would fail the read and empty the blog. A missing column reads undefined.
 */
const SELECT = "*";

function toHero(value: unknown): BlogHero | null {
  if (!value || typeof value !== "object") return null;
  const hero = value as Record<string, unknown>;
  if (typeof hero.url !== "string" || !hero.url) return null;
  return {
    url: hero.url,
    alt: typeof hero.alt === "string" ? hero.alt : "",
    caption: typeof hero.caption === "string" ? hero.caption : null,
    embedded: hero.embedded === true,
  };
}

/** The stored media.videos entries that name a YouTube watch URL. */
function toVideos(value: unknown): Array<{ url: string; title: string; thumbnailUrl: string; slot: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const video = entry as Record<string, unknown>;
    const url = typeof video.url === "string" ? video.url : "";
    if (!/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(url)) return [];
    return [
      {
        url,
        title: typeof video.title === "string" ? video.title : "",
        thumbnailUrl: typeof video.thumbnail_url === "string" ? video.thumbnail_url : "",
        slot: typeof video.slot === "string" ? video.slot : "",
      },
    ];
  });
}

/** One stored row to one post. Pure, so the mapping is testable without a database. */
export function toPost(row: PostRow): BlogPost {
  const stamp = row.published_on ?? row.updated_at ?? null;
  const date = stamp ? stamp.slice(0, 10) : null;
  // A post delivered before payload v8 has its videos only in the row's
  // videos: they are put in the body here, so it shows them too (2026-12-17).
  const bodyHtml = sanitizeBlogHtml(embedVideoFigures(row.body_html ?? "", toVideos(row.videos)));
  const modifiedDay = typeof row.modified_at === "string" && !Number.isNaN(Date.parse(row.modified_at)) ? row.modified_at.slice(0, 10) : null;
  return {
    metaTitle: row.meta_title?.trim() || null,
    // What the sender extracted; a row from before payload v5 has none
    // stored, and the same structural read runs on its body here.
    faq: faqFrom(row.faq) ?? extractFaq(bodyHtml),
    dataset: extractDataset(bodyHtml, row.title),
    // "Updated" is said only for a change after the day it was published.
    modified: modifiedDay && (!date || modifiedDay > date) ? modifiedDay : null,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt ?? "",
    metaDescription: row.meta_description ?? row.excerpt ?? "",
    // Sanitised on receive as well; doing it again here covers rows stored
    // before the receiver sanitised, at the cost of one parse per render.
    bodyHtml,
    hero: toHero(row.hero),
    date,
  };
}

/**
 * The newest published posts, whole (a summary plus the SEO fields):
 * /llms.txt lists the meta description, capped at its own limit. The index
 * and the sitemap read `listAllPostListings`, which has no cap.
 */
export async function listPosts(limit = 50): Promise<BlogPost[]> {
  const { data, error } = await createAdminClient()
    .from("blog_posts")
    .select(SELECT)
    .order("published_on", { ascending: false, nullsFirst: false })
    .limit(limit);

  if (error) throw new Error(`blog: ${error.message}`);
  return (data ?? []).map((row: PostRow) => toPost(row));
}

/**
 * One published post as the index, the sitemap and the related links need
 * it: no body. `lastModified` is the row's `updated_at`, the time the
 * receiver last stored it: a first publish or a redelivery (a refresh, a
 * retry). A replayed delivery is refused before it is stored.
 */
export interface BlogPostListing {
  slug: string;
  title: string;
  excerpt: string;
  /** ISO day (YYYY-MM-DD) it was published, or null when the delivery carried no date. */
  date: string | null;
  /** ISO timestamp the stored row last changed; null on a row without one. */
  lastModified: string | null;
}

export interface ListingRow {
  slug: string;
  title: string;
  excerpt: string | null;
  published_on: string | null;
  updated_at: string | null;
}

/** Columns the base table has had since it was created, so this read never fails on an older schema. */
const LISTING_SELECT = "slug, title, excerpt, published_on, updated_at";

/** PostgREST answers at most this many rows per request on Supabase by default. */
export const LISTING_PAGE_ROWS = 1000;

/** A stored row to a listing. Pure. */
export function toListing(row: ListingRow): BlogPostListing {
  const stamp = row.published_on ?? row.updated_at ?? null;
  const lastModified = row.updated_at && !Number.isNaN(Date.parse(row.updated_at)) ? new Date(row.updated_at).toISOString() : null;
  return {
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt ?? "",
    date: stamp ? stamp.slice(0, 10) : null,
    lastModified,
  };
}

/**
 * Every published post, newest first, with no cap: the sitemap and the
 * paginated /blog index must list all of them. Until 2026-12-05 both read
 * `listPosts()`, capped at 50, so the oldest posts fell out of the sitemap
 * and off the index once the 51st was published. Read in pages of
 * LISTING_PAGE_ROWS, because PostgREST stops at that many rows per request.
 */
export async function listAllPostListings(): Promise<BlogPostListing[]> {
  const admin = createAdminClient();
  const rows: ListingRow[] = [];
  for (let from = 0; ; from += LISTING_PAGE_ROWS) {
    const { data, error } = await admin
      .from("blog_posts")
      .select(LISTING_SELECT)
      .order("published_on", { ascending: false, nullsFirst: false })
      .order("slug", { ascending: true })
      .range(from, from + LISTING_PAGE_ROWS - 1);
    if (error) throw new Error(`blog: ${error.message}`);
    const page = (data ?? []) as ListingRow[];
    rows.push(...page);
    if (page.length < LISTING_PAGE_ROWS) break;
  }
  return rows.map(toListing);
}

export async function getPost(slug: string): Promise<BlogPost | null> {
  const { data, error } = await createAdminClient()
    .from("blog_posts")
    .select(SELECT)
    .eq("slug", slug)
    .maybeSingle();

  if (error) throw new Error(`blog: ${error.message}`);
  return data ? toPost(data as PostRow) : null;
}
