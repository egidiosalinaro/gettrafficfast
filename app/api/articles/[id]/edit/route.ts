import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requirePaidAccess } from "@/lib/paid-access";
import { editArticle } from "@/lib/articles/edit";
import { NO_BUSINESS_RESPONSE, selectedBusinessId } from "@/lib/tenancy";

// Delivering the update hits the customer's site (up to 10s) plus DB writes.
export const maxDuration = 30;

/**
 * The article modal's Edit: a written or published article's title (H1),
 * search title and description, stored with the old version archived, and
 * a live post updated on the site's destination. The `update_article`
 * tool's function (lib/articles/edit.ts). Free, behind the paywall like
 * Publish: it changes the customer's live site.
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
  const body = await request.json().catch(() => ({}));
  const result = await editArticle({ admin: createAdminClient(), userId: user.id, businessId, articleId: id, edit: body });
  if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  const { ok: _ok, ...edited } = result;
  void _ok;
  return NextResponse.json({ article: edited });
}
