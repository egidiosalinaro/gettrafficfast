import { revalidatePath } from "next/cache";

/**
 * What a stored post makes stale, and its refresh.
 *
 * The public pages are served from the CDN and regenerated at most hourly
 * (docs/BLOG.md, "Caching"). A post the receiver has just stored must not
 * wait that hour, so the receiver calls this: the post's own page, every
 * other post page (their Read next lists and a slug that changed), the
 * /blog index and its pages, the home page (its guides fall back to the
 * newest posts) and the sitemap. Regeneration is lazy: each page is rebuilt
 * on its next request, not all at once.
 */
export const PATHS_STALE_AFTER_PUBLISH = [
  { path: "/blog/[slug]", type: "page" },
  { path: "/blog/page/[page]", type: "page" },
  { path: "/blog" },
  { path: "/" },
  { path: "/sitemap.xml" },
] as const;

/**
 * Marks the blog's pages stale after a post was stored. Never throws: the
 * post is stored either way, and the hourly regeneration catches up.
 */
export function revalidateBlog(slug: string): void {
  try {
    revalidatePath(`/blog/${slug}`);
    for (const entry of PATHS_STALE_AFTER_PUBLISH) {
      if ("type" in entry) revalidatePath(entry.path, entry.type);
      else revalidatePath(entry.path);
    }
  } catch (error) {
    console.error("blog receiver: could not revalidate the blog pages", (error as Error).message);
  }
}
