import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parse } from "node-html-parser";
import { AboutContent } from "@/components/about/about-content";
import { PlanCard } from "@/components/landing/plan-card";
import { planFeatureList, planGroups } from "@/components/landing/plan-features";
import {
  aboutPageJsonLd,
  faqPageJsonLd,
  organizationJsonLd,
  planTermsLine,
  softwareApplicationJsonLd,
} from "@/lib/seo/json-ld";
import { parseSameAs, SITE_AUDIENCE, SITE_SUMMARY } from "@/lib/site";
import { PLAN_PRICE_USD } from "@/lib/plan";

/**
 * The entity data (2026-12-06): the Organization's founder and official
 * profiles come from the deployment's environment and are left out when it
 * has none, never invented; the SoftwareApplication's features are the
 * ones /pricing prints; /about shows every fact its AboutPage JSON-LD
 * states. Fictional names, profiles and addresses only.
 */

const FACTS = {
  founderName: "Ada Example",
  sameAs: ["https://social.example/gtf-fictional", "https://code.example/gtf-fictional/app"],
};
const NONE = { founderName: "", sameAs: [] as string[] };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Organization", () => {
  it("has its logo, a Person founder and its official profiles when the deployment names them", () => {
    expect(organizationJsonLd(FACTS)).toMatchObject({
      "@type": "Organization",
      "@id": "https://gettrafficfa.st/#organization",
      logo: { "@type": "ImageObject", url: "https://gettrafficfa.st/icon.png" },
      founder: { "@type": "Person", name: "Ada Example" },
      sameAs: FACTS.sameAs,
    });
  });

  it("leaves founder and sameAs out when they are not set, and keeps the logo", () => {
    const ld = organizationJsonLd(NONE);
    expect(ld).not.toHaveProperty("founder");
    expect(ld).not.toHaveProperty("sameAs");
    expect(ld).toHaveProperty("logo");
  });

  it("reads NEXT_PUBLIC_FOUNDER_NAME and NEXT_PUBLIC_ORG_SAME_AS", async () => {
    vi.stubEnv("NEXT_PUBLIC_FOUNDER_NAME", " Ada Example ");
    vi.stubEnv("NEXT_PUBLIC_ORG_SAME_AS", "https://social.example/gtf-fictional, not-a-url ,https://code.example/gtf-fictional/app");
    vi.resetModules();
    const set = await import("@/lib/seo/json-ld");
    expect(set.organizationJsonLd()).toMatchObject({ founder: { name: "Ada Example" }, sameAs: FACTS.sameAs });

    vi.stubEnv("NEXT_PUBLIC_FOUNDER_NAME", "");
    vi.stubEnv("NEXT_PUBLIC_ORG_SAME_AS", "");
    vi.resetModules();
    const unset = await import("@/lib/seo/json-ld");
    expect(unset.organizationJsonLd()).not.toHaveProperty("founder");
    expect(unset.organizationJsonLd()).not.toHaveProperty("sameAs");
  });

  it("lists the footer's X and LinkedIn first, then NEXT_PUBLIC_ORG_SAME_AS, each once", async () => {
    const x = "https://x.example/gtf-fictional";
    const linkedin = "https://linkedin.example/company/gtf-fictional";
    vi.stubEnv("NEXT_PUBLIC_SOCIAL_X_URL", x);
    vi.stubEnv("NEXT_PUBLIC_SOCIAL_LINKEDIN_URL", linkedin);
    vi.stubEnv("NEXT_PUBLIC_ORG_SAME_AS", `${linkedin},${x}`);
    vi.resetModules();
    const same = await import("@/lib/seo/json-ld");
    expect(same.organizationJsonLd().sameAs).toEqual([x, linkedin]);

    vi.stubEnv("NEXT_PUBLIC_ORG_SAME_AS", "https://code.example/gtf-fictional/app");
    vi.resetModules();
    const extra = await import("@/lib/seo/json-ld");
    expect(extra.organizationJsonLd().sameAs).toEqual([x, linkedin, "https://code.example/gtf-fictional/app"]);

    vi.stubEnv("NEXT_PUBLIC_ORG_SAME_AS", "");
    vi.resetModules();
    const socialOnly = await import("@/lib/seo/json-ld");
    expect(socialOnly.organizationJsonLd().sameAs).toEqual([x, linkedin]);
  });
});

describe("parseSameAs", () => {
  it("keeps absolute http(s) URLs, each once, in order, and drops the rest", () => {
    expect(parseSameAs(undefined)).toEqual([]);
    expect(parseSameAs("")).toEqual([]);
    expect(parseSameAs("https://a.example/x, ftp://b.example, javascript:alert(1), b.example, https://a.example/x,http://c.example/y")).toEqual([
      "https://a.example/x",
      "http://c.example/y",
    ]);
  });
});

describe("FAQPage", () => {
  it("has the home page's url and an @id", () => {
    expect(faqPageJsonLd([{ question: "Q?", answer: "A." }])).toMatchObject({
      "@id": "https://gettrafficfa.st/#faq",
      url: "https://gettrafficfa.st/",
    });
  });
});

describe("SoftwareApplication", () => {
  it("is a web business application whose featureList is the list /pricing prints, with no rating", () => {
    const features = planFeatureList(["gemini"]);
    const ld = softwareApplicationJsonLd(features);
    expect(ld).toMatchObject({
      "@type": "SoftwareApplication",
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      featureList: features,
      offers: { price: PLAN_PRICE_USD, priceCurrency: "USD", description: planTermsLine() },
    });
    const card = parse(renderToStaticMarkup(<PlanCard engines={["gemini"]} action={null} />));
    expect(card.querySelectorAll("li").map((li) => li.text.replace("✓", "").trim())).toEqual(features);
    expect(JSON.stringify(ld)).not.toMatch(/aggregateRating|review/i);
  });

  it("states no featureList when given none", () => {
    expect(softwareApplicationJsonLd()).not.toHaveProperty("featureList");
  });
});

describe("/about", () => {
  const render = (facts: typeof FACTS) =>
    parse(
      renderToStaticMarkup(
        <AboutContent
          siteName="GetTrafficFast"
          summary={SITE_SUMMARY}
          audience={SITE_AUDIENCE}
          features={planGroups(["gemini"])}
          planTerms={planTermsLine()}
          founderName={facts.founderName}
          contactEmail="hello@example.test"
          sourceCodeUrl="https://code.example/gtf-fictional/app"
          profiles={facts.sameAs}
        />
      )
    );

  it("shows what the AboutPage JSON-LD states: the summary, the founder and every profile", () => {
    const page = render(FACTS);
    const ld = aboutPageJsonLd(FACTS) as {
      "@type": string;
      url: string;
      description: string;
      mainEntity: { "@id": string; founder: { name: string }; sameAs: string[] };
    };
    expect(ld["@type"]).toBe("AboutPage");
    expect(ld.url).toBe("https://gettrafficfa.st/about");
    expect(ld.mainEntity["@id"]).toBe(organizationJsonLd(FACTS)["@id"]);
    expect(page.querySelector("h1")?.text).toBe("About GetTrafficFast");
    expect(page.text).toContain(ld.description);
    expect(page.text).toContain(ld.mainEntity.founder.name);
    const shown = page.querySelectorAll("[data-profile]").map((a) => ({ href: a.getAttribute("href"), text: a.text }));
    expect(shown).toEqual(ld.mainEntity.sameAs.map((url) => ({ href: url, text: url })));
  });

  it("says what it does, who it is for, the plan's terms and how to write, with no promise of results", () => {
    const page = render(FACTS);
    expect(page.text).toContain(SITE_AUDIENCE);
    for (const feature of planFeatureList(["gemini"])) expect(page.text).toContain(feature);
    expect(page.text).toContain(planTermsLine());
    expect(page.querySelector('a[href="mailto:hello@example.test"]')?.text).toBe("hello@example.test");
    expect(page.querySelector('a[href="/pricing"]')).not.toBeNull();
    expect(page.text).not.toMatch(/guarantee|\d+x more|rank #?1/i);
  });

  it("names nobody and lists no profiles when the deployment sets neither", () => {
    const page = render(NONE);
    expect(page.text).toContain("built and run by its maintainer");
    expect(page.querySelector("#profiles")).toBeNull();
    const ld = aboutPageJsonLd(NONE) as { mainEntity: Record<string, unknown> };
    expect(ld.mainEntity).not.toHaveProperty("founder");
    expect(ld.mainEntity).not.toHaveProperty("sameAs");
  });
});
