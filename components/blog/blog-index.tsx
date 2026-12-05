import Link from "next/link";
import { LandingHeader } from "@/components/landing/header";
import { LandingFooter } from "@/components/landing/footer";
import { Breadcrumb } from "@/components/blog/breadcrumb";
import { GuidesList } from "@/components/blog/guides-list";
import type { BlogPostListing } from "@/lib/blog/posts";
import type { GuideSelection } from "@/lib/blog/guides";
import { pageCount, pagePath } from "@/lib/blog/pagination";
import { blogJsonLd, breadcrumbJsonLd, breadcrumbTrail, jsonLdScript } from "@/lib/blog/structured-data";

/**
 * One page of the /blog index (app/blog/page.tsx is page 1,
 * app/blog/page/[page]/page.tsx the older ones): the guides on page 1, the
 * page's posts, and a link to every page.
 */

function formatDate(date: string | null): string | null {
  if (!date) return null;
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return null;
  // A stored day is a UTC day.
  return parsed.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

export interface BlogIndexProps {
  posts: readonly BlogPostListing[];
  page: number;
  total: number;
  guides: GuideSelection | null;
}

export function BlogIndex({ posts, page, total, guides }: BlogIndexProps) {
  const pages = pageCount(total);
  return (
    <div className="min-h-screen flex flex-col">
      {[blogJsonLd(posts), breadcrumbJsonLd()].map((block) => (
        <script
          key={String(block["@type"])}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdScript(block) }}
        />
      ))}
      <LandingHeader />
      <main className="flex-1">
        <div className="w-full max-w-[1200px] mx-auto px-5 py-20">
          <Breadcrumb trail={breadcrumbTrail()} />
          <div className="mb-16">
            <h1 className="text-4xl md:text-5xl font-bold mb-4">{page > 1 ? `Blog, page ${page}` : "Blog"}</h1>
            <p className="text-xl text-muted-foreground max-w-2xl">
              Every post here was researched, written and published by
              GetTrafficFast, for GetTrafficFast. It is the product running on
              its own domain, which is also the only demo worth trusting.
            </p>
          </div>

          {guides && <GuidesList guides={guides} />}

          {posts.length > 0 ? (
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-8">
              {posts.map((post) => {
                const date = formatDate(post.date);
                return (
                  <article key={post.slug} className="bg-card border rounded-lg p-6 hover:shadow-lg transition-shadow">
                    {date && <time className="text-sm text-muted-foreground mb-4 block">{date}</time>}
                    <h2 className="text-xl font-semibold mb-3">
                      <Link href={`/blog/${post.slug}`} className="hover:text-primary transition-colors">
                        {post.title}
                      </Link>
                    </h2>
                    <p className="text-muted-foreground mb-4 line-clamp-3">{post.excerpt}</p>
                    <Link href={`/blog/${post.slug}`} className="text-sm font-medium text-primary hover:underline">
                      Read more →
                    </Link>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border p-8 max-w-[640px]">
              <p className="mb-2 font-medium">No posts yet.</p>
              <p className="text-muted-foreground text-sm">
                The invented sample posts that used to fill this page are gone.
                What appears here next will have come out of the same pipeline a
                customer pays for, on the same daily schedule.
              </p>
            </div>
          )}

          {pages > 1 && (
            <nav aria-label="Blog pages" className="mt-16 flex flex-wrap items-center gap-3 text-sm">
              {page > 1 && (
                <Link href={pagePath(page - 1)} rel="prev" className="underline underline-offset-4 hover:opacity-70">
                  ← Newer posts
                </Link>
              )}
              {Array.from({ length: pages }, (_, index) => index + 1).map((n) =>
                n === page ? (
                  <span key={n} aria-current="page" className="font-semibold">
                    {n}
                  </span>
                ) : (
                  <Link key={n} href={pagePath(n)} className="underline underline-offset-4 hover:opacity-70">
                    {n}
                  </Link>
                )
              )}
              {page < pages && (
                <Link href={pagePath(page + 1)} rel="next" className="underline underline-offset-4 hover:opacity-70">
                  Older posts →
                </Link>
              )}
            </nav>
          )}
        </div>
      </main>
      <LandingFooter />
    </div>
  );
}
