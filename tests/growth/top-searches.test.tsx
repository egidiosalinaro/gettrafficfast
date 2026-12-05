import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TopSearchesView } from "@/components/growth/top-searches";
import { ArticleSearchesView } from "@/components/dashboard/article-searches";
import { SEARCH_QUERIES_NOTE, type SearchQueriesListing } from "@/lib/analytics/search-queries";

/**
 * Growth → Google → Top searches and the article modal's list. Pinned: each
 * search with its impressions, clicks, position and the article it lands
 * on; no report yet reads as words, never an empty list; not connected
 * shows nothing here (the Google block offers the connection); Google's
 * delay and hidden searches said; no em dash.
 */

const READY: SearchQueriesListing = {
  state: "ready",
  message: "The searches that showed the site on Google, 2026-11-05 to 2026-12-02.",
  connected: true,
  siteUrl: "sc-domain:acme.test",
  days: 28,
  window: { from: "2026-11-05", to: "2026-12-02" },
  capturedAt: "2026-12-05T07:00:00.000Z",
  matching: 2,
  totals: { impressions: 1312, clicks: 15, ctr: 15 / 1312 },
  rows: [
    { query: "garden sheds", page: "https://acme.test/blog/garden-sheds", articleId: "art-1", articleTitle: "Garden sheds, plainly", impressions: 1300, clicks: 12, ctr: 12 / 1300, position: 8.25 },
    { query: "acme prices", page: "https://acme.test/pricing", articleId: null, articleTitle: null, impressions: 12, clicks: 3, ctr: 0.25, position: 2 },
  ],
  pages: [],
  note: SEARCH_QUERIES_NOTE,
};

const EMPTY = (state: "no_snapshot" | "not_connected", message: string): SearchQueriesListing => ({
  ...READY,
  state,
  message,
  window: null,
  capturedAt: null,
  matching: null,
  totals: null,
  rows: [],
});

describe("TopSearchesView", () => {
  it("lists each search with its numbers and where it lands", () => {
    const html = renderToStaticMarkup(<TopSearchesView listing={READY} days={28} />);
    expect(html).toContain("Top searches on Google");
    expect(html).toContain("garden sheds");
    expect(html).toContain("1,300");
    expect(html).toContain("position 8.3");
    expect(html).toContain("Garden sheds, plainly");
    // A page that is not an article reads as its address.
    expect(html).toContain("acme.test/pricing");
    expect(html).toMatch(/2 to 3 days late/);
    expect(html).not.toContain("—");
  });

  it("says no report yet in words, and shows nothing when not connected", () => {
    const html = renderToStaticMarkup(<TopSearchesView listing={EMPTY("no_snapshot", "No search report yet: it arrives with the next Search Console sync.")} days={7} />);
    expect(html).toContain("No search report yet");
    expect(html).not.toContain("<li");
    expect(renderToStaticMarkup(<TopSearchesView listing={EMPTY("not_connected", "not connected")} days={7} />)).toBe("");
  });
});

describe("ArticleSearchesView", () => {
  it("lists the article's searches without repeating its page", () => {
    const html = renderToStaticMarkup(<ArticleSearchesView listing={{ ...READY, rows: [READY.rows[0]] }} />);
    expect(html).toContain("Searches that show this article, last 28 days");
    expect(html).toContain("garden sheds");
    expect(html).not.toContain("Garden sheds, plainly");
  });

  it("stays hidden without Search Console", () => {
    expect(renderToStaticMarkup(<ArticleSearchesView listing={EMPTY("not_connected", "not connected")} />)).toBe("");
  });
});
