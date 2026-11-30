import { describe, expect, it } from "vitest";
import type { AuditFindingLike } from "@/lib/content/quality/blocking";
import { findingsAfterTrim, MAX_REMOVED_SHARE, namedFigures, trimUnverifiable } from "@/lib/content/quality/repair";

/**
 * The model-free repair of a held draft (2026-12-01): the blocks that carry
 * what holds it are taken out, nothing is rewritten, and it gives up (null)
 * when the problem is in a heading or the cut would be a different article.
 */

const filler = (n: number) => Array.from({ length: n }, () => "plan").join(" ");
const body = (extra: string) =>
  `<p>${filler(60)}.</p><h2>What goes in it?</h2><p>${filler(80)}.</p>${extra}<h2>Who owns it?</h2><p>${filler(80)}.</p>`;
const context = { facts: "We publish for 14 sites.", evidence: "Calendars help teams plan." };

describe("trimUnverifiable", () => {
  it("takes out only the block with the figure no source supports", () => {
    const trimmed = trimUnverifiable(body("<p>Competitors offer paid plans starting from ~$49/month.</p>"), context);
    expect(trimmed).not.toBeNull();
    expect(trimmed!.bodyHtml).not.toContain("$49");
    expect(trimmed!.bodyHtml).toContain("What goes in it?");
    expect(trimmed!.bodyHtml).toContain("Who owns it?");
    expect(trimmed!.removed).toHaveLength(1);
    expect(trimmed!.removed[0]).toContain("$49/month");
  });

  it("keeps a figure the facts state", () => {
    expect(trimUnverifiable(body("<p>Plans start at $49 a month.</p>"), { ...context, facts: "Plans start at $49 a month." })).toBeNull();
  });

  it("takes a list item out and the list with it when nothing is left", () => {
    const trimmed = trimUnverifiable(body("<ul><li>Open rates rise by 23% with segmentation.</li></ul>"), context);
    expect(trimmed!.bodyHtml).not.toContain("<ul>");
    expect(trimmed!.bodyHtml).not.toContain("23%");
  });

  it("removes a block that states a figure a blocking audit finding names", () => {
    const trimmed = trimUnverifiable(body("<p>The tool has 3,000 users.</p>"), context, { figures: namedFigures("says 3,000 users") });
    expect(trimmed!.bodyHtml).not.toContain("3,000");
  });

  it("gives up when the figure is in a heading", () => {
    expect(trimUnverifiable(body("<h2>Is a plan from $49/month worth it?</h2><p>It depends.</p>"), context)).toBeNull();
  });

  it(`gives up when the cut would remove more than ${MAX_REMOVED_SHARE * 100}% of the words`, () => {
    const big = `<p>Plans start at $49 a month for ${filler(120)}.</p>`;
    expect(trimUnverifiable(body(big), context)).toBeNull();
  });

  it("gives up when nothing holds", () => {
    expect(trimUnverifiable(body("<p>A calendar says what goes out.</p>"), context)).toBeNull();
  });
});

describe("namedFigures and findingsAfterTrim", () => {
  it("names the figures of a finding, not years or small counts", () => {
    expect([...namedFigures("In 2026 the article says 3,000 users and 42% growth over 3 months.")].sort()).toEqual(["3000", "42"].sort());
  });

  it("turns a blocking finding into a note once its figures are gone, and keeps one that names none", () => {
    const findings: AuditFindingLike[] = [
      { area: "eeat", severity: "critical", category: "invented_fact", message: "Says 3,000 users." },
      { area: "eeat", severity: "critical", category: "invented_fact", message: "Claims an award nobody gave." },
    ];
    const after = findingsAfterTrim(findings, "A calendar says what goes out.");
    expect(after[0]).toMatchObject({ severity: "info" });
    expect(after[0].message).toMatch(/^Removed automatically/);
    expect(after[1]).toEqual(findings[1]);
    expect(findingsAfterTrim(findings, "The tool has 3,000 users.")[0]).toEqual(findings[0]);
    expect(findingsAfterTrim(findings, "Nothing.", false)[0].message).toMatch(/^Not in the article/);
  });
});
