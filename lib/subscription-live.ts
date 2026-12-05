import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Whether a user holds a live subscription, read through the client given.
 *
 * Split from lib/subscription.ts so the middleware can ask the same question
 * with its own client: that module imports the request-scoped server client
 * (`next/headers`), which the middleware does not have. One rule, two
 * callers: `hasActiveSubscription` delegates here.
 */

export const LIVE_STATUSES = ["active", "trialing"] as const;

/**
 * True when the user has an active or trialing row whose period has not
 * ended. Only live rows are read, the one whose period runs latest first (no
 * period end at all first: a trial can lack one), and one row is enough.
 */
export async function readLiveSubscription(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("subscriptions")
    .select("*")
    .eq("user_id", userId)
    .in("status", [...LIVE_STATUSES])
    .order("current_period_end", { ascending: false, nullsFirst: true })
    .limit(1)
    .maybeSingle();

  if (error || !data) return false;

  // A trial may not have a period end yet: active or trialing is enough then.
  if (data.current_period_end) {
    return new Date(data.current_period_end as string) > new Date();
  }
  return true;
}
