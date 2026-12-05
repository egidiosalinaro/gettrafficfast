import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";
import { listAllPostListings, type BlogPostListing } from "@/lib/blog/posts";
import { fallbackOnlyAtBuild } from "@/lib/blog/build-phase";
import { buildSitemap } from "@/lib/seo/sitemap";

/**
 * /sitemap.xml, built by lib/seo/sitemap.ts (every post, real lastmod).
 * Served from the CDN, regenerated hourly and when a post is stored
 * (lib/blog/revalidate.ts). A failed read keeps the last good sitemap
 * (lib/blog/build-phase.ts) instead of serving one with no posts.
 */
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  let posts: BlogPostListing[];
  try {
    posts = await listAllPostListings();
  } catch (error) {
    posts = fallbackOnlyAtBuild(error, [], "sitemap");
  }
  return buildSitemap({ baseUrl: SITE_URL, posts, builtAt: process.env.SITE_BUILT_AT ?? null });
}
