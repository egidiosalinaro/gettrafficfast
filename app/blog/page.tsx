import type { Metadata } from "next";
import { BlogIndex } from "@/components/blog/blog-index";
import { listAllPostListings, type BlogPostListing } from "@/lib/blog/posts";
import { loadGuides } from "@/lib/blog/guides";
import { fallbackOnlyAtBuild } from "@/lib/blog/build-phase";
import { pageSlice } from "@/lib/blog/pagination";
import { blogUrl } from "@/lib/blog/structured-data";
import { DEFAULT_OG_IMAGE } from "@/lib/seo/page-metadata";

/**
 * The blog: the product's own output, published by the product.
 *
 * It used to be three hardcoded posts signed "GetTrafficFast Team", dated
 * December 2024, which is exactly the kind of thing this product is supposed
 * to make unnecessary. Now it reads the articles generated for this site's own
 * business, and shows an empty state when there are none.
 *
 * Page 1 of the index, with the guides; the older posts are on
 * /blog/page/2 and on (lib/blog/pagination.ts). Served from the CDN and
 * regenerated hourly, and at once when a post is stored (the receiver calls
 * lib/blog/revalidate.ts): docs/BLOG.md, "Caching".
 */

export const revalidate = 3600;

const DESCRIPTION =
  "Articles written by GetTrafficFast for GetTrafficFast: same pipeline, same schedule, no editing pass a customer would not get.";

export const metadata: Metadata = {
  title: "Blog - GetTrafficFast",
  description: DESCRIPTION,
  alternates: { canonical: blogUrl() },
  openGraph: {
    title: "Blog - GetTrafficFast",
    description: "Articles written by GetTrafficFast for GetTrafficFast: same pipeline, same schedule.",
    siteName: "GetTrafficFast",
    type: "website",
    url: blogUrl(),
    images: [{ ...DEFAULT_OG_IMAGE }],
  },
};

async function loadListings(): Promise<BlogPostListing[]> {
  try {
    return await listAllPostListings();
  } catch (error) {
    return fallbackOnlyAtBuild(error, [], "blog");
  }
}

export default async function BlogPage() {
  const posts = await loadListings();
  const guides = await loadGuides(posts);
  return <BlogIndex posts={pageSlice(posts, 1)} page={1} total={posts.length} guides={guides} />;
}
