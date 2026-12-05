import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requirePaidAccess } from "@/lib/paid-access";
import { NO_BUSINESS_RESPONSE, selectedBusinessId } from "@/lib/tenancy";
import { postXPostDraft } from "@/lib/x-posts/store";

// One token refresh and one post on X, each up to 15 s.
export const maxDuration = 45;

/**
 * Post on X, for a post draft of the site's own (docs/X_POSTS.md): one
 * press, one post from the site's connected X account, through the metered
 * path every post takes. `postXPostDraft`, the function `post_on_x` calls
 * with `postDraftId`. The answer is the draft, recorded as posted with its
 * link; or the refusal with `code`.
 */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "You've been signed out. Sign in again." }, { status: 401 });
  const denied = await requirePaidAccess(user);
  if (denied) return denied;
  const businessId = await selectedBusinessId(supabase, user.id);
  if (!businessId) return NextResponse.json(NO_BUSINESS_RESPONSE, { status: 409 });
  const { id } = await context.params;
  const result = await postXPostDraft({ supabase, admin: createAdminClient(), userId: user.id, businessId, draftId: id });
  if (!result.ok) {
    return NextResponse.json({ error: result.error, code: result.code, resetAt: "resetAt" in result ? (result.resetAt ?? null) : null }, { status: result.status });
  }
  return NextResponse.json({ draft: result.draft, url: result.url });
}
