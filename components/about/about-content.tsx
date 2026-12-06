import Link from "next/link";
import type { PlanGroup } from "@/components/landing/plan-features";

/**
 * The body of /about: what the product does, who it is for, who makes it,
 * how to reach them and where its official profiles are. Every line comes
 * from a source another page already states (lib/site.ts, the plan's
 * feature list, lib/plan.ts) or from the deployment's environment, so the
 * page and the AboutPage JSON-LD (lib/seo/json-ld.ts) say the same thing.
 * No result is promised and no number of the product's own is quoted.
 */

export interface AboutContentProps {
  siteName: string;
  summary: string;
  audience: string;
  features: readonly PlanGroup[];
  /** The trial and price line the price card prints. */
  planTerms: string;
  /** Empty: the page says "its maintainer", never a guessed name. */
  founderName: string;
  contactEmail: string;
  sourceCodeUrl: string;
  /** Official profiles; the section is left out when there is none. */
  profiles: readonly string[];
}

export function AboutContent({
  siteName,
  summary,
  audience,
  features,
  planTerms,
  founderName,
  contactEmail,
  sourceCodeUrl,
  profiles,
}: AboutContentProps) {
  return (
    <article className="max-w-3xl mx-auto px-5 py-12 space-y-10">
      <header className="space-y-4">
        <h1 className="text-4xl font-bold">About {siteName}</h1>
        <p className="text-lg text-foreground/80">{summary}</p>
        <p className="text-foreground/80">{audience}</p>
      </header>

      <section aria-labelledby="what-it-does" className="space-y-4">
        <h2 id="what-it-does" className="text-2xl font-semibold">
          What it does
        </h2>
        <div className="grid gap-6 md:grid-cols-3">
          {features.map((group) => (
            <div key={group.title}>
              <h3 className="font-semibold mb-2">{group.title}</h3>
              <ul className="space-y-1 text-sm list-disc pl-4">
                {group.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          {planTerms}{" "}
          <Link href="/pricing" className="underline underline-offset-4">
            See pricing
          </Link>
          .
        </p>
      </section>

      <section aria-labelledby="who-makes-it" className="space-y-3">
        <h2 id="who-makes-it" className="text-2xl font-semibold">
          Who makes it
        </h2>
        <p>
          {founderName
            ? `${siteName} is built and run by ${founderName}, who also answers the support email.`
            : `${siteName} is built and run by its maintainer, who also answers the support email.`}{" "}
          The code is open source under the AGPL-3.0:{" "}
          <a href={sourceCodeUrl} className="underline underline-offset-4">
            source code
          </a>
          .
        </p>
      </section>

      <section aria-labelledby="contact" className="space-y-3">
        <h2 id="contact" className="text-2xl font-semibold">
          Contact
        </h2>
        <p>
          Write to{" "}
          <a href={`mailto:${contactEmail}`} className="underline underline-offset-4">
            {contactEmail}
          </a>
          .
        </p>
      </section>

      {profiles.length > 0 ? (
        <section aria-labelledby="profiles" className="space-y-3">
          <h2 id="profiles" className="text-2xl font-semibold">
            Official profiles
          </h2>
          <ul className="space-y-1">
            {profiles.map((url) => (
              <li key={url}>
                <a href={url} rel="me" className="underline underline-offset-4 break-all" data-profile>
                  {url}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}
