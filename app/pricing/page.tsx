import type { Metadata } from "next";
import Link from "next/link";
import { PlanCard } from "@/components/landing/plan-card";
import { PricingAction } from "@/components/pricing/pricing-action";
import { enabledAnswerEngines } from "@/components/landing/enabled-engines";
import { planFeatureList } from "@/components/landing/plan-features";
import { jsonLdScript } from "@/lib/blog/structured-data";
import { softwareApplicationJsonLd } from "@/lib/seo/json-ld";
import { pageMetadata, PRICING_TITLE } from "@/lib/seo/page-metadata";
import { CONTACT_EMAIL } from "@/lib/site";

/**
 * /pricing. The same page for everyone, served from the CDN and regenerated
 * hourly (docs/BLOG.md, "Caching"): the button reads the session in the
 * browser (PricingAction), and a subscriber is sent into the app by the
 * middleware before the page, as the page itself used to do.
 */
export const revalidate = 3600;

export const metadata: Metadata = pageMetadata({
  path: "/pricing",
  title: PRICING_TITLE,
  description:
    "One plan for one site: an article a day, replies in your voice for the threads where buyers ask, and checks on whether AI answers cite you.",
});

export default function PricingPage() {
  const engines = enabledAnswerEngines();
  return (
    <div className="min-h-screen bg-background">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdScript(softwareApplicationJsonLd(planFeatureList(engines))) }}
      />
      <div className="w-full max-w-[1400px] mx-auto px-5 py-12">
        {/* Header */}
        <header className="w-full border-b mb-12 pb-6">
          <Link href="/" className="flex items-center">
            <span className="text-xl font-bold">GetTrafficFast</span>
          </Link>
        </header>

        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-12">
            <h1 className="text-4xl font-bold mb-4">One plan, one price</h1>
            <p className="text-xl text-foreground/70 max-w-3xl mx-auto">
              Replies in the threads where buyers ask, an article a day for
              your site, and AI answer checks, measured on Google and on
              answer engines.
            </p>
          </div>

          <PlanCard headingLevel="h2" engines={engines} action={<PricingAction />} />

          <p className="text-center text-sm text-muted-foreground">
            Questions before you start? Write to{" "}
            <a
              className="underline underline-offset-4"
              href={`mailto:${CONTACT_EMAIL}`}
            >
              {CONTACT_EMAIL}
            </a>
            .
          </p>
        </div>
      </div>
    </div>
  );
}
