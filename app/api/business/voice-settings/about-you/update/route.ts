import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { NO_BUSINESS_RESPONSE, selectedBusinessId } from "@/lib/tenancy";
import { requirePaidAccess } from "@/lib/paid-access";
import { requireAccountCapacity } from "@/lib/limits/guard";
import { recordScreenAction } from "@/lib/limits/actions";
import { FACT_UPDATE_MAX } from "@/lib/agents/fact-update";
import { ABOUT_YOU_MAX } from "@/lib/voice/settings";
import { updateAboutYouFact } from "@/lib/voice/update-fact";

/**
 * "What changed?" on Today's "Still true?" card (lib/voice/update-fact.ts,
 * docs/VOICE.md), the screen's side of `update_about_you_fact`.
 *
 * POST `{ sentence, update }`: About you is rewritten once by the model so
 * the update replaces the stale sentence, judged by code, and saved the
 * way a Settings edit saves it. One model call inside the request, so the
 * paywall, the account's spend ceiling and its daily cap come first.
 */

export const maxDuration = 60;

/** Under maxDuration, so a slow provider is cut off before the function is. */
const DEADLINE_MS = 55_000;

const UpdateBody = z.object({
  sentence: z.string().trim().min(1).max(ABOUT_YOU_MAX),
  update: z.string().trim().min(1, "Say what changed.").max(FACT_UPDATE_MAX),
});

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await requirePaidAccess(user);
  if (denied) return denied;

  const businessId = await selectedBusinessId(supabase, user.id);
  if (!businessId) return NextResponse.json(NO_BUSINESS_RESPONSE, { status: 409 });

  const parsed = UpdateBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ error: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "Invalid input" }, { status: 400 });
  }

  const limited = await requireAccountCapacity(createAdminClient, user.id, "update_about_you_fact");
  if (limited) return limited;
  const startedAt = new Date();

  const result = await updateAboutYouFact({
    supabase,
    admin: createAdminClient,
    userId: user.id,
    businessId,
    sentence: parsed.data.sentence,
    update: parsed.data.update,
    source: "api.business.voice-settings.about-you.update",
    signal: AbortSignal.timeout(DEADLINE_MS),
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  recordScreenAction(createAdminClient, {
    userId: user.id,
    businessId,
    tool: "update_about_you_fact",
    startedAt,
    durationMs: Date.now() - startedAt.getTime(),
  });
  return NextResponse.json({
    aboutYou: result.aboutYou,
    written: result.written,
    removed: result.removed,
    confirmedOn: result.confirmedOn,
  });
}
