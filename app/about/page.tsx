import type { Metadata } from "next";
import { LandingHeader } from "@/components/landing/header";
import { LandingFooter } from "@/components/landing/footer";
import { AboutContent } from "@/components/about/about-content";
import { enabledAnswerEngines } from "@/components/landing/enabled-engines";
import { planGroups } from "@/components/landing/plan-features";
import { jsonLdScript } from "@/lib/blog/structured-data";
import { aboutPageJsonLd, planTermsLine } from "@/lib/seo/json-ld";
import { pageMetadata } from "@/lib/seo/page-metadata";
import {
  CONTACT_EMAIL,
  FOUNDER_NAME,
  ORG_SAME_AS,
  SITE_AUDIENCE,
  SITE_NAME,
  SITE_SUMMARY,
  SOURCE_CODE_URL,
} from "@/lib/site";

/**
 * /about: what the product is, for whom, who makes it and how to reach
 * them, from the sources /llms.txt and /pricing read, with an AboutPage
 * JSON-LD whose main entity is the Organization. Served from the CDN and
 * regenerated hourly like the other public pages (docs/BLOG.md, "Caching").
 */
export const revalidate = 3600;

export const metadata: Metadata = pageMetadata({
  path: "/about",
  title: `About ${SITE_NAME}`,
  description: "What GetTrafficFast does, who it is for, who builds it, and how to reach them.",
});

export default function AboutPage() {
  return (
    <div className="min-h-screen flex flex-col">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(aboutPageJsonLd()) }} />
      <LandingHeader />
      <main className="flex-1">
        <AboutContent
          siteName={SITE_NAME}
          summary={SITE_SUMMARY}
          audience={SITE_AUDIENCE}
          features={planGroups(enabledAnswerEngines())}
          planTerms={planTermsLine()}
          founderName={FOUNDER_NAME}
          contactEmail={CONTACT_EMAIL}
          sourceCodeUrl={SOURCE_CODE_URL}
          profiles={ORG_SAME_AS}
        />
      </main>
      <LandingFooter />
    </div>
  );
}
