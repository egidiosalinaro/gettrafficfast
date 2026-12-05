import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { BlogIndex } from "@/components/blog/blog-index";
import { listAllPostListings, type BlogPostListing } from "@/lib/blog/posts";
import { fallbackOnlyAtBuild } from "@/lib/blog/build-phase";
import { pageCount, pagePath, pageSlice, parsePageParam } from "@/lib/blog/pagination";
import { SITE_URL } from "@/lib/site";

/**
 * The older pages of the /blog index: /blog/page/2 and on, each its own
 * canonical. /blog/page/1 is /blog. A page past the last answers 404.
 * Rendered on first request, then served from the CDN like /blog.
 */

export const revalidate = 3600;

/** None at build time: every page is rendered on its first request, then cached. */
export function generateStaticParams(): Array<{ page: string }> {
  return [];
}

interface PageProps {
  params: Promise<{ page: string }>;
}

async function loadListings(): Promise<BlogPostListing[]> {
  try {
    return await listAllPostListings();
  } catch (error) {
    return fallbackOnlyAtBuild(error, [], "blog");
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const page = parsePageParam((await params).page);
  if (!page) return { title: "Blog - GetTrafficFast" };
  const url = `${SITE_URL}${pagePath(page)}`;
  const title = `Blog, page ${page} - GetTrafficFast`;
  return {
    title,
    description: `Older articles written by GetTrafficFast for GetTrafficFast, page ${page}.`,
    alternates: { canonical: url },
    openGraph: { title, siteName: "GetTrafficFast", type: "website", url },
  };
}

export default async function BlogOlderPage({ params }: PageProps) {
  const raw = (await params).page;
  if (raw === "1") permanentRedirect("/blog");
  const page = parsePageParam(raw);
  if (!page) notFound();
  const posts = await loadListings();
  if (page > pageCount(posts.length)) notFound();
  return <BlogIndex posts={pageSlice(posts, page)} page={page} total={posts.length} guides={null} />;
}
