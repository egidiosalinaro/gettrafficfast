import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parse } from "node-html-parser";

/**
 * The footer's social icons come from the deployment's environment: each is
 * shown only when its URL is set, opens in a new tab with rel="me noopener"
 * and is named for screen readers. Fictional profiles only.
 */

const X_URL = "https://social.example/gtf-fictional";
const LINKEDIN_URL = "https://network.example/company/gtf-fictional";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function renderFooter() {
  vi.resetModules();
  const { LandingFooter } = await import("@/components/landing/footer");
  return parse(renderToStaticMarkup(<LandingFooter />));
}

describe("footer social links", () => {
  it("links both profiles with target, rel and an accessible name", async () => {
    vi.stubEnv("NEXT_PUBLIC_SOCIAL_X_URL", X_URL);
    vi.stubEnv("NEXT_PUBLIC_SOCIAL_LINKEDIN_URL", LINKEDIN_URL);
    const footer = await renderFooter();
    for (const [href, label] of [
      [X_URL, "GetTrafficFast on X"],
      [LINKEDIN_URL, "GetTrafficFast on LinkedIn"],
    ]) {
      const link = footer.querySelector(`a[href="${href}"]`);
      expect(link).not.toBeNull();
      expect(link?.getAttribute("target")).toBe("_blank");
      expect(link?.getAttribute("rel")).toBe("me noopener");
      expect(link?.getAttribute("aria-label")).toBe(label);
    }
  });

  it("shows no icon for a profile that is unset or not a URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_SOCIAL_X_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SOCIAL_LINKEDIN_URL", "not-a-url");
    const footer = await renderFooter();
    expect(footer.querySelectorAll('a[rel="me noopener"]')).toHaveLength(0);
  });
});
