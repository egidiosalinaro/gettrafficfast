import type { Metadata } from "next";
import { LandingHeader } from "@/components/landing/header";
import { Hero } from "@/components/landing/hero";
import { Pillars } from "@/components/landing/pillars";
import { RunsItself } from "@/components/landing/runs-itself";
import { ProductPreview } from "@/components/landing/product-preview";
import { Examples } from "@/components/landing/examples";
import { Agents } from "@/components/landing/agents";
import { Pricing } from "@/components/landing/pricing";
import { FAQ } from "@/components/landing/faq";
import { faqItems, faqPairs } from "@/components/landing/faq-items";
import { LandingFooter } from "@/components/landing/footer";
import { enabledAnswerEngines } from "@/components/landing/enabled-engines";
import { jsonLdScript } from "@/lib/blog/structured-data";
import { faqPageJsonLd, organizationJsonLd, websiteJsonLd } from "@/lib/seo/json-ld";
import { pageMetadata } from "@/lib/seo/page-metadata";
import { CONTACT_EMAIL, OPERATOR_NAME, SITE_NAME } from "@/lib/site";

/**
 * The home page. Served from the CDN and regenerated hourly, and at once
 * when a post is stored (lib/blog/revalidate.ts): the guides read the blog,
 * and the engines named are the ones the server has switched on (an engine
 * is switched with an environment variable, which takes a redeploy anyway).
 * Nothing here reads the visitor's session (docs/BLOG.md, "Caching").
 */
export const revalidate = 3600;

export const metadata: Metadata = pageMetadata({
  path: "/",
  title: `${SITE_NAME}: Get found on Google, in AI answers and in threads`,
  description:
    "An article a day for your site, replies in your voice for the threads where buyers ask, and checks on whether AI answers cite you. Measured, never invented.",
  socialDescription: "Get found on Google, in AI answers, and in the threads where people ask.",
});

export default function Home() {
  const engines = enabledAnswerEngines();
  // One list for the visible FAQ and its JSON-LD: the two say the same words.
  const faq = faqItems({ engines, operatorName: OPERATOR_NAME, contactEmail: CONTACT_EMAIL });
  const faqLd = faqPageJsonLd(faqPairs(faq));
  const jsonLd = [organizationJsonLd(), websiteJsonLd(), ...(faqLd ? [faqLd] : [])];

  return (
    <div className="min-h-screen flex flex-col">
      {jsonLd.map((block) => (
        <script
          key={String(block["@type"])}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdScript(block) }}
        />
      ))}
      <LandingHeader />
      <main className="flex-1">
        <Hero engines={engines} />
        <Pillars engines={engines} />
        <RunsItself />
        <ProductPreview />
        <Examples />
        <Agents />
        <Pricing engines={engines} />
        <FAQ items={faq} />
      </main>
      <LandingFooter />
    </div>
  );
}
