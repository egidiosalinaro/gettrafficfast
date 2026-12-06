import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { QUIET_AFTER, silencedSurfaces, surfaceUse, surfaceUseLine } from "@/lib/placements/surface-use";
import { archiveReason, inView, type ViewRow } from "@/lib/placements/inbox-view";
import { loadInbox } from "@/lib/placements/read";
import { scopesFor, DEFAULT_SCOPES } from "@/lib/providers/discovery/web-search";
import { parseVoiceSettings, VoiceSettingsChange } from "@/lib/voice/settings";
import { toggleExcluded } from "@/components/settings/voice-settings-form";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * Where a site replies (2026-12-06): the platforms the person turned off,
 * and the ones GTF learns are not used (never a reply posted there after
 * ten proposals went by). Fictional rows.
 */

const NOW = Date.parse("2026-12-06T09:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

const skipped = (surface: string): ViewRow => ({ status: "dismissed", surface, kind: "post" });
const expired = (surface: string): ViewRow => ({ status: "qualified", surface, kind: "post", postedAt: daysAgo(40), createdAt: daysAgo(40) });
const posted = (surface: string): ViewRow => ({ status: "published_manually", surface, kind: "post" });
const filtered = (surface: string): ViewRow => ({ status: "rejected", surface, kind: "post" });

describe("surfaceUse", () => {
  it("pauses a platform after ten proposals passed over with no reply ever posted there", () => {
    const rows = [...Array.from({ length: 6 }, () => skipped("linkedin")), ...Array.from({ length: 4 }, () => expired("linkedin"))];
    const [linkedin] = surfaceUse(rows, [], NOW);
    expect(linkedin).toMatchObject({ surface: "linkedin", posted: 0, passedOver: QUIET_AFTER, state: "quiet" });
    expect(silencedSurfaces(surfaceUse(rows, [], NOW))).toEqual(new Set(["linkedin"]));
    expect(surfaceUseLine(linkedin, "LinkedIn")).toMatch(/LinkedIn is paused: you never posted a reply there, and 10 proposals went by/);
  });

  it("keeps it on with nine, with one reply posted there, or when the rest were only filtered out", () => {
    expect(surfaceUse(Array.from({ length: 9 }, () => skipped("reddit")), [], NOW)[0].state).toBe("on");
    expect(surfaceUse([...Array.from({ length: 30 }, () => skipped("reddit")), posted("reddit")], [], NOW)[0].state).toBe("on");
    expect(surfaceUse(Array.from({ length: 50 }, () => filtered("quora")), [], NOW)[0]).toMatchObject({ passedOver: 0, state: "on" });
  });

  it("does not count a post the person added themselves as a proposal", () => {
    const mine = Array.from({ length: 12 }, (): ViewRow => ({ ...expired("devto"), foundVia: "manual" }));
    expect(surfaceUse(mine, [], NOW)[0]).toMatchObject({ passedOver: 0, state: "on" });
  });

  it("lists a platform the person turned off, even with no row there", () => {
    expect(surfaceUse([], ["github"], NOW)).toEqual([{ surface: "github", posted: 0, passedOver: 0, state: "off" }]);
  });
});

describe("a platform that is off leaves To do for the Archive", () => {
  const row: ViewRow = { status: "qualified", surface: "linkedin", kind: "post", postedAt: daysAgo(1), platformOff: true };

  it("is not To do, and says why in the Archive", () => {
    expect(inView(row, "to_reply", NOW)).toBe(false);
    expect(inView(row, "archive", NOW)).toBe(true);
    expect(archiveReason(row, NOW)).toBe("Platform off");
  });

  it("keeps a post the person chose", () => {
    expect(inView({ ...row, foundVia: "manual" }, "to_reply", NOW)).toBe(true);
  });
});

describe("loadInbox", () => {
  const owned = { user_id: "user-1", business_id: "biz-1" };
  const target = (id: string, surface: string, over: Record<string, unknown> = {}) => ({
    id,
    ...owned,
    surface,
    kind: "post",
    external_id: `${surface}:${id}`,
    url: `https://${surface}.test/${id}`,
    title: "A post",
    status: "qualified",
    found_via: "web-search",
    qualified_by: "agent",
    posted_at: daysAgo(1),
    created_at: daysAgo(1),
    ...over,
  });
  const db = (voice: Record<string, unknown>, extra: Record<string, unknown>[] = []) =>
    new FakeSupabase({
      businesses: [{ id: "biz-1", user_id: "user-1", name: "Parcelwise", website_url: "https://parcelwise.test", voice_settings: voice }],
      placement_targets: [target("x-1", "x"), target("li-1", "linkedin"), target("rd-1", "reddit"), ...extra],
      placements: [],
      jobs: [],
      aeo_queries: [],
    }) as unknown as SupabaseClient;
  const open = async (client: SupabaseClient) =>
    (await loadInbox(client, "biz-1", { status: "open", surface: null, topic: null, now: new Date(NOW) })).targets.map((t) => t.id).sort();

  it("leaves out the platforms the person turned off, and lists them in the Archive", async () => {
    const client = db({ excludedSurfaces: ["linkedin"] });
    expect(await open(client)).toEqual(["rd-1", "x-1"]);
    const archive = await loadInbox(client, "biz-1", { status: "archive", surface: null, topic: null, now: new Date(NOW) });
    expect(archive.targets.map((t) => [t.id, t.platformOff])).toEqual([["li-1", true]]);
    expect(archive.platforms?.find((p) => p.surface === "linkedin")?.state).toBe("off");
  });

  it("learns a platform nobody answers on, and forgets it once a reply is posted there", async () => {
    const passedOver = Array.from({ length: QUIET_AFTER }, (_, i) => target(`rd-skip-${i}`, "reddit", { status: "dismissed" }));
    expect(await open(db({}, passedOver))).toEqual(["li-1", "x-1"]);
    const answered = [...passedOver, target("rd-posted", "reddit", { status: "published_manually", published_at: daysAgo(2) })];
    expect(await open(db({}, answered))).toEqual(["li-1", "rd-1", "x-1"]);
  });
});

describe("settings", () => {
  it("is every platform by default, and drops a stored platform it does not know", () => {
    expect(parseVoiceSettings({}).excludedSurfaces).toEqual([]);
    const parsed = parseVoiceSettings({ aboutYou: "I run a parcel app.", excludedSurfaces: ["linkedin", "myspace"] });
    expect(parsed.excludedSurfaces).toEqual(["linkedin"]);
    expect(parsed.aboutYou).toBe("I run a parcel app.");
  });

  it("refuses an unknown platform on write, and takes a known one", () => {
    expect(VoiceSettingsChange.safeParse({ excludedSurfaces: ["myspace"] }).success).toBe(false);
    expect(VoiceSettingsChange.parse({ excludedSurfaces: ["linkedin", "linkedin"] }).excludedSurfaces).toEqual(["linkedin"]);
  });

  it("the boxes add and remove one platform, in the platforms' order", () => {
    expect(toggleExcluded([], "linkedin", false)).toEqual(["linkedin"]);
    expect(toggleExcluded(["quora", "linkedin"], "quora", true)).toEqual(["linkedin"]);
    expect(toggleExcluded(["quora"], "x", false)).toEqual(["x", "quora"]);
  });
});

describe("web search leaves skipped platforms out of its requests", () => {
  it("drops a single-platform scope and trims the communities' OR", () => {
    const scopes = scopesFor(DEFAULT_SCOPES, ["linkedin", "quora"]);
    expect(scopes.map((s) => s.name)).toEqual(["reddit", "github", "x", "communities"]);
    const communities = scopes.find((s) => s.name === "communities")!;
    expect(communities.operator).not.toContain("quora");
    expect(communities.operator).toContain("site:dev.to");
  });

  it("drops the communities scope when every platform in it is skipped, and changes nothing with none skipped", () => {
    expect(scopesFor(DEFAULT_SCOPES, ["hackernews", "indiehackers", "stackexchange", "quora", "devto"]).map((s) => s.name)).not.toContain("communities");
    expect(scopesFor(DEFAULT_SCOPES, [])).toEqual([...DEFAULT_SCOPES]);
  });
});
