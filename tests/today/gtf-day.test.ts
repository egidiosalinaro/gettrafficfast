import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { emptyTodoText, gtfDayLines, loadGtfDay } from "@/lib/today/gtf-day";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * What GTF did today and does next (2026-12-06): the line under an empty To
 * do and in get_today, so "nothing to answer" never reads as an empty day.
 * Fictional rows.
 */

const NOW = new Date("2026-12-06T09:00:00.000Z");
const ctx = { timeZone: "Europe/Rome", now: NOW };
const none = { nextXSearchAt: null, nextWebSearchAt: null, nextArticleOn: null };

describe("gtfDayLines", () => {
  it("says what was done, in one sentence, and what comes next", () => {
    const out = gtfDayLines(
      { published: 1, overlapsFixed: 2, postDrafts: 1, found: 6 },
      { nextXSearchAt: "2026-12-06T13:20:00.000Z", nextWebSearchAt: null, nextArticleOn: "2026-12-08" },
      ctx
    );
    expect(out.line).toBe(
      "Today GTF published 1 article, fixed 2 overlapping pages, drafted 1 post for your X account and found 6 conversations worth answering."
    );
    expect(out.next).toBe("Next: a search on X at 14:20, the next article on Dec 8.");
  });

  it("leaves out what was not measured, never writes it as zero, and says so when nothing could be read", () => {
    expect(gtfDayLines({ published: null, overlapsFixed: 0, postDrafts: null, found: 3 }, none, ctx).line).toBe(
      "Today GTF found 3 conversations worth answering."
    );
    expect(gtfDayLines({ published: 0, overlapsFixed: 0, postDrafts: 0, found: 0 }, none, ctx).line).toBe(
      "GTF has not published or found anything new yet today."
    );
    expect(gtfDayLines({ published: null, overlapsFixed: null, postDrafts: null, found: null }, none, ctx).line).toBe(
      "What GTF did today could not be read."
    );
    expect(gtfDayLines({ published: 0, overlapsFixed: 0, postDrafts: 0, found: 0 }, none, ctx).next).toBeNull();
  });

  it("names tomorrow's search on X, and the web search when X does not run for the site", () => {
    const late = { timeZone: "UTC", now: new Date("2026-12-06T15:00:00.000Z") };
    expect(gtfDayLines({ published: 0, overlapsFixed: 0, postDrafts: 0, found: 0 }, { ...none, nextXSearchAt: "2026-12-07T13:20:00.000Z" }, late).next).toBe(
      "Next: a search on X tomorrow at 13:20."
    );
    expect(gtfDayLines({ published: 0, overlapsFixed: 0, postDrafts: 0, found: 0 }, { ...none, nextWebSearchAt: "2026-12-07T10:00:00.000Z" }, late).next).toBe(
      "Next: a search of the web on Dec 7."
    );
  });

  it("puts the day under an empty To do", () => {
    expect(emptyTodoText("Nothing left to reply to.", { line: "Today GTF published 1 article.", next: null })).toBe(
      "Nothing left to reply to. Today GTF published 1 article."
    );
    expect(emptyTodoText("Nothing left to reply to.", null)).toBe("Nothing left to reply to.");
  });
});

describe("loadGtfDay", () => {
  const owned = { user_id: "user-1", business_id: "biz-1" };
  const other = { user_id: "user-2", business_id: "biz-2" };
  const db = () =>
    new FakeSupabase({
      articles: [
        { id: "a1", ...owned, status: "published", scheduled_date: "2026-12-06" },
        { id: "a2", ...owned, status: "published", scheduled_date: "2026-12-05" },
        { id: "a3", ...owned, status: "queued", scheduled_date: "2026-12-08" },
        { id: "a4", ...other, status: "published", scheduled_date: "2026-12-06" },
      ],
      overlap_fixes: [
        { id: "o1", ...owned, status: "applied", created_at: "2026-12-06T06:00:00.000Z" },
        { id: "o2", ...owned, status: "queued", created_at: "2026-12-06T06:00:00.000Z" },
      ],
      x_post_drafts: [{ id: "p1", ...owned, created_at: "2026-12-06T07:00:00.000Z" }],
      placement_targets: [
        { id: "t1", ...owned, surface: "x", status: "drafted", created_at: "2026-12-06T08:00:00.000Z" },
        { id: "t2", ...owned, surface: "reddit", status: "rejected", created_at: "2026-12-06T08:00:00.000Z" },
        { id: "t3", ...owned, surface: "linkedin", status: "qualified", created_at: "2026-12-06T08:00:00.000Z" },
        { id: "t4", ...owned, surface: "x", status: "qualified", created_at: "2026-12-04T08:00:00.000Z" },
      ],
    }) as unknown as SupabaseClient;

  it("counts this site's day, and names the next search and article", async () => {
    const day = await loadGtfDay(db(), "biz-1", { now: NOW, timeZone: "UTC", xSearch: true, webSearch: true, silenced: new Set(["linkedin"]) });
    expect(day).toMatchObject({ published: 1, overlapsFixed: 1, postDrafts: 1, found: 1, nextArticleOn: "2026-12-08", nextXSearchAt: "2026-12-06T13:20:00.000Z" });
    expect(day.line).toBe(
      "Today GTF published 1 article, fixed 1 overlapping page, drafted 1 post for your X account and found 1 conversation worth answering."
    );
    expect(day.next).toBe("Next: a search on X at 13:20, the next article on Dec 8.");
  });

  it("names no X search when it does not run for the site", async () => {
    const day = await loadGtfDay(db(), "biz-1", { now: NOW, timeZone: "UTC", xSearch: false, webSearch: false });
    expect(day.nextXSearchAt).toBeNull();
    expect(day.next).toBe("Next: the next article on Dec 8.");
  });
});
