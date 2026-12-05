import { describe, expect, it } from "vitest";
import { editDistance, unknownCompanies, unsupportedOfferings } from "@/lib/content/quality/facts";
import { factGateIssues } from "@/lib/content/quality/gates";
import type { GateContext } from "@/lib/content/quality/claims";
import { newFactIssues } from "@/lib/articles/fact-gate";

/**
 * The fact gate (lib/content/quality/facts.ts): what an article may say a
 * business offers, and which companies it may name. A fictional email tool,
 * "Mailbrook", that sends email and nothing else.
 */

const CONTEXT: GateContext = {
  businessName: "Mailbrook",
  websiteUrl: "https://mailbrook.test",
  facts: "Mailbrook sends email newsletters and automations for small shops. Plans start at $19 a month.",
  privateFacts: "",
  profile: "Email marketing for small online shops",
  evidence: "Ravenpost review: email and SMS for shops\nBest email tools for small shops",
};

const html = (...paragraphs: string[]) => paragraphs.map((p) => `<p>${p}</p>`).join("\n");

describe("unsupportedOfferings", () => {
  it("flags a channel the business's own sources never mention, said of the business by name", () => {
    const found = unsupportedOfferings(html("Mailbrook also sends SMS and web push notifications to your customers."), CONTEXT);
    expect(found.map((f) => f.claim)).toEqual(["SMS", "web push"]);
    expect(found[0].sentence).toContain("Mailbrook also sends SMS");
  });

  it("flags the first person too: we offer, our platform supports", () => {
    expect(unsupportedOfferings(html("We offer live chat on every plan."), CONTEXT).map((f) => f.claim)).toEqual(["live chat"]);
    expect(unsupportedOfferings(html("Our platform supports WhatsApp campaigns."), CONTEXT).map((f) => f.claim)).toEqual(["WhatsApp"]);
  });

  it("does not flag what the sources state, under another of its names", () => {
    const context = { ...CONTEXT, facts: `${CONTEXT.facts} We also send text messages.` };
    expect(unsupportedOfferings(html("Mailbrook sends SMS reminders."), context)).toEqual([]);
  });

  it("does not read a negated sentence, or a sentence that is not about the business", () => {
    expect(unsupportedOfferings(html("Mailbrook does not offer SMS today."), CONTEXT)).toEqual([]);
    expect(unsupportedOfferings(html("Many shops add SMS to their email program."), CONTEXT)).toEqual([]);
  });

  it("flags an integration with a product its sources do not name, and a price they do not give", () => {
    const found = unsupportedOfferings(html("Mailbrook integrates with Shelfwise in one click.", "Mailbrook costs $29 a month."), CONTEXT);
    expect(found.map((f) => f.claim)).toEqual(["an integration with Shelfwise", "the price 29"]);
    expect(unsupportedOfferings(html("Mailbrook plans start at $19 a month."), CONTEXT)).toEqual([]);
  });

  it("checks nothing for a caller that passes no business sources", () => {
    expect(unsupportedOfferings(html("Mailbrook sends SMS."), { businessName: "Mailbrook" })).toEqual([]);
  });
});

describe("unknownCompanies", () => {
  it("flags a name close to the business's own that no source has", () => {
    const found = unknownCompanies(html("Unlike Mailbrooke, a different company, it keeps lists clean."), CONTEXT);
    expect(found).toEqual([expect.objectContaining({ name: "Mailbrooke", kind: "lookalike" })]);
  });

  it("flags a brand-shaped name or a company suffix no source names", () => {
    const found = unknownCompanies(html("Tools like PostHarbor and Quillstone Labs do the same."), CONTEXT);
    expect(found.map((f) => f.name).sort()).toEqual(["PostHarbor", "Quillstone"]);
  });

  it("leaves alone the business, names in the research or the keyword, common platforms and plain capitalised words", () => {
    const body = html(
      "Mailbrook's editor works on WordPress and YouTube embeds.",
      "Ravenpost is another option for shops in Paris before Black Friday.",
      "Readers searching for TrailKit alternatives can compare."
    );
    expect(unknownCompanies(body, CONTEXT, "trailkit alternatives")).toEqual([]);
  });

  it("measures closeness with an edit distance", () => {
    expect(editDistance("mailbrook", "mailbrooke")).toBe(1);
    expect(editDistance("mailbrook", "mailbrook")).toBe(0);
  });
});

describe("factGateIssues", () => {
  it("holds both, in words, as review-grade issues", () => {
    const issues = factGateIssues(html("Mailbrook sends SMS.", "It beats Mailbrooks on price."), CONTEXT, "email tools");
    expect(issues.map((i) => [i.code, i.action])).toEqual([
      ["UNSUPPORTED_CLAIM", "review"],
      ["UNKNOWN_COMPANY", "review"],
    ]);
    expect(issues[0].message).toMatch(/Mailbrook offers what its Facts for articles, About you and business profile do not state: SMS/);
    expect(issues[1].message).toMatch(/Mailbrooks/);
  });
});

describe("newFactIssues (a change to a written article)", () => {
  const previous = { title: "Email for small shops", bodyHtml: html("Mailbrook sends SMS.", "PostHarbor is popular.") };

  it("reads only what the change adds", () => {
    const next = { title: "Email for small shops", bodyHtml: `${previous.bodyHtml}<p>Read more on our blog.</p>` };
    expect(newFactIssues(next, previous, CONTEXT)).toEqual([]);
  });

  it("refuses a new claim or a new name", () => {
    const next = { title: "Email for small shops", bodyHtml: `${previous.bodyHtml}<p>Mailbrook also offers WhatsApp. QuillStone agrees.</p>` };
    const codes = newFactIssues(next, previous, CONTEXT).map((i) => i.code);
    expect(codes).toEqual(["UNSUPPORTED_CLAIM", "UNKNOWN_COMPANY"]);
  });
});

describe("what the name check leaves alone", () => {
  it("a common word close to a business named with one, and short camel-case terms", () => {
    const garden = { ...CONTEXT, businessName: "Garden", facts: "We sell garden tools." };
    expect(unknownCompanies(html("Gardening starts in spring.", "Good gardening needs patience.", "SaaS and DevOps teams garden too."), garden)).toEqual([]);
  });
});
