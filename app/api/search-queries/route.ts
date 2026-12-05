import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { loadSearchQueries, MAX_QUERY_LIMIT, type SearchQuerySort } from "@/lib/analytics/search-queries";
import { selectedBusinessId } from "@/lib/tenancy";

/**
 * The selected site's Google searches per page: Growth → Google → Top
 * searches, and the article modal's list (`?articleId=`). `?days=7` for 7
 * settled days, else 28; `page`, `query`, `limit`, `sort` as the
 * `get_search_queries` tool takes them, through the same function
 * (lib/analytics/search-queries.ts).
 *
 * Through the person's own session, so RLS is the access control. Stored
 * rows only: Google is not asked.
 */

const SORTS = new Set(["impressions", "clicks", "position"]);

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const params = request.nextUrl.searchParams;
    const days = params.get("days") === "7" ? 7 : 28;
    const businessId = await selectedBusinessId(supabase, user.id);
    if (!businessId) return NextResponse.json({ error: "No site selected" }, { status: 404 });

    const limit = Number(params.get("limit"));
    const sort = params.get("sort");
    return NextResponse.json(
      await loadSearchQueries(supabase, businessId, {
        days,
        articleId: params.get("articleId") ?? undefined,
        page: params.get("page") ?? undefined,
        query: params.get("query") ?? undefined,
        limit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, MAX_QUERY_LIMIT) : undefined,
        sort: sort && SORTS.has(sort) ? (sort as SearchQuerySort) : undefined,
      })
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
