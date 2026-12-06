import { NextResponse, type NextRequest } from "next/server";
import { isCronAuthorized } from "@/lib/cron-auth";
import { requestRecrawl } from "@/lib/seo/recrawl";
import { publicPageUrls } from "@/lib/seo/sitemap";
import { SITE_URL } from "@/lib/site";

/**
 * Asks the search engines to recrawl the fixed public pages (the home page,
 * /pricing, /about, /blog, the docs, the legal pages: the sitemap's own
 * list) after a deploy changed them. Posts are sent by the blog receiver
 * when they are stored. Called by hand or by a deploy step, with
 * `Authorization: Bearer <CRON_SECRET>`; each URL goes at most once an hour
 * (lib/seo/recrawl.ts). docs/BLOG.md, "IndexNow".
 */
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const outcome = await requestRecrawl(publicPageUrls(SITE_URL), { surface: "static-pages" });
  return NextResponse.json(outcome, { status: outcome.status === "failed" ? 502 : 200 });
}
