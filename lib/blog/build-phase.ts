/**
 * How a public page treats a blog read that failed, now that the pages are
 * regenerated in the background (docs/BLOG.md, "Caching").
 *
 * At build time the page is rendered empty and the build goes on: a build
 * without a database (a fork's CI, a self-hoster's first build) must not
 * fail for it, and the page is regenerated within the hour. After that the
 * error is thrown: Next.js then keeps serving the last good page and tries
 * again on a later request, instead of caching an empty blog, a sitemap
 * with no posts or a 404 for a post that exists.
 */
export function isBuildPhase(env: Record<string, string | undefined> = process.env): boolean {
  return env.NEXT_PHASE === "phase-production-build";
}

export function fallbackOnlyAtBuild<T>(error: unknown, fallback: T, label: string): T {
  console.error(`${label}: could not read the blog`, error);
  if (isBuildPhase()) return fallback;
  throw error;
}
