import { PLAN_NAME, PLAN_PRICE_USD, TRIAL_DAYS } from "@/lib/plan";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import { absoluteUrl } from "./page-metadata";

/**
 * The structured data of the home page and /pricing (the blog's is in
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
const ORGANIZATION_ID = `${SITE_URL}/#organization`;
const WEBSITE_ID = `${SITE_URL}/#website`;

/** `Organization`: the business behind the site. */
export function organizationJsonLd(): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": ORGANIZATION_ID,
    name: SITE_NAME,
    url: absoluteUrl("/"),
    logo: { "@type": "ImageObject", url: LOGO_URL },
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

/** `SoftwareApplication` with the one plan as its `Offer`, for /pricing. */
export function softwareApplicationJsonLd(): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: absoluteUrl("/pricing"),
    publisher: { "@id": ORGANIZATION_ID },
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
