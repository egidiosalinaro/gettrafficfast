import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadInbox } from "@/lib/placements/read";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * "open" is To do (2026-12-06): the API's and MCP's open list answers the
 * rows the Today screen shows under To do, by the same rule. An agent's daily
 * routine read open rows that the screen had already moved to Archive: X
 * posts a week old, past their 2-day window, at the top because they were
 * the newest dated rows. Fictional rows.
 */

const NOW = new Date("2026-12-06T09:00:00.000Z");
const owned = { user_id: "user-1", business_id: "biz-1" };
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

function target(id: string, over: Record<string, unknown>) {
  return {
    id,
    ...owned,
    surface: "x",
    kind: "post",
    external_id: `status:${id}`,
    url: `https://x.com/someone/status/${id}`,
    title: "A post",
    status: "drafted",
    found_via: "x_search",
    qualified_by: "agent",
    created_at: daysAgo(1),
    ...over,
  };
}

function db() {
  return new FakeSupabase({
    businesses: [{ id: "biz-1", user_id: "user-1", name: "Parcelwise", website_url: "https://parcelwise.test", voice_settings: {} }],
    placement_targets: [
      // An X post from yesterday: inside its 2 days.
      target("fresh-x", { posted_at: daysAgo(1), fresh_until: daysAgo(0) }),
      // X posts from last week, still "drafted": past their window.
      target("stale-x", { posted_at: daysAgo(6), fresh_until: daysAgo(5), created_at: daysAgo(6) }),
      // Stored before fresh_until existed: the platform's window still applies.
      target("stale-x-no-fresh", { posted_at: daysAgo(4), fresh_until: null, created_at: daysAgo(4) }),
      // A LinkedIn post three weeks old: past its 14 days.
      target("stale-li", { surface: "linkedin", external_id: "posts:a", url: "https://www.linkedin.com/posts/a", posted_at: daysAgo(21), status: "qualified" }),
      // An old post the person added themselves: theirs never expires.
      target("mine", { posted_at: daysAgo(10), found_via: "manual", qualified_by: "person", created_at: daysAgo(10) }),
      // Snoozed until tomorrow: on no tab until it is back.
      target("snoozed", { posted_at: daysAgo(1), snoozed_until: daysAgo(-1) }),
    ],
    placements: [],
    jobs: [],
    aeo_queries: [],
  });
}

describe("list_reply_inbox open is To do", () => {
  it("leaves out what is past its window or snoozed, for rows stored before and after the window", async () => {
    const inbox = await loadInbox(db() as unknown as SupabaseClient, "biz-1", { status: "open", surface: null, topic: null, now: NOW });
    expect(inbox.targets.map((t) => t.id).sort()).toEqual(["fresh-x", "mine"]);
    // The count is the same rule.
    expect(inbox.viewCounts?.to_reply).toBe(2);
  });

  it("lists every row the To do count counts, past the 200 newest open rows (2026-12-08)", async () => {
    // 210 X posts found this morning, all past their window, and one forum
    // thread found a month ago that is still inside its 60 days. Until then
    // To do read the 200 newest open rows and filtered them: the count said
    // 2 and the list held 1.
    const expired = Array.from({ length: 210 }, (_, i) =>
      target(`late-${String(i).padStart(3, "0")}`, { posted_at: daysAgo(3), fresh_until: daysAgo(2), created_at: daysAgo(0.1) })
    );
    const forum = target("forum", {
      surface: "devto",
      kind: "thread",
      external_id: "devto:forum",
      url: "https://dev.to/someone/forum",
      posted_at: daysAgo(30),
      fresh_until: null,
      created_at: daysAgo(30),
      status: "qualified",
    });
    const fresh = target("fresh-x", { posted_at: daysAgo(1), fresh_until: daysAgo(0) });
    // A reply posted on X: the site replies there, so X is not quiet.
    const posted = target("posted-x", { status: "published_manually", published_at: daysAgo(1) });
    const big = new FakeSupabase({
      businesses: [{ id: "biz-1", user_id: "user-1", name: "Parcelwise", website_url: "https://parcelwise.test", voice_settings: {} }],
      placement_targets: [...expired, forum, fresh, posted],
      placements: [],
      jobs: [],
      aeo_queries: [],
    });
    const inbox = await loadInbox(big as unknown as SupabaseClient, "biz-1", { status: "open", surface: null, topic: null, now: NOW });
    expect(inbox.targets.map((t) => t.id)).toEqual(["fresh-x", "forum"]);
    expect(inbox.viewCounts?.to_reply).toBe(inbox.targets.length);
  });

  it("finds the expired rows in the Archive, still answerable there", async () => {
    const inbox = await loadInbox(db() as unknown as SupabaseClient, "biz-1", { status: "archive", surface: null, topic: null, now: NOW });
    expect(inbox.targets.map((t) => t.id).sort()).toEqual(["stale-li", "stale-x", "stale-x-no-fresh"]);
  });
});
