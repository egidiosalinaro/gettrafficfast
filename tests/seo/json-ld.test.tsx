import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parse } from "node-html-parser";
import { FAQ } from "@/components/landing/faq";
import { faqItems, faqPairs } from "@/components/landing/faq-items";
import { PlanCard } from "@/components/landing/plan-card";
import { faqPageJsonLd, organizationJsonLd, planTermsLine, softwareApplicationJsonLd, websiteJsonLd } from "@/lib/seo/json-ld";
import { PLAN_NAME, PLAN_PRICE_USD, TRIAL_DAYS } from "@/lib/plan";

/**
 * The home page's FAQPage JSON-LD says exactly what the visible FAQ says,
 * and /pricing's Offer states the price and trial the card prints. Nothing
 * is marked up that the page does not show.
 */

const items = faqItems({ engines: ["gemini", "perplexity"], operatorName: "Ada", contactEmail: "hello@example.com" });

/** The FAQ as rendered: each question and its answer's text, read from the HTML. */
function renderedFaq(): Array<{ question: string; answer: string }> {
  const root = parse(renderToStaticMarkup(<FAQ items={items} />));
  const questions = root.querySelectorAll("button").map((button) => button.text.trim());
  const answers = root.querySelectorAll("[data-faq-answer]").map((node) => node.text);
  return questions.map((question, index) => ({ question, answer: answers[index] }));
}

describe("the home page's FAQPage", () => {
  it("renders every answer in the HTML, closed ones included", () => {
    expect(renderedFaq()).toHaveLength(7);
    for (const { answer } of renderedFaq()) expect(answer.length).toBeGreaterThan(20);
  });

  it("states the same questions and answers, word for word, as the page", () => {
    const ld = faqPageJsonLd(faqPairs(items)) as { mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> };
    const fromJsonLd = ld.mainEntity.map((entry) => ({ question: entry.name, answer: entry.acceptedAnswer.text }));
    expect(fromJsonLd).toEqual(renderedFaq());
  });

  it("keeps the answers' links in the page while the JSON-LD reads their words", () => {
    const html = renderToStaticMarkup(<FAQ items={items} />);
    expect(html).toContain('href="/docs/mcp"');
    expect(html).toContain('href="mailto:hello@example.com"');
    expect(faqPairs(items).find((pair) => pair.question === "Who is behind this?")?.answer).toContain("hello@example.com");
  });

  it("is left out when there is nothing to mark up", () => {
    expect(faqPageJsonLd([])).toBeNull();
  });
});

describe("Organization and WebSite", () => {
  it("name the site and link one to the other", () => {
    expect(organizationJsonLd()).toMatchObject({ "@type": "Organization", name: "GetTrafficFast", url: "https://gettrafficfa.st/" });
    expect(websiteJsonLd()).toMatchObject({ "@type": "WebSite", url: "https://gettrafficfa.st/", publisher: { "@id": organizationJsonLd()["@id"] } });
  });
});

describe("/pricing's SoftwareApplication", () => {
  it("offers the one plan at the price and trial the card prints", () => {
    const ld = softwareApplicationJsonLd() as { offers: Record<string, unknown> };
    expect(ld.offers).toMatchObject({ "@type": "Offer", name: PLAN_NAME, price: PLAN_PRICE_USD, priceCurrency: "USD" });
    expect(ld.offers.description).toBe(planTermsLine());
    expect(planTermsLine()).toContain(TRIAL_DAYS + " days free");
    const card = parse(renderToStaticMarkup(<PlanCard engines={["gemini"]} action={null} />)).text;
    expect(card).toContain(planTermsLine());
    expect(card).toContain(PLAN_NAME);
  });

  it("states no rating or review: there is none", () => {
    const text = JSON.stringify(softwareApplicationJsonLd());
    expect(text).not.toMatch(/aggregateRating|review/i);
  });
});
