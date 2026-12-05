import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requirePaidAccess } from "@/lib/paid-access";
import { listVersions, openRevisionOf, revisionView } from "@/lib/articles/revisions";
import { NO_BUSINESS_RESPONSE, selectedBusinessId } from "@/lib/tenancy";

/**
 * The article modal's "New version ready" and "Versions": the version a
 * rewrite left waiting (with its document, for the preview) and the archived
 * versions. The `list_article_versions` tool's functions
 * (lib/articles/revisions.ts).
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await requirePaidAccess(user);
  if (denied) return denied;
  const businessId = await selectedBusinessId(supabase, user.id);
  if (!businessId) return NextResponse.json(NO_BUSINESS_RESPONSE, { status: 409 });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Article not found" }, { status: 404 });
  const admin = createAdminClient();
  const scope = { admin, userId: user.id, businessId, articleId: id };
  const versions = await listVersions(scope);
  if (!versions) return NextResponse.json({ error: "Article not found" }, { status: 404 });
  const open = await openRevisionOf(admin, scope);
  return NextResponse.json({
    pendingRevision: open ? { ...revisionView(open), canonical: open.canonical, content: open.content, qualityReport: open.quality_report } : null,
    versions,
  });
}
