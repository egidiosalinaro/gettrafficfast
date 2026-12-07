import type { SupabaseClient } from "@supabase/supabase-js";
import { expiredRecently, todayViewCounts, viewCounts, type TodayViewId } from "@/lib/placements/inbox-view";
import { businessHostname, businessLabel } from "@/lib/domain/business-display";
import type { BusinessSummary } from "@/lib/tenancy";
import {
  loadAiCitations,
  loadToday,
  loadTodayReplies,
  platformUseOf,
  readAllCountRows,
  viewRowOf,
  withPlatformOff,
} from "@/lib/placements/read";
import { loadRemovals, withRemoval } from "@/lib/placements/removed";
import { linkFinding, X_RECENT_SEARCH_MS } from "@/lib/placements/reply-link";
import { replyLinkFinderFor } from "@/lib/placements/reply-link-search";
import { todayLinks, type TodayLinks, type TodayReply } from "@/lib/placements/today";
import { parseVoiceSettings } from "@/lib/voice/settings";
import { staleFacts } from "@/lib/voice/staleness";
import { loadPostOfTheDay, type PostOfTheDay } from "@/lib/x-posts/store";
import { getDiscoveryProviders } from "@/lib/providers/discovery/registry";
import { isXApiEnabled } from "@/lib/providers/x/api";
import { loadGtfDay, type GtfDay } from "./gtf-day";
import { alsoTodayItems, type AlsoTodayItem, type PushProposal } from "./also-today";

/**
 * The Today screen as one read (2026-11-14): `GET /api/today` answers it and
 * `get_today` returns it, so the screen and an agent see the same list.
 *
 * - `progress`: "N of G replies" and where today's links stand, from
 *   `loadToday` (the rule of the count and the Today sheet) and `todayLinks`.
 * - `counts`: the rows of each tab (To do, Posted, Archive), by the rules
 *   the inbox counts with (`viewCounts` over every row, read in pages).
 * - `alsoToday`: what else needs a gesture today (./also-today.ts).
 * - `postOfTheDay`: the post drafts of the site's own on X waiting for Post
 *   on X, Edit or Skip, or why there is none today (docs/X_POSTS.md).
 * - `gtfToday`: what GTF did today and does next (./gtf-day.ts).
 * - `expired`: the replies whose window ended in the last day, said under
 *   To do so nothing an agent listed this morning vanishes without a word.
 * - `site` and `otherSites`: which site this is, and how many replies wait
 *   in To do on the caller's other sites, with the switch to them.
 *
 * Through the caller's client: RLS is the access control, `business_id`
 * the scope. Nothing here calls a model or a paid API. Whether GTF looks for
 * links on X needs the platform's X ledger, read with `admin` only when a
 * reply without a link could be looked for.
 */

export interface TodayScreen {
  progress: {
    posted: number;
    goal: number | null;
    timeZone: string;
    /** Null with no reply today, or when today's list could not be read. */
    links: TodayLinks | null;
  };
  /** Null when the rows could not be counted: unknown, not zero. */
  counts: Record<TodayViewId, number> | null;
  alsoToday: AlsoTodayItem[];
  /** Null when the drafts could not be read: unknown, and the card is not shown. */
  postOfTheDay: PostOfTheDay | null;
  /**
   * What GTF did today and what it does next (./gtf-day.ts), said when To do
   * is empty so the day does not read as empty. Counts are null when they
   * could not be read.
   */
  gtfToday: GtfDay;
  /** Null when the rows could not be read: unknown, not zero. */
  expired: { recent: number; line: string | null } | null;
  /** The site this screen is about; null when the caller's sites were not given. */
  site: TodaySite | null;
  /** The caller's other sites, oldest first, with how many replies wait in their To do (null: not counted). */
  otherSites: TodayOtherSite[];
}

export interface TodaySite {
  id: string;
  name: string;
  domain: string | null;
}

export interface TodayOtherSite extends TodaySite {
  todo: number | null;
}

type Row = Record<string, unknown>;

/** At most this many posted replies without a link are checked for a stopped search. */
const UNLINKED_MAX = 50;

/** Push page 3 proposals waiting for the person (docs/LIFECYCLE.md). Empty when they could not be read. */
async function loadPushProposals(supabase: SupabaseClient, businessId: string): Promise<PushProposal[]> {
  const { data, error } = await supabase
    .from("article_pushes")
    .select("id, article_id, main_query, links, new_title, new_meta_description, articles!inner ( title:canonical->>title )")
    .eq("business_id", businessId)
    .eq("status", "proposed")
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) return [];
  return ((data ?? []) as Row[]).map((row) => {
    const joined = row.articles as { title?: string | null } | Array<{ title?: string | null }> | null;
    const title = (Array.isArray(joined) ? joined[0] : joined)?.title ?? "";
    const links = Array.isArray(row.links) ? (row.links as Array<{ status?: string }>) : [];
    return {
      id: String(row.id),
      articleId: String(row.article_id),
      title,
      mainQuery: String(row.main_query ?? ""),
      proposedLinks: links.filter((l) => l.status === "proposed").length,
      newTitle: Boolean(row.new_title || row.new_meta_description),
    };
  });
}

/**
 * Posted replies on X of the last 7 days with no link and not removed, with
 * their link searches: the candidates for "paste its link".
 */
async function loadUnlinkedReplies(supabase: SupabaseClient, businessId: string, now: Date): Promise<TodayReply[]> {
  const { data, error } = await supabase
    .from("placement_targets")
    .select("id, status, surface, published_at")
    .eq("business_id", businessId)
    .eq("status", "published_manually")
    .eq("surface", "x")
    .is("published_url", null)
    .gte("published_at", new Date(now.getTime() - X_RECENT_SEARCH_MS).toISOString())
    .order("published_at", { ascending: false })
    .limit(UNLINKED_MAX);
  if (error) return [];
  const rows = (data ?? []) as Row[];
  const removals = await loadRemovals(
    supabase,
    businessId,
    rows.map((row) => row.id as string)
  );
  // Removals unreadable: nothing is offered rather than a reply that may be gone.
  if (!removals) return [];
  const live = rows.map((row) => withRemoval(row, removals)).filter((row) => !row.removed_at);
  return (await loadTodayReplies(supabase, businessId, live, null)) ?? [];
}

/**
 * How many rows each tab holds, null when the rows could not be read; and
 * the platforms the site does not reply on (empty when unknown).
 */
async function loadTabCounts(
  supabase: SupabaseClient,
  businessId: string,
  now: Date
): Promise<{ counts: Record<TodayViewId, number> | null; expired: number | null; silenced: Set<string> }> {
  const [counted, removals, citations, business] = await Promise.all([
    readAllCountRows(supabase, businessId),
    loadRemovals(supabase, businessId),
    loadAiCitations(supabase, businessId),
    supabase.from("businesses").select("voice_settings").eq("id", businessId).maybeSingle(),
  ]);
  if (counted.error) return { counts: null, expired: null, silenced: new Set() };
  // A platform the site does not reply on is not To do (2026-12-06): the
  // rule the inbox lists with (`platformUseOf`).
  const excluded = parseVoiceSettings((business.data as { voice_settings?: unknown } | null)?.voice_settings).excludedSurfaces;
  const { silenced } = platformUseOf(counted.data, citations, excluded, now.getTime());
  const rows = counted.data.map((row) => viewRowOf(withPlatformOff(withRemoval(row, removals), silenced), citations));
  return {
    counts: todayViewCounts(viewCounts(rows, now.getTime())),
    expired: rows.filter((row) => expiredRecently(row, now.getTime())).length,
    silenced,
  };
}

/** "2 replies expired in the last 24 hours…": what Today says under To do; null with none. */
export function expiredLine(count: number | null): string | null {
  if (!count) return null;
  const replies = count === 1 ? "1 reply" : `${count} replies`;
  return `${replies} expired in the last 24 hours: ${count === 1 ? "its" : "their"} reply window ended. ${count === 1 ? "It is" : "They are"} in Archive, still answerable there.`;
}

/** At most this many other sites are counted for "GetTrafficFast has 80 to do". */
const OTHER_SITES_MAX = 4;

function siteOf(business: BusinessSummary): TodaySite {
  return { id: business.id, name: businessLabel(business), domain: businessHostname(business.website_url) };
}

/**
 * The caller's other sites with their To do counts, by the same rule as this
 * one's (2026-12-08). The owner ran his day through an agent on one site
 * while the screen had the other selected, and saw none of it: the screen
 * and the agent each say which site they read, and where else replies wait.
 */
async function loadOtherSites(
  supabase: SupabaseClient,
  businessId: string,
  sites: readonly BusinessSummary[],
  now: Date
): Promise<TodayOtherSite[]> {
  const others = sites.filter((site) => site.id !== businessId).slice(0, OTHER_SITES_MAX);
  return Promise.all(
    others.map(async (site) => {
      const { counts } = await loadTabCounts(supabase, site.id, now);
      return { ...siteOf(site), todo: counts ? counts.todo : null };
    })
  );
}

export async function loadTodayScreen(
  supabase: SupabaseClient,
  businessId: string,
  options: {
    /** The service role, for the platform's X ledger; called only when it matters. */
    admin: () => SupabaseClient;
    timeZone?: string | null;
    now?: Date;
    /** The sites the caller may act on (this one among them): what `site` and `otherSites` are read from. */
    sites?: readonly BusinessSummary[];
  }
): Promise<TodayScreen> {
  const now = options.now ?? new Date();
  const sites = options.sites ?? [];
  const [today, { counts, expired, silenced }, unlinked, business, pushes, postOfTheDay, otherSites] = await Promise.all([
    loadToday(supabase, businessId, { timeZone: options.timeZone, now }),
    loadTabCounts(supabase, businessId, now),
    loadUnlinkedReplies(supabase, businessId, now),
    supabase.from("businesses").select("voice_settings").eq("id", businessId).maybeSingle(),
    loadPushProposals(supabase, businessId),
    loadPostOfTheDay(supabase, businessId, now),
    loadOtherSites(supabase, businessId, sites, now),
  ]);
  const current = sites.find((site) => site.id === businessId);

  // "GTF is looking" only when a reply of today could be looked for and the finder is on.
  const couldLook = (today.replies ?? []).some(
    (reply) =>
      !reply.publishedUrl &&
      "linkSearch" in reply &&
      linkFinding({ ...reply, status: "published_manually", removedAt: null }, { finderOn: true, now: now.getTime() })?.state === "looking"
  );
  const finderOn = couldLook ? await replyLinkFinderFor(options.admin(), supabase, businessId, now) : false;
  const voice = parseVoiceSettings((business.data as { voice_settings?: unknown } | null)?.voice_settings);
  const gtfToday = await loadGtfDay(supabase, businessId, {
    now,
    timeZone: today.timeZone,
    // The daily X search runs where the platform reads X and X is not off for the site.
    xSearch: isXApiEnabled() && !silenced.has("x"),
    webSearch: getDiscoveryProviders().length > 0,
    silenced,
  });

  return {
    progress: {
      posted: today.posted,
      goal: today.goal,
      timeZone: today.timeZone,
      links: todayLinks(today.replies, { finderOn, now: now.getTime() }),
    },
    counts,
    alsoToday: alsoTodayItems({
      replies: unlinked,
      staleFacts: staleFacts(voice.aboutYou, now, { confirmations: voice.confirmedFacts }),
      now: now.getTime(),
      pushes,
    }),
    postOfTheDay,
    gtfToday,
    expired: expired === null ? null : { recent: expired, line: expiredLine(expired) },
    site: current ? siteOf(current) : null,
    otherSites,
  };
}
