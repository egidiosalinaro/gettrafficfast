import { describe, expect, it, vi } from "vitest";
import type { BlogPostListing } from "@/lib/blog/posts";
import { linkedPostSlugs, READ_NEXT_TARGET, relatedPosts } from "@/lib/blog/related";
import { pageCount, pagePath, pageSlice, parsePageParam, POSTS_PER_PAGE } from "@/lib/blog/pagination";
import { hasReadNext } from "@/lib/blog/anatomy";

/**
 * The post template's Read next, the /blog pages, and the revalidation
 * that must never fail a delivery. Fictional posts only.
 */

const listing = (slug: string, title: string): BlogPostListing => ({ slug, title, excerpt: "", date: null, lastModified: null });

const POSTS = [
  listing("sourdough-starter-care", "Sourdough starter care for beginners"),
  listing("bakery-pricing", "How a small bakery sets its prices"),
  listing("sourdough-hydration", "Sourdough hydration explained"),
  listing("croissant-lamination", "Croissant lamination at home"),
  listing("sourdough-scoring", "Scoring sourdough loaves"),
  listing("bakery-opening-hours", "Choosing bakery opening hours"),
];

describe("linkedPostSlugs", () => {
  it("reads this blog's post links, relative or absolute, and nothing else", () => {
    const body = [
      '<p><a href="/blog/sourdough-hydration">one</a>',
      '<a href="https://gettrafficfa.st/blog/bakery-pricing/">two</a>',
      '<a href="https://elsewhere.example/blog/croissant-lamination">other site</a>',
      '<a href="/pricing">pricing</a> <a href="/blog">index</a></p>',
    ].join("");
    expect([...linkedPostSlugs(body)].sort()).toEqual(["bakery-pricing", "sourdough-hydration"]);
  });
});

describe("relatedPosts", () => {
  const current = POSTS[0];

  it("brings the page to four linked posts, the most related first, never the post itself", () => {
    const related = relatedPosts(current, POSTS, new Set());
    expect(related).toHaveLength(READ_NEXT_TARGET);
    expect(related.map((p) => p.slug).slice(0, 2)).toEqual(["sourdough-hydration", "sourdough-scoring"]);
    expect(related.map((p) => p.slug)).not.toContain(current.slug);
  });

  it("adds only what the body's own Read next lacks, and never a post it already links", () => {
    const linked = new Set(["sourdough-hydration", "bakery-pricing", "croissant-lamination"]);
    const related = relatedPosts(current, POSTS, linked);
    expect(related).toHaveLength(1);
    expect(related[0].slug).toBe("sourdough-scoring");
    expect(relatedPosts(current, POSTS, new Set(["a", "b", "c", "d"]))).toEqual([]);
  });

  it("does not count a link to the post itself as a related one", () => {
    expect(relatedPosts(current, POSTS, new Set([current.slug]))).toHaveLength(READ_NEXT_TARGET);
  });
});

describe("hasReadNext", () => {
  it("finds the body's own Read next heading", () => {
    expect(hasReadNext('<p>Body</p><h2 id="read-next">Read next</h2><ul><li>x</li></ul>')).toBe(true);
    expect(hasReadNext("<p>Body</p><h2>Why it matters</h2>")).toBe(false);
  });
});

describe("the /blog pages", () => {
  it("puts every post on some page, each page linking the others", () => {
    const total = POSTS_PER_PAGE * 2 + 3;
    const items = Array.from({ length: total }, (_, index) => index);
    expect(pageCount(total)).toBe(3);
    const seen = [1, 2, 3].flatMap((page) => pageSlice(items, page));
    expect(seen).toEqual(items);
    expect(pageCount(0)).toBe(1);
  });

  it("uses /blog for page 1 and path segments after it", () => {
    expect(pagePath(1)).toBe("/blog");
    expect(pagePath(2)).toBe("/blog/page/2");
  });

  it("accepts only whole page numbers from 2", () => {
    expect(parsePageParam("2")).toBe(2);
    expect(parsePageParam("12")).toBe(12);
    for (const bad of ["1", "0", "02", "-2", "2.5", "two", ""]) expect(parsePageParam(bad)).toBeNull();
  });
});

describe("revalidateBlog", () => {
  it("never fails the delivery when revalidation throws", async () => {
    vi.resetModules();
    vi.doMock("next/cache", () => ({
      revalidatePath: () => {
        throw new Error("outside a request");
      },
    }));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { revalidateBlog } = await import("@/lib/blog/revalidate");
    expect(() => revalidateBlog("fictional")).not.toThrow();
    expect(spy).toHaveBeenCalled();
    vi.doUnmock("next/cache");
  });
});
