import type { SupabaseClient } from "@supabase/supabase-js";
import { loadPlatformUse } from "@/lib/placements/read";
import { REPLY_SURFACES, surfaceLabel } from "@/lib/placements/surfaces";
import { surfaceUseLine, type SurfaceUse } from "@/lib/placements/surface-use";
import { parseVoiceSettings, type VoiceSettings } from "./settings";
import { STALE_AFTER_DAYS, staleFacts, type StaleFact } from "./staleness";

/**
 * Settings → Voice as the form reads it (GET /api/business/voice-settings)
 * and `get_voice_settings` answers it: the site's tone, person, About you
 * and notes. Tolerant on read: a malformed column reads as the defaults.
 * The row is read by id AND owner, so another account's site reads as none.
 *
 * `staleFacts` is derived on read, never stored: the sentences of About you
 * whose date is more than `staleAfterDays` old as of `now`
 * (lib/voice/staleness.ts). Empty when nothing is dated, or nothing is old.
 *
 * `platforms` (2026-12-06) is "Where you reply": every platform GTF finds
 * conversations on, with what the site did there (replies posted,
 * proposals passed over) and whether it is proposed, turned off or quiet
 * (lib/placements/surface-use.ts). Null when the site's rows could not be
 * read: unknown, not "all on".
 */
export interface PlatformChoice extends SurfaceUse {
  label: string;
  /** Why it is not proposed, as Settings says it; null when it is. */
  line: string | null;
}
export async function loadVoiceSettings(
  supabase: SupabaseClient,
  userId: string,
  businessId: string | null,
  now: Date = new Date()
): Promise<{
  hasBusiness: boolean;
  settings: VoiceSettings;
  staleFacts: StaleFact[];
  staleAfterDays: number;
  platforms: PlatformChoice[] | null;
}> {
  const { data: business } = businessId
    ? await supabase
        .from("businesses")
        .select("id, voice_settings")
        .eq("id", businessId)
        .eq("user_id", userId)
        .maybeSingle()
    : { data: null };

  const settings = parseVoiceSettings(business?.voice_settings);
  const use = business && businessId ? await loadPlatformUse(supabase, businessId, settings.excludedSurfaces, now) : null;
  const byPlatform = new Map((use?.use ?? []).map((u) => [u.surface, u]));
  const platforms: PlatformChoice[] | null = use
    ? REPLY_SURFACES.map((surface) => {
        const u = byPlatform.get(surface) ?? { surface, posted: 0, passedOver: 0, state: "on" as const };
        const label = surfaceLabel(surface);
        return { ...u, label, line: surfaceUseLine(u, label) };
      })
    : null;
  return {
    platforms,
    hasBusiness: Boolean(business),
    settings,
    staleFacts: staleFacts(settings.aboutYou, now, { confirmations: settings.confirmedFacts }),
    staleAfterDays: STALE_AFTER_DAYS,
  };
}
