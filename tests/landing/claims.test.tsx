import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Hero, heroSubtitle } from "@/components/landing/hero";
import { Pillars } from "@/components/landing/pillars";
import { PlanCard, planGroups } from "@/components/landing/plan-card";
import { engineNames, engineSentence, toAnswerEngines } from "@/components/landing/engines";
import { FAQ } from "@/components/landing/faq";
import { faqItems } from "@/components/landing/faq-items";

/** The FAQ as the page renders it: every answer is in the HTML, closed ones included. */
const faqHtml = () =>
  renderToStaticMarkup(<FAQ items={faqItems({ engines: ["gemini"], operatorName: "", contactEmail: "support@example.com" })} />);

const planText = (engines: Parameters<typeof planGroups>[0]) =>
  planGroups(engines).flatMap((group) => group.features).join(" ");

describe("answer engines named on the public pages", () => {
  it("keeps only known engines, in a stable order", () => {
    expect(toAnswerEngines(["perplexity", "copilot", "gemini", "chatgpt"])).toEqual(["chatgpt", "gemini", "perplexity"]);
    expect(toAnswerEngines([])).toEqual([]);
  });

  it("joins the engines into one sentence, or nothing", () => {
    expect(engineSentence(["gemini", "perplexity"])).toBe("Gemini with Google Search and Perplexity");
    expect(engineNames(["chatgpt", "claude", "gemini"])).toBe("ChatGPT, Claude and Gemini");
    expect(engineNames([])).toBe("");
  });

  it("names in the hero only the engines the server asks", () => {
    expect(heroSubtitle(["gemini"])).toContain("checks whether Gemini cite you");
    expect(heroSubtitle(["gemini"])).not.toContain("Perplexity");
    expect(heroSubtitle([])).not.toMatch(/checks whether/);
  });

  it("says plainly when no engine is switched on, instead of naming one", () => {
    const html = renderToStaticMarkup(<Pillars engines={[]} />);
    expect(html).not.toContain("Gemini");
    expect(html).toContain("not measured");
  });

  it("says rates are per engine and sampled", () => {
    const html = renderToStaticMarkup(<Pillars engines={["gemini", "perplexity"]} />);
    expect(html).toContain("One rate per engine, never averaged.");
    expect(html).toContain("A sample of the prompts you chose");
  });
});

describe("the hero", () => {
  it("does not suggest you can only cancel during the trial", () => {
    const html = renderToStaticMarkup(<Hero engines={[]} />);
    expect(html).toContain("3 days free, card required. Then $79/month,");
    expect(html).toContain("cancel anytime.");
    expect(html).not.toContain("during the trial");
  });

  it("leads with being found, not with a monitoring dashboard", () => {
    const html = renderToStaticMarkup(<Hero engines={["gemini"]} />);
    expect(html).toContain("Get found on Google, in AI answers, and in the threads where people ask");
    expect(html).not.toContain("See if AI recommends your product");
    expect(html).not.toContain("when enabled");
  });
});

describe("posting", () => {
  it("says the person posts replies, and GTF posts on X only on a press", () => {
    const html = renderToStaticMarkup(<Pillars engines={["gemini"]} />);
    expect(html).toContain("You post it yourself");
    expect(html).toContain("one press posts it from your account, where X allows it");
    expect(faqHtml()).toContain("GTF never posts on its own.");
  });
});

describe("the plan card sells what ships", () => {
  it("groups the plan by the three ways people find you", () => {
    expect(planGroups(["gemini"]).map((group) => group.title)).toEqual(["Replies", "SEO", "AI answers"]);
  });

  it("names only the engines that are on, and promises no rate when none is", () => {
    expect(planText(["gemini"])).toContain("Your prompts asked of Gemini");
    expect(planText(["gemini"])).not.toContain("Perplexity");
    expect(planText([])).not.toContain("Your prompts asked of");
  });

  it("does not claim external links, fetched pages or a fixed word count", () => {
    const text = planText(["gemini", "perplexity"]);
    expect(text).not.toContain("external");
    expect(text).toContain("900 to 1,500 words");
    expect(text).toContain("Autopilot: keeps the calendar filled");
    // On by default since 2026-11-24: nothing to turn on.
    expect(text).not.toMatch(/when you (turn it on|enable them)|if enabled/);
  });

  it("renders the trial terms without limiting cancellation to the trial", () => {
    const html = renderToStaticMarkup(<PlanCard engines={["gemini"]} action={null} />);
    expect(html).toContain("card required");
    expect(html).not.toContain("during the trial");
    expect(html).not.toContain("when enabled");
  });
});

describe("FAQ", () => {
  // Closed answers are rendered too (forceMount), so the copy is checked in the HTML.
  it("does not promise an article editor", () => {
    const faq = faqHtml();
    expect(faq).not.toContain("read, edit or drop any article");
    expect(faq).toContain("can\u2019t be edited in the app yet");
  });

  it("says a failed article is repaired or skipped, not held for the owner (2026-11-30)", () => {
    const faq = faqHtml();
    expect(faq).not.toContain("held back");
    expect(faq).toContain("repaired or skipped, never published broken");
  });
});
