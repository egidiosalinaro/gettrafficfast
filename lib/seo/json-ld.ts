import { PLAN_NAME, PLAN_PRICE_USD, TRIAL_DAYS } from "@/lib/plan";
import { FOUNDER_NAME, ORG_SAME_AS, SITE_NAME, SITE_SUMMARY, SITE_URL } from "@/lib/site";
import { absoluteUrl } from "./page-metadata";

/**
 * The structured data of the home page, /pricing and /about (the blog's is in
 * lib/blog/structured-data.ts). Pure: values in, plain objects out.
 *
 * The rule is the blog's: nothing is marked up that the page does not show.
 * The FAQ is built from the same items the visible FAQ renders
 * (components/landing/faq-items.tsx), the offer from the same constants the
 * price card prints (lib/plan.ts). No rating, review or result is stated:
 * there is none to state, and one would be invented.
 */

type JsonLd = Record<string, unknown>;

const LOGO_URL = `${SITE_URL}/icon.png`;
export const ORGANIZATION_ID = `${SITE_URL}/#organization`;
const WEBSITE_ID = `${SITE_URL}/#website`;
const SOFTWARE_ID = `${SITE_URL}/#software`;
const FAQ_ID = `${SITE_URL}/#faq`;
const ABOUT_ID = `${SITE_URL}/about#webpage`;

/**
 * Who is behind the organization, from the deployment's environment
 * (lib/site.ts): the founder's name and the official profiles. Either can
 * be absent; the field is then left out, never filled in.
 */
export interface OrganizationFacts {
  founderName: string;
  sameAs: readonly string[];
}

const DEPLOYMENT_FACTS: OrganizationFacts = { founderName: FOUNDER_NAME, sameAs: ORG_SAME_AS };

/** The Organization's fields, without `@context`, to embed in another block. */
function organizationEntity(facts: OrganizationFacts): JsonLd {
  return {
    "@type": "Organization",
    "@id": ORGANIZATION_ID,
    name: SITE_NAME,
    url: absoluteUrl("/"),
    logo: { "@type": "ImageObject", url: LOGO_URL },
    ...(facts.founderName ? { founder: { "@type": "Person", name: facts.founderName } } : {}),
    ...(facts.sameAs.length > 0 ? { sameAs: [...facts.sameAs] } : {}),
  };
}

/** `Organization`: the business behind the site, its logo, founder and official profiles. */
export function organizationJsonLd(facts: OrganizationFacts = DEPLOYMENT_FACTS): JsonLd {
  return { "@context": "https://schema.org", ...organizationEntity(facts) };
}

/** `AboutPage` for /about, whose main entity is the Organization (same `@id`). */
export function aboutPageJsonLd(facts: OrganizationFacts = DEPLOYMENT_FACTS): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    "@id": ABOUT_ID,
    url: absoluteUrl("/about"),
    name: `About ${SITE_NAME}`,
    description: SITE_SUMMARY,
    isPartOf: { "@id": WEBSITE_ID },
    mainEntity: organizationEntity(facts),
  };
}

/** `WebSite`: the site itself, published by that organization. */
export function websiteJsonLd(): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": WEBSITE_ID,
    name: SITE_NAME,
    url: absoluteUrl("/"),
    publisher: { "@id": ORGANIZATION_ID },
  };
}

export interface QuestionAnswer {
  question: string;
  answer: string;
}

/** `FAQPage` for question and answer pairs exactly as the page shows them; null with none. */
export function faqPageJsonLd(pairs: readonly QuestionAnswer[]): JsonLd | null {
  if (pairs.length === 0) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": FAQ_ID,
    url: absoluteUrl("/"),
    mainEntity: pairs.map((pair) => ({
      "@type": "Question",
      name: pair.question,
      acceptedAnswer: { "@type": "Answer", text: pair.answer },
    })),
  };
}

/** The trial and price line the price card prints under the button. */
export function planTermsLine(): string {
  return `${TRIAL_DAYS} days free, card required. Then $${PLAN_PRICE_USD}/month, cancel anytime.`;
}

/**
 * `SoftwareApplication` with the one plan as its `Offer`, for /pricing.
 * `featureList` is the plan card's feature lines as /pricing prints them
 * (`planFeatureList`, components/landing/plan-features.ts, the list
 * /llms.txt and /about read too); left out when none is given.
 */
export function softwareApplicationJsonLd(features: readonly string[] = []): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": SOFTWARE_ID,
    name: SITE_NAME,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: absoluteUrl("/pricing"),
    publisher: { "@id": ORGANIZATION_ID },
    ...(features.length > 0 ? { featureList: [...features] } : {}),
    offers: {
      "@type": "Offer",
      name: PLAN_NAME,
      url: absoluteUrl("/pricing"),
      price: PLAN_PRICE_USD,
      priceCurrency: "USD",
      description: planTermsLine(),
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: PLAN_PRICE_USD,
        priceCurrency: "USD",
        referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" },
      },
    },
  };
}
