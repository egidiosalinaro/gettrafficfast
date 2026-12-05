import Link from "next/link";
import type { GuideSelection } from "@/lib/blog/guides";

/**
 * The guides on the /blog index: the posts Google showed most, then the
 * newest (lib/blog/guides.ts). The heading says which: "Popular guides" only
 * when at least one is ranked by Search Console impressions, and the line
 * under it says how. No number is shown.
 */
export function GuidesList({ guides }: { guides: GuideSelection }) {
  if (guides.posts.length === 0) return null;
  const popular = guides.rankedByImpressions > 0;
  return (
    <section aria-labelledby="guides" className="mb-16 rounded-lg border p-6">
      <h2 id="guides" className="text-2xl font-semibold mb-1">
        {popular ? "Popular guides" : "Latest guides"}
      </h2>
      <p className="text-sm text-muted-foreground mb-4">
        {popular
          ? "The posts Google Search showed most often in the last 28 days, then the newest."
          : "The newest posts."}
      </p>
      <ul className="space-y-2">
        {guides.posts.map((post) => (
          <li key={post.slug}>
            <Link href={`/blog/${post.slug}`} className="font-medium hover:text-primary underline-offset-4 hover:underline">
              {post.title}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
