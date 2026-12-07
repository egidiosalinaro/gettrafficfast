/**
 * Facts about this deployment that the code has to state out loud.
 *
 * The public origin comes from NEXT_PUBLIC_SITE_URL, never from VERCEL_URL:
 * on Vercel that variable is the DEPLOYMENT url, which sits behind the auth
 * wall (the same trap documented in app/layout.tsx). Unset, it is the
 * hosted product's origin; a self-hosted deployment sets its own.
 */
export const DEFAULT_SITE_URL = "https://gettrafficfa.st";

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, "");

/** The host part of SITE_URL ("gettrafficfa.st"), for analytics and user agents. */
export const SITE_HOST = new URL(SITE_URL).host;

/**
 * The product's name where a device shows it on its own: the home-screen
 * icon (app/manifest.ts, appleWebApp in app/layout.tsx) and the page title.
 */
export const SITE_NAME = "GetTrafficFast";

/**
 * What GetTrafficFast is, in one paragraph: the opening of the public docs
 * (components/docs/docs-content.tsx) and of /llms.txt. Every clause is
 * something the product does today; no result of its own is quoted (the
 * owner's rule, 2026-11-12).
 */
export const SITE_SUMMARY =
  "GetTrafficFast (GTF) helps people find your business: on Google, in AI answers, and in the threads where your buyers ask questions. You connect one site. GTF finds the conversations worth answering, drafts replies in your voice, writes the articles for your blog, and measures what happened. You post the replies yourself, or with one press on X from the account you connected; GTF never posts on its own.";

/**
 * Where this deployment's source code is published (AGPL-3.0), linked from
 * the public pages. A self-hosted deployment that changed the code points it
 * at its own repository (NEXT_PUBLIC_SOURCE_CODE_URL).
 */
export const DEFAULT_SOURCE_CODE_URL = "https://github.com/egidiosalinaro/gettrafficfast";

export const SOURCE_CODE_URL = process.env.NEXT_PUBLIC_SOURCE_CODE_URL || DEFAULT_SOURCE_CODE_URL;

/**
 * The light theme's page colour, `--background: 0 0% 98%` in
 * app/globals.css, as hex. The browser chrome uses it on a light device
 * (lib/theme.ts), and the home-screen app's splash always does: a manifest
 * cannot follow the device's colour scheme.
 */
export const APP_BACKGROUND = "#fafafa";

/**
 * The dark theme's page colour, `--background: 0 0% 10%` in the `.dark`
 * block of app/globals.css, as hex. The browser chrome uses it on a dark
 * device (lib/theme.ts).
 */
export const APP_BACKGROUND_DARK = "#1a1a1a";

/**
 * The public inbox a human actually reads. One address, every surface:
 * NEXT_PUBLIC_CONTACT_EMAIL, set per deployment. The placeholder below only
 * shows on a deployment that has not set it; do not add a second address
 * beside it.
 */
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "support@example.com";

/**
 * The first name of the person who runs this deployment and answers the
 * support inbox, where the public pages say who reads it
 * (NEXT_PUBLIC_OPERATOR_NAME). Unset, the pages speak of "the maintainer".
 */
export const OPERATOR_NAME = process.env.NEXT_PUBLIC_OPERATOR_NAME || "";

/**
 * Who it is for, in one sentence: /about and /llms.txt. A description of
 * the customer, not a promise of a result.
 */
export const SITE_AUDIENCE =
  "It is for a business with a website that wants to be found on Google, in AI answers and in the threads where its buyers ask questions. One plan covers one site.";

/**
 * The full name of the person who founded and builds the product, for /about
 * and the Organization's `founder` (NEXT_PUBLIC_FOUNDER_NAME). Unset, both
 * leave the name out; it is never guessed from another variable. The
 * repository is public, so the name lives in the deployment, not here.
 */
export const FOUNDER_NAME = (process.env.NEXT_PUBLIC_FOUNDER_NAME ?? "").trim();

/**
 * The organization's official profiles (`sameAs` and the /about list) from
 * a comma-separated list of URLs. Only absolute http(s) URLs are kept, each
 * once, in the order given; anything else is dropped rather than repaired.
 */
export function parseSameAs(value: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (value ?? "").split(",")) {
    const candidate = part.trim();
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if ((url.protocol === "https:" || url.protocol === "http:") && !out.includes(url.href)) out.push(url.href);
    } catch {
      // Not a URL: left out.
    }
  }
  return out;
}

/**
 * The product's own social profiles, linked with their icons in the footer
 * (NEXT_PUBLIC_SOCIAL_X_URL, NEXT_PUBLIC_SOCIAL_LINKEDIN_URL). Unset or not
 * an http(s) URL, that icon is not shown.
 */
export const SOCIAL_X_URL: string | null = parseSameAs(process.env.NEXT_PUBLIC_SOCIAL_X_URL)[0] ?? null;

export const SOCIAL_LINKEDIN_URL: string | null = parseSameAs(process.env.NEXT_PUBLIC_SOCIAL_LINKEDIN_URL)[0] ?? null;

/**
 * The official profiles: the footer's X and LinkedIn, then any other URL in
 * NEXT_PUBLIC_ORG_SAME_AS, each once. Empty when none is set.
 */
export const ORG_SAME_AS: readonly string[] = parseSameAs(
  [SOCIAL_X_URL, SOCIAL_LINKEDIN_URL, process.env.NEXT_PUBLIC_ORG_SAME_AS].filter(Boolean).join(","),
);

/**
 * This site's own webhook receiver. Customer sites store the shared secret as
 * GTF_WEBHOOK_SECRET; this repo uses BLOG_WEBHOOK_SECRET because it is both
 * the platform and the receiving site.
 */
export const OWN_WEBHOOK_PATH = "/api/gettrafficfast";

export function ownWebhookUrl(): string {
  return `${SITE_URL}${OWN_WEBHOOK_PATH}`;
}

function canonicalOriginAndPath(url: string): { host: string; path: string } | null {
  try {
    const parsed = new URL(url);
    return {
      host: parsed.host.toLowerCase(),
      path: parsed.pathname.replace(/\/+$/, "") || "/",
    };
  } catch {
    return null;
  }
}

/** True when `url` is this deployment's own receiver, not a customer's. */
export function isOwnWebhookReceiver(url: string): boolean {
  const got = canonicalOriginAndPath(url);
  const own = canonicalOriginAndPath(ownWebhookUrl());
  return Boolean(got && own && got.host === own.host && got.path === own.path);
}

/** True when a business website_url is this product's own domain. */
export function isOwnSite(websiteUrl: string | null | undefined): boolean {
  if (!websiteUrl) return false;
  const got = canonicalOriginAndPath(websiteUrl);
  const own = canonicalOriginAndPath(SITE_URL);
  return Boolean(got && own && got.host === own.host);
}
