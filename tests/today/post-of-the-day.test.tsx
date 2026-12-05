import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PostOfTheDay, expiresLine } from "@/components/today/post-of-the-day";
import type { XPostDraftView } from "@/lib/x-posts/store";

/** "Post of the day" on Today (components/today/post-of-the-day.tsx): the draft with Post on X, Edit and Skip, or why there is none. */

const NOW = Date.parse("2026-12-05T12:00:00Z");

const draft: XPostDraftView = {
  id: "d1",
  kind: "fact",
  kindLabel: "A point from your articles",
  body: "Postwren sends 2 digests a week.",
  linkUrl: null,
  sources: [{ id: "s1", type: "article_facts", label: "Facts for articles", url: null }],
  forDay: "2026-12-05",
  status: "ready",
  expiresAt: "2026-12-06T20:00:00Z",
  editedAt: null,
  postedAt: null,
  postedUrl: null,
  metrics: null,
};

describe("PostOfTheDay", () => {
  it("shows the draft, where it came from, and the three actions; it says GTF posts only on the press", () => {
    const html = renderToStaticMarkup(<PostOfTheDay data={{ drafts: [draft], note: null }} now={NOW} />);
    expect(html).toContain("Post of the day");
    expect(html).toContain("Postwren sends 2 digests a week.");
    for (const label of ["Post on X", "Edit", "Skip"]) expect(html).toContain(label);
    expect(html).toContain("Facts for articles");
    expect(html).toContain("only when you press Post on X");
    expect(html).toContain("Expires in 32 h");
  });

  it("says why there is no post, or shows nothing", () => {
    expect(renderToStaticMarkup(<PostOfTheDay data={{ drafts: [], note: "No post today: nothing new." }} now={NOW} />)).toContain("No post today: nothing new.");
    expect(renderToStaticMarkup(<PostOfTheDay data={{ drafts: [], note: null }} now={NOW} />)).toBe("");
    expect(expiresLine("2026-12-05T11:00:00Z", NOW)).toBeNull();
  });
});
