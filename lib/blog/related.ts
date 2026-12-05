import { HTMLElement, parse } from "node-html-parser";
import { SITE_URL } from "@/lib/site";
import type { BlogPostListing } from "./posts";

/**
 * The template's Read next on a post page: links to related posts, added
 * by the page around the article, never written into it (the article body
 * is content managed in GetTrafficFast and is rendered as delivered).
 *
 * Most bodies end with a Read next section of their own, with one to three
 * links. The template adds posts until the page links at least
 * `READ_NEXT_TARGET` other posts, never one the body already links, so a
 * post with a long Read next of its own gets nothing more.
 *
 * Related means sharing the most words of the title (common words left
 * out); ties, and posts sharing none, go by newest. Deterministic and
 * pure, so a page renders the same list until a post is published.
 */

export const READ_NEXT_TARGET = 4;

const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from get how i in is it its me my of on or our so than that the their this to vs what when which who why will with you your".split(" ")
);

function titleWords(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
  );
}

/**
 * The slugs of this blog's posts the body links to, read on the parsed
 * tree: `/blog/<slug>` relative or on this site's origin.
 */
export function linkedPostSlugs(bodyHtml: string, siteUrl: string = SITE_URL): Set<string> {
  const slugs = new Set<string>();
  const root = parse(bodyHtml, { comment: false });
  for (const anchor of root.querySelectorAll("a")) {
    if (!(anchor instanceof HTMLElement)) continue;
    const href = anchor.getAttribute("href");
    if (!href) continue;
    let path: string;
    try {
      const url = new URL(href, `${siteUrl}/`);
      if (url.origin !== new URL(siteUrl).origin) continue;
      path = url.pathname;
    } catch {
      continue;
    }
    const match = /^\/blog\/([^/]+)\/?$/.exec(path);
    if (match) slugs.add(decodeURIComponent(match[1]));
  }
  return slugs;
}

/**
 * The posts to add under `current`: the most related first, excluding the
 * post itself and every post the body already links, as many as bring the
 * page to `target` linked posts.
 */
export function relatedPosts(
  current: Pick<BlogPostListing, "slug" | "title">,
  posts: readonly BlogPostListing[],
  alreadyLinked: ReadonlySet<string>,
  target: number = READ_NEXT_TARGET
): BlogPostListing[] {
  const linkedOthers = [...alreadyLinked].filter((slug) => slug !== current.slug).length;
  const wanted = Math.max(0, target - linkedOthers);
  if (wanted === 0) return [];
  const words = titleWords(current.title);
  return posts
    .map((post, index) => ({ post, index, shared: [...titleWords(post.title)].filter((word) => words.has(word)).length }))
    .filter(({ post }) => post.slug !== current.slug && !alreadyLinked.has(post.slug))
    .sort((a, b) => b.shared - a.shared || a.index - b.index)
    .slice(0, wanted)
    .map(({ post }) => post);
}
