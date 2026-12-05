import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { selectedBusinessId } from "@/lib/tenancy";
import { listXPostDrafts, type XPostDraftFilter } from "@/lib/x-posts/store";

/**
 * The site's own X post drafts (docs/X_POSTS.md), as `list_x_post_drafts`
 * reads them: `status` ready (waiting on Today), posted, or all (default).
 * Through the user's session: RLS is the access control.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const businessId = await selectedBusinessId(supabase, user.id);
  if (!businessId) return NextResponse.json({ hasBusiness: false, drafts: [] });
  const raw = request.nextUrl.searchParams.get("status");
  const status: XPostDraftFilter = raw === "ready" || raw === "posted" ? raw : "all";
  const drafts = await listXPostDrafts(supabase, businessId, { status });
  if (drafts === null) return NextResponse.json({ error: "The post drafts could not be read right now." }, { status: 503 });
  return NextResponse.json({ hasBusiness: true, drafts });
}
