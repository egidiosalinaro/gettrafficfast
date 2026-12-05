import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requirePaidAccess } from "@/lib/paid-access";
import { restoreVersion } from "@/lib/articles/revisions";
import { NO_BUSINESS_RESPONSE, selectedBusinessId } from "@/lib/tenancy";

// Delivering the update hits the customer's site (up to 10s) plus DB writes.
export const maxDuration = 30;

/**
 * Restore in the article modal's Versions: an archived version put back
 * through the shared update path, the current one archived first. The
 * `restore_article_version` tool's function (lib/articles/revisions.ts).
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
  const body = (await request.json().catch(() => ({}))) as { version?: unknown };
  const version = Number(body.version);
  if (!Number.isInteger(version) || version < 1) return NextResponse.json({ error: "Say which version to restore." }, { status: 400 });
  const result = await restoreVersion({ admin: createAdminClient(), userId: user.id, businessId, articleId: id, version });
  if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  const { ok: _ok, ...restored } = result;
  void _ok;
  return NextResponse.json({ article: restored });
}
