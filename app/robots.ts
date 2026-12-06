import type { MetadataRoute } from "next";
import { CRAWLABLE_ASSETS, CRAWLABLE_PREFIXES, CRAWLABLE_REDIRECTS, LLMS_TXT_PATH } from "@/lib/public-paths";
import { aiCrawlerGroups } from "@/lib/ai-crawlers";
import { SITE_URL } from "@/lib/site";
import { recrawlKeyFilePath } from "@/lib/seo/recrawl";

/**
 * Tells a crawler where the sitemap is, and not to spend its fetches on the
 * signed-in product. Those paths redirect to an HTML sign-up page, which is
 * not a document worth indexing.
 *
 * The AI search and answer crawlers, and the training ones, are named in
 * groups of their own with the same rules as `*` (lib/ai-crawlers.ts, where
 * the training choice is made and can be flipped). A crawler that finds its
 * name stops reading `*`, so every group carries the full rule set.
 *
 * Temporary since 2026-12-05: the removed Citation Index pages are allowed
 * (CRAWLABLE_REDIRECTS, lib/public-paths.ts) so Google can read their
 * permanent redirect and drop them; under `Disallow: /` it reported them as
 * "blocked by robots.txt" and kept them indexed. Remove once Search Console
 * shows no impressions for them.
 *
 * With INDEXNOW_KEY set, the key file (`/<key>.txt`) is allowed too, in
 * every group: a search engine that may not fetch it cannot verify the key
 * and drops the submissions (docs/BLOG.md, "IndexNow"). /about is a public
 * page like /pricing (CRAWLABLE_PREFIXES).
 */
export default function robots(): MetadataRoute.Robots {
  const keyFile = recrawlKeyFilePath();
  const site = {
    allow: [
      "/$",
      "/sitemap.xml",
      LLMS_TXT_PATH,
      ...(keyFile ? [keyFile] : []),
      ...CRAWLABLE_PREFIXES,
      ...CRAWLABLE_ASSETS,
      ...CRAWLABLE_REDIRECTS,
    ],
    disallow: ["/", "/pricing/success", "/pricing/cancel"],
  };
  return {
    rules: [{ userAgent: "*", ...site }, ...aiCrawlerGroups(site)],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
