import type { Metadata } from "next";
import { PLAN_PRICE_USD } from "@/lib/plan";
import { SITE_NAME, SITE_URL } from "@/lib/site";

/** The /pricing title, "GetTrafficFast pricing: one plan, $79/month": the price from lib/plan.ts, never typed. */
export const PRICING_TITLE = `${SITE_NAME} pricing: one plan, $${PLAN_PRICE_USD}/month`;

/**
 * The metadata of a public page: its own title, description, absolute
 * canonical, and an Open Graph and X card that describe the same page.
 *
 * Until 2026-12-05 /pricing had no metadata of its own and inherited the
 * root layout's: the home page's title and description, and an og:url
 * pointing at the home page. Neither the home nor /pricing had a canonical.
 * Every public page now states its own, built here so none can forget a
 * field. Open Graph is replaced, not merged, by a page that sets it, so the
 * share image is named here again.
 */

export const DEFAULT_OG_IMAGE = {
  url: "/og/home.png",
  width: 1200,
  height: 630,
  alt: "GetTrafficFast: see if AI recommends your product.",
} as const;

/** The absolute URL of a path on this site; "/" is the origin with its slash. */
export function absoluteUrl(path: string): string {
  return path === "/" ? `${SITE_URL}/` : `${SITE_URL}${path}`;
}

export interface PageMetadataInput {
  /** The page's path, "/" or starting with "/". */
  path: string;
  /** The whole `<title>`, under about 60 characters. */
  title: string;
  /** The search snippet, under about 155 characters. */
  description: string;
  /** A shorter line for social cards; the description when absent. */
  socialDescription?: string;
}

export function pageMetadata({ path, title, description, socialDescription }: PageMetadataInput): Metadata {
  const url = absoluteUrl(path);
  const social = socialDescription ?? description;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description: social,
      url,
      siteName: SITE_NAME,
      type: "website",
      images: [{ ...DEFAULT_OG_IMAGE }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: social,
      images: [DEFAULT_OG_IMAGE.url],
    },
  };
}
