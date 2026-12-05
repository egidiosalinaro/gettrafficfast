import { describe, expect, it } from "vitest";
import { MCP_INSTRUCTIONS } from "@/lib/tools/mcp";
import { PROMPTS, renderPrompt } from "@/lib/tools/prompts";
import { TOOLS } from "@/lib/tools/registry";

/**
 * Overlapping articles are GetTrafficFast's to fix (the owner, 2026-12-05).
 * An agent connected through MCP once told the owner to create redirects on
 * his hosting: a customer (an SEO strategist, say) may have no access to
 * redirects or to the site's code, and nothing needs doing. So everything an
 * agent reads about overlaps says that GTF resolves them itself, that the
 * agent never sends the person to redirects, hand edits or hosting settings,
 * and that update_article (after the person's yes) is the way to change a
 * title now; and the tools that return overlap data return its status.
 */

/** Advice to redirect, outside a sentence that forbids it. */
const advisesRedirects = (text: string) =>
  text
    .split(/(?<=[.;:])\s+/)
    .filter((sentence) => !/\bnever\b/i.test(sentence))
    .some((sentence) => /\b(create|add|set up) (a |the )?redirects?\b/i.test(sentence));

describe("what an agent is told about overlapping articles", () => {
  it("the MCP instructions: GTF resolves them, never redirects, hand edits or hosting changes, update_article after a yes", () => {
    expect(MCP_INSTRUCTIONS).toMatch(/Overlapping topics .* are resolved by GetTrafficFast itself, every day/);
    expect(MCP_INSTRUCTIONS).toMatch(/retargeted on a different search it already gets, or folded into the stronger one with an internal link/);
    expect(MCP_INSTRUCTIONS).toContain("Never tell the person to create redirects, edit their site or its code by hand, or change hosting settings");
    expect(MCP_INSTRUCTIONS).toContain("offer update_article and call it after their yes");
    expect(MCP_INSTRUCTIONS).toContain("overlapStatus");
  });

  it("every tool that returns overlap data says so in its description and returns overlapStatus", () => {
    for (const name of ["get_content", "list_duplicate_keywords"]) {
      const tool = TOOLS.get(name)!;
      expect(tool.description, name).toMatch(/never tell the person to create redirects/i);
      expect(Object.keys((tool.output as unknown as { shape: Record<string, unknown> }).shape), name).toContain("overlapStatus");
    }
    expect(TOOLS.get("update_article")!.description).toMatch(/overlapping articles are fixed by GetTrafficFast's own daily run/);
    for (const tool of TOOLS.list()) expect(advisesRedirects(tool.description), tool.name).toBe(false);
    expect(advisesRedirects(MCP_INSTRUCTIONS)).toBe(false);
  });

  it("the daily and weekly prompts: report overlapStatus, never send the person to redirects or hosting", () => {
    for (const prompt of PROMPTS) {
      const rendered = renderPrompt(prompt.name, {}, { scopes: ["read", "write"] } as never);
      expect(rendered.ok, prompt.name).toBe(true);
      if (!rendered.ok) continue;
      expect(rendered.text, prompt.name).toContain("Overlapping topics (two articles competing for one search) are GTF's to fix");
      expect(rendered.text, prompt.name).toContain("Never tell me to create redirects, edit my site or its code by hand, or change hosting settings");
      expect(prompt.uses, prompt.name).toContain("update_article");
    }
  });
});
