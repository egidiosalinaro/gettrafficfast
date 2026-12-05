import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { loadArticleLiveUrl } from "@/lib/analytics/article-urls";
import { selectedBusinessId } from "@/lib/tenancy";

/**
 * One published article's live address: the redirect follower's latest
 * answer and the earlier addresses Search Console rows are also counted
 * from (lib/analytics/article-urls.ts, the `liveUrl` of `get_article`).
 * Read through the person's own session, so RLS is the access control.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const businessId = await selectedBusinessId(supabase, user.id);
  if (!businessId) return NextResponse.json({ liveUrl: null });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Article not found" }, { status: 404 });
  const { data: article } = await supabase
    .from("articles")
    .select("id, status, published_url")
    .eq("id", id)
    .eq("business_id", businessId)
    .maybeSingle();
  if (!article) return NextResponse.json({ error: "Article not found" }, { status: 404 });
  const liveUrl =
    article.status === "published"
      ? await loadArticleLiveUrl(supabase, businessId, { id: article.id as string, publishedUrl: (article.published_url as string | null) ?? null })
      : null;
  return NextResponse.json({ liveUrl });
}
