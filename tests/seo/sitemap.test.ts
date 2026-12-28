import { describe, expect, it, vi } from "vitest";
import { FakeSupabase } from "../support/fake-supabase";
import { buildSitemap } from "@/lib/seo/sitemap";
import type { BlogPostListing } from "@/lib/blog/posts";
import { LEGAL_LAST_UPDATED } from "@/lib/legal";

/**
 * The sitemap lists every published post, not the newest 50, and its
 * lastmod is a date something changed: never the time of the request.
 * Fictional posts only.
 */

const m = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => m.db }));

import { listAllPostListings, LISTING_PAGE_ROWS, toListing } from "@/lib/blog/posts";

const BASE = "https://gettrafficfa.st";

function fictionalPosts(count: number): BlogPostListing[] {
  return Array.from({ length: count }, (_, index) => {
    const day = new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);
    return {
      slug: `fictional-post-${index + 1}`,
      title: `Fictional post ${index + 1}`,
      excerpt: "",
      date: day,
      lastModified: `${day}T08:00:00.000Z`,
    };
  }).reverse();
}

describe("the sitemap's contents", () => {
  it("lists every post, past the old cap of 50, after the eight public pages", () => {
    const posts = fictionalPosts(68);
    const entries = buildSitemap({ baseUrl: BASE, posts, builtAt: "2026-12-01T10:00:00.000Z" });
    const urls = entries.map((entry) => entry.url);
    expect(urls.slice(0, 8)).toEqual([
      BASE,
      `${BASE}/pricing`,
      `${BASE}/about`,
      `${BASE}/blog`,
      `${BASE}/docs`,
      `${BASE}/docs/mcp`,
      `${BASE}/privacy-policy`,
      `${BASE}/terms-and-conditions`,
    ]);
    expect(urls.filter((url) => url.includes("/blog/"))).toHaveLength(68);
    // The oldest post, the one a 50 cap dropped first, is there.
    expect(urls).toContain(`${BASE}/blog/fictional-post-1`);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("lists no redirect and no older index page", () => {
    const urls = buildSitemap({ baseUrl: BASE, posts: fictionalPosts(3), builtAt: null }).map((entry) => entry.url);
    expect(urls.some((url) => url.includes("/blog/page/"))).toBe(false);
    expect(urls.some((url) => url.includes("citation-index"))).toBe(false);
  });
});

describe("lastmod", () => {
  it("is the same on two builds of the same data, whatever the clock says", () => {
    const posts = fictionalPosts(5);
    // The clock runs days after every date in the data, the legal pages' included.
    const clock = Date.parse(`${LEGAL_LAST_UPDATED}T15:00:00Z`) + 4 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(clock));
    const first = buildSitemap({ baseUrl: BASE, posts, builtAt: "2026-12-01T10:00:00.000Z" });
    vi.setSystemTime(new Date(clock + 5 * 60 * 1000));
    const second = buildSitemap({ baseUrl: BASE, posts, builtAt: "2026-12-01T10:00:00.000Z" });
    vi.useRealTimers();
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    for (const entry of first) {
      if (entry.lastModified) expect(new Date(entry.lastModified).getTime()).toBeLessThan(clock);
    }
  });

  it("is a post's stored time, the newest post's for /blog, the legal date for the legal pages, the build for the rest", () => {
    const posts = fictionalPosts(3);
    const entries = buildSitemap({ baseUrl: BASE, posts, builtAt: "2026-12-01T10:00:00.000Z" });
    const at = (url: string) => entries.find((entry) => entry.url === url)?.lastModified;
    expect(at(`${BASE}/blog/fictional-post-2`)).toEqual(new Date("2026-01-02T08:00:00.000Z"));
    expect(at(`${BASE}/blog`)).toEqual(new Date("2026-01-03T08:00:00.000Z"));
    expect(at(`${BASE}/privacy-policy`)).toEqual(new Date(`${LEGAL_LAST_UPDATED}T00:00:00Z`));
    expect(at(`${BASE}/terms-and-conditions`)).toEqual(new Date(`${LEGAL_LAST_UPDATED}T00:00:00Z`));
    for (const path of ["", "/pricing", "/docs", "/docs/mcp"]) {
      expect(at(`${BASE}${path}`)).toEqual(new Date("2026-12-01T10:00:00.000Z"));
    }
  });

  it("is left out, not guessed, when the build time is unknown", () => {
    const entries = buildSitemap({ baseUrl: BASE, posts: [], builtAt: null });
    expect(entries.find((entry) => entry.url === `${BASE}/pricing`)).not.toHaveProperty("lastModified");
    expect(entries.find((entry) => entry.url === `${BASE}/blog`)).not.toHaveProperty("lastModified");
  });

  it("falls back to the publication day for a row stored without updated_at", () => {
    const post = toListing({ slug: "fictional", title: "Fictional", excerpt: null, published_on: "2026-03-04", updated_at: null });
    const [entry] = buildSitemap({ baseUrl: BASE, posts: [post], builtAt: null }).filter((e) => e.url.includes("/blog/"));
    expect(entry.lastModified).toEqual(new Date("2026-03-04"));
  });
});

describe("listAllPostListings", () => {
  it("reads every row, page after page, past PostgREST's 1,000-row cap", async () => {
    const total = LISTING_PAGE_ROWS + 205;
    m.db = new FakeSupabase({
      blog_posts: Array.from({ length: total }, (_, index) => ({
        slug: `fictional-${String(index).padStart(5, "0")}`,
        title: `Fictional ${index}`,
        excerpt: null,
        published_on: new Date(Date.UTC(2023, 0, 1) + index * 86_400_000).toISOString().slice(0, 10),
        updated_at: "2026-11-01T00:00:00.000Z",
        body_html: "<p>not read</p>",
      })),
    });
    const listings = await listAllPostListings();
    expect(listings).toHaveLength(total);
    expect(new Set(listings.map((post) => post.slug)).size).toBe(total);
    // Newest first, as the index shows them.
    expect(listings[0].date! >= listings[1].date!).toBe(true);
    expect(listings[0]).not.toHaveProperty("bodyHtml");
  });
});
