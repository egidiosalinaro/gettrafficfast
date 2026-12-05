import { describe, expect, it, vi } from "vitest";

// The root layout loads a Google font through Next.js's build-time loader.
vi.mock("next/font/google", () => ({ Inter: () => ({ variable: "font-inter" }) }));
import type { Metadata } from "next";
import { metadata as home } from "@/app/page";
import { metadata as pricing } from "@/app/pricing/page";
import { metadata as docs } from "@/app/docs/page";
import { metadata as mcp } from "@/app/docs/mcp/page";
import { metadata as privacy } from "@/app/privacy-policy/page";
import { metadata as terms } from "@/app/terms-and-conditions/page";
import { metadata as layout } from "@/app/layout";
import { PLAN_PRICE_USD } from "@/lib/plan";
import { PRICING_TITLE } from "@/lib/seo/page-metadata";

/**
 * Every public page states its own title, description, canonical and
 * og:url. Until 2026-12-05 /pricing carried the home page's title and
 * description and an og:url pointing at the home page, and neither had a
 * canonical.
 */

const PAGES: Array<[string, Metadata, string]> = [
  ["/", home, "https://gettrafficfa.st/"],
  ["/pricing", pricing, "https://gettrafficfa.st/pricing"],
  ["/docs", docs, "https://gettrafficfa.st/docs"],
  ["/docs/mcp", mcp, "https://gettrafficfa.st/docs/mcp"],
  ["/privacy-policy", privacy, "https://gettrafficfa.st/privacy-policy"],
  ["/terms-and-conditions", terms, "https://gettrafficfa.st/terms-and-conditions"],
];

const og = (meta: Metadata) => meta.openGraph as { url?: string; title?: string; images?: unknown[] } | undefined;

describe("public page metadata", () => {
  it.each(PAGES)("%s has an absolute canonical, and an og:url equal to it", (_path, meta, url) => {
    expect(meta.alternates?.canonical).toBe(url);
    expect(og(meta)?.url).toBe(url);
    expect(og(meta)?.title).toBe(meta.title);
    expect(og(meta)?.images?.length).toBeGreaterThan(0);
    expect(typeof meta.description).toBe("string");
    expect((meta.description as string).length).toBeLessThanOrEqual(160);
  });

  it("gives every page its own title and description", () => {
    expect(new Set(PAGES.map(([, meta]) => meta.title)).size).toBe(PAGES.length);
    expect(new Set(PAGES.map(([, meta]) => meta.description)).size).toBe(PAGES.length);
  });

  it("titles /pricing with the plan's price, under 60 characters", () => {
    expect(PRICING_TITLE).toBe("GetTrafficFast pricing: one plan, $" + PLAN_PRICE_USD + "/month");
    expect(pricing.title).toBe(PRICING_TITLE);
    expect(PRICING_TITLE.length).toBeLessThan(60);
    expect(pricing.title).not.toBe(home.title);
  });

  it("does not hand the home page's og:url to pages that set none", () => {
    expect(og(layout)?.url).toBeUndefined();
  });
});
