import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GrowingView } from "@/components/growth/growing";
import type { GrowthListing, GrowthOpportunityView } from "@/lib/lifecycle/grow-store";

/**
 * Growth → Growing as a person reads it: what GTF improved today, what
 * waits, the CTR against the expected one, what changed, and honest words
 * where nothing was measured. No button: GTF does the work. No em dash.
 */

const item = (over: Partial<GrowthOpportunityView>): GrowthOpportunityView => ({
  articleId: "a1",
  title: "Dog grooming prices",
  keyword: "dog grooming prices",
  publishedUrl: "https://petspa.test/blog/dog-grooming-prices",
  state: "waiting",
  reason: null,
  query: "dog grooming prices",
  impressions: 400,
  clicks: 0,
  ctr: 0,
  position: 5.2,
  expectedCtr: 0.05,
  missedClicks: 20,
  score: 20,
  latest: null,
  ...over,
});

const listing = (over: Partial<GrowthListing>): GrowthListing => ({
  state: "ready",
  waiting: 6,
  cadenceDays: 2,
  improvedToday: 2,
  dailyCap: 2,
  items: [item({})],
  ...over,
});

describe("Growing", () => {
  it("says what GTF improved today, what waits, the slower cadence, and the CTR against the expected", () => {
    const html = renderToStaticMarkup(<GrowingView listing={listing({})} />);
    expect(html).toContain("GTF improved 2 articles today.");
    expect(html).toContain("6 articles waiting.");
    expect(html).toContain("one new article every 2 days");
    expect(html).toContain("CTR <span class=\"font-semibold text-foreground\">0%</span> vs 5% expected");
    expect(html).toContain("about 20 clicks missed in 28 days");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("—");
  });

  it("shows what changed and the outcome line of an article being grown", () => {
    const growing = item({
      state: "growing",
      latest: {
        line: "Improved Dec 1: outcome on Dec 22",
        actions: [
          { action: "title", status: "applied", reason: null, before: "Old", after: "Dog grooming prices: what sets the cost" },
          { action: "faq", status: "skipped", reason: "the article answers none", before: null, after: null },
        ],
        createdAt: "2026-12-01T07:40:00Z",
      } as unknown as GrowthOpportunityView["latest"],
    });
    const html = renderToStaticMarkup(<GrowingView listing={listing({ items: [growing] })} />);
    expect(html).toContain("Improved Dec 1: outcome on Dec 22");
    expect(html).toContain("Dog grooming prices: what sets the cost");
    expect(html).not.toContain("FAQ</span>");
  });

  it("without Search Console says so in words, never a 0", () => {
    const html = renderToStaticMarkup(<GrowingView listing={listing({ state: "no_search_console", waiting: null, items: [] })} />);
    expect(html).toContain("Connect Search Console");
    expect(html).not.toContain("0%");
  });
});
