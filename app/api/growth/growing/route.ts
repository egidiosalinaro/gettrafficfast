import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { listGrowthOpportunities } from "@/lib/lifecycle/grow-store";
import { NO_BUSINESS_RESPONSE, selectedBusinessId } from "@/lib/tenancy";

/**
 * Growth → "Growing" (docs/LIFECYCLE.md, "Grow what Google already shows"):
 * the selected site's articles with their main search, CTR against what
 * their position should earn, what GTF changed and the outcome; the
 * `list_growth_opportunities` tool's function. Read-only, stored rows.
 *
 * The site comes from the person's own businesses (`selectedBusinessId`);
 * the read itself runs on the service role, narrowed to that site, because
 * it also reads jobs and article events to apply the same rules the sweep
 * does.
 */
export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const businessId = await selectedBusinessId(supabase, user.id);
  if (!businessId) return NextResponse.json(NO_BUSINESS_RESPONSE, { status: 409 });
  try {
    return NextResponse.json(await listGrowthOpportunities(createAdminClient(), businessId, { limit: 100 }));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
