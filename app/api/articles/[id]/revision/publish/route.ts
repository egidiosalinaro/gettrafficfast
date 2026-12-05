import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requirePaidAccess } from "@/lib/paid-access";
import { applyRevision } from "@/lib/articles/revisions";
import { NO_BUSINESS_RESPONSE, selectedBusinessId } from "@/lib/tenancy";

// Delivering the update hits the customer's site (up to 10s) plus DB writes.
export const maxDuration = 30;

/**
 * "Publish this version" on the article modal's New version ready: the
 * rewrite of a published article goes live through the shared update path.
 * The `apply_article_revision` tool's function (lib/articles/revisions.ts).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
  const body = (await request.json().catch(() => ({}))) as { acknowledgeQualityIssues?: unknown };
  const result = await applyRevision({
    admin: createAdminClient(),
    userId: user.id,
    businessId,
    articleId: id,
    acknowledgeQualityIssues: body.acknowledgeQualityIssues === true,
  });
  if (!result.ok) return NextResponse.json({ error: result.error, code: result.code, reasons: result.reasons }, { status: result.status });
  const { ok: _ok, ...applied } = result;
  void _ok;
  return NextResponse.json({ article: applied });
}
