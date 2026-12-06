import type { MetadataRoute } from "next";
import type { BlogPostListing } from "@/lib/blog/posts";
import { LEGAL_LAST_UPDATED } from "@/lib/legal";

/**
 * The sitemap (app/sitemap.ts, served at /sitemap.xml): the public pages and every published post.
 *
 * Every post, read with no cap (`listAllPostListings`). Until 2026-12-05 it
 * read the 50 newest, so each new post pushed the oldest one out.
 *
 * lastmod is a date something changed, never the time of the request (it
 * was, for the fixed pages, so it moved on every fetch and said nothing):
 * - a post: when the receiver last stored it (`updated_at`), else its day;
 * - /blog: the newest of those, since it lists them;
 * - the privacy policy and the terms: LEGAL_LAST_UPDATED, the date they say;
 * - the home page, /pricing, /about and the docs: when this deployment was built
 *   (SITE_BUILT_AT, next.config.ts), since their text ships with the code;
 *   left out when that is unknown rather than guessed.
 */

export interface SitemapInput {
  baseUrl: string;
  posts: readonly BlogPostListing[];
  builtAt: string | null;
}

function postModified(post: BlogPostListing): Date | null {
  const stamp = post.lastModified ?? post.date;
  if (!stamp) return null;
  const date = new Date(stamp);
  return Number.isNaN(date.getTime()) ? null : date;
}

const withLastModified = (date: Date | null) => (date ? { lastModified: date } : {});

/** Pure: the sitemap for a list of posts and a build time. */
export function buildSitemap({ baseUrl, posts, builtAt }: SitemapInput): MetadataRoute.Sitemap {
  const built = builtAt && !Number.isNaN(Date.parse(builtAt)) ? new Date(builtAt) : null;
  const legal = new Date(`${LEGAL_LAST_UPDATED}T00:00:00Z`);
  const newestPost = posts.reduce<Date | null>((latest, post) => {
    const modified = postModified(post);
    return modified && (!latest || modified > latest) ? modified : latest;
  }, null);

  const routes: MetadataRoute.Sitemap = [
    { url: baseUrl, ...withLastModified(built), changeFrequency: "daily", priority: 1 },
    { url: `${baseUrl}/pricing`, ...withLastModified(built), changeFrequency: "weekly", priority: 0.9 },
    // What the product is, who it is for and who makes it (app/about).
    { url: `${baseUrl}/about`, ...withLastModified(built), changeFrequency: "monthly", priority: 0.6 },
    { url: `${baseUrl}/blog`, ...withLastModified(newestPost), changeFrequency: "daily", priority: 0.8 },
    // The documentation: how the product works and how it measures, read by
    // people and by agents deciding whether to connect it.
    { url: `${baseUrl}/docs`, ...withLastModified(built), changeFrequency: "weekly", priority: 0.8 },
    // The MCP reference: the page MCP registries and agent directories link to.
    { url: `${baseUrl}/docs/mcp`, ...withLastModified(built), changeFrequency: "weekly", priority: 0.8 },
    // No redirect is listed (lib/legacy-redirects.ts): a sitemap must list
    // only pages that answer 200. Search Console reported one as "Page with
    // redirect" on 2026-11-12. The older /blog/page/N pages are not listed
    // either: they are reached from /blog, and every post they list is here.
    { url: `${baseUrl}/privacy-policy`, lastModified: legal, changeFrequency: "monthly", priority: 0.3 },
    { url: `${baseUrl}/terms-and-conditions`, lastModified: legal, changeFrequency: "monthly", priority: 0.3 },
  ];

  const blog: MetadataRoute.Sitemap = posts.map((post) => ({
    url: `${baseUrl}/blog/${post.slug}`,
    ...withLastModified(postModified(post)),
    changeFrequency: "weekly" as const,
    priority: 0.7,
  }));

  return [...routes, ...blog];
}


/**
 * The fixed public pages' URLs, in the sitemap's order: what POST
 * /api/indexnow sends for recrawl after a deploy (lib/seo/recrawl.ts). The
 * posts are sent by the receiver when stored, so none is listed here.
 */
export function publicPageUrls(baseUrl: string): string[] {
  return buildSitemap({ baseUrl, posts: [], builtAt: null }).map((entry) => entry.url);
}
