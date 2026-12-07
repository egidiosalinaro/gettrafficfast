import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ExpiredNote, OtherSitesNote, otherSiteLine, sitesWithReplies } from "@/components/today/day-notes";
import { expiredLine } from "@/lib/today/read";

/**
 * The two lines Today says above its list (2026-12-08): which site this is
 * when another one has replies waiting, and how many replies expired today.
 */

const bravo = { id: "b", name: "Bravo", domain: "bravo.test", todo: 5 };

describe("Today's notes", () => {
  it("names the current site and the other site with replies waiting, with a button to switch", () => {
    const html = renderToStaticMarkup(<OtherSitesNote sites={[bravo, { ...bravo, id: "c", name: "Cedar", todo: 0 }]} current="Acme" />);
    expect(html).toContain("This is Acme.");
    expect(html).toContain("Bravo has 5 replies to do.");
    expect(html).toContain("Switch to Bravo");
    expect(html).not.toContain("Cedar");
  });

  it("says nothing when no other site has a reply waiting, or its count is unknown", () => {
    expect(renderToStaticMarkup(<OtherSitesNote sites={[{ ...bravo, todo: null }]} current="Acme" />)).toBe("");
    expect(sitesWithReplies(undefined)).toEqual([]);
    expect(otherSiteLine({ ...bravo, todo: 1 })).toBe("Bravo has 1 reply to do.");
  });

  it("says how many replies expired, never an invented zero", () => {
    expect(expiredLine(3)).toBe("3 replies expired in the last 24 hours: their reply window ended. They are in Archive, still answerable there.");
    expect(expiredLine(0)).toBeNull();
    expect(expiredLine(null)).toBeNull();
    const html = renderToStaticMarkup(<ExpiredNote line={expiredLine(3)} onOpenArchive={() => {}} />);
    expect(html).toContain("See Archive");
    expect(renderToStaticMarkup(<ExpiredNote line={null} onOpenArchive={() => {}} />)).toBe("");
  });
});
