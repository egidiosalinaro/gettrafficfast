import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { NO_BUSINESS_RESPONSE, selectedBusinessId } from "@/lib/tenancy";
import { editXPostDraft } from "@/lib/x-posts/store";

const Body = z.object({ text: z.string().trim().min(1).max(4000) });

/**
 * Edit a post draft of the site's own (docs/X_POSTS.md): the person's words
 * replace the draft's, saved as written, refused only when X would refuse
 * them (empty, over 280 characters). `editXPostDraft`, the function
 * `edit_x_post_draft` calls.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const businessId = await selectedBusinessId(supabase, user.id);
  if (!businessId) return NextResponse.json(NO_BUSINESS_RESPONSE, { status: 409 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "text: the post, 1 to 280 characters as X counts them" }, { status: 400 });
  const { id } = await context.params;
  const result = await editXPostDraft({ supabase, businessId, draftId: id, text: parsed.data.text });
  if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json({ draft: result.draft });
}
