import { describe, expect, it } from "vitest";
import { addConsolidationLink, consolidationLead } from "@/lib/knowledge/consolidation-link";

/**
 * The link an overlapping page gets to the article the site keeps: one
 * paragraph right after the short version (or at the top without one),
 * escaped, never a second link to the same page.
 */

const KEPT = { url: "https://garden.test/best-hose-reel", title: "The Best Hose Reel <for> Small Yards" };

describe("addConsolidationLink", () => {
  it("adds one paragraph after the short version, the title escaped", () => {
    const body = "<p><strong>The short version:</strong> Wall reels save space.</p><h2>Why</h2><p>Because.</p>";
    const out = addConsolidationLink({ bodyHtml: body, language: "en" }, KEPT);
    expect(out.linked).toBe(true);
    if (!out.linked) return;
    expect(out.bodyHtml).toBe(
      '<p><strong>The short version:</strong> Wall reels save space.</p><p>The complete guide to this topic is <a href="https://garden.test/best-hose-reel">The Best Hose Reel &lt;for&gt; Small Yards</a>.</p><h2>Why</h2><p>Because.</p>'
    );
  });

  it("goes at the top of a body with no short version, in the article's language", () => {
    const out = addConsolidationLink({ bodyHtml: "<h2>Perché</h2><p>Testo.</p>", language: "it" }, KEPT);
    expect(out.linked && out.bodyHtml.startsWith(`<p>${consolidationLead("it")} <a href=`)).toBe(true);
  });

  it("leaves a page that already links to the article kept as it is", () => {
    const body = `<p>See <a href="${KEPT.url}">this</a>.</p>`;
    expect(addConsolidationLink({ bodyHtml: body, language: "en" }, KEPT)).toEqual({ linked: false, reason: "the page already links to the article kept" });
  });
});
