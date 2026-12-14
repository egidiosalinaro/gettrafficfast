import { describe, expect, it } from "vitest";
import { canonicalOf, resolveLiveUrl } from "@/lib/lifecycle/live-url";
import type { FetchHop, FetchPage, HopAnswer } from "@/lib/providers/http-status";

const DELIVERED = "https://acme.test/blog/garden-sheds";
const LOCALIZED = "https://www.acme.test/en/blog/garden-sheds";

const page = (canonical: string | null, extraHead = "") =>
  `<!doctype html><html><head><title>Garden sheds</title>${canonical === null ? "" : `<link rel="canonical" href="${canonical}"/>`}${extraHead}</head><body><h1>Garden sheds</h1></body></html>`;

/** A site that answers from tables: hops (anything else 200) and pages (anything else no HTML). */
function site(hops: Record<string, HopAnswer | Error>, pages: Record<string, string | Error> = {}) {
  const asked: string[] = [];
  const fetchHop: FetchHop = async (url) => {
    asked.push(`HEAD ${url}`);
    const answer = hops[url];
    if (answer instanceof Error) throw answer;
    return answer ?? { status: 200, location: null };
  };
  const fetchPage: FetchPage = async (url) => {
    asked.push(`GET ${url}`);
    const html = pages[url];
    if (html instanceof Error) throw html;
    return { status: 200, html: html ?? null };
  };
  return { fetchHop, fetchPage, asked };
}

/** The live chain of a site that moved its blog under a locale and a www host. */
const MOVED = {
  [DELIVERED]: { status: 308, location: "https://www.acme.test/blog/garden-sheds" },
  "https://www.acme.test/blog/garden-sheds": { status: 308, location: "/en/blog/garden-sheds" },
};

describe("canonicalOf", () => {
  it("reads the head's canonical, absolute, without its fragment", () => {
    expect(canonicalOf(page(LOCALIZED), DELIVERED)).toBe(LOCALIZED);
    expect(canonicalOf(page("/en/blog/garden-sheds#top"), "https://acme.test/blog/garden-sheds")).toBe("https://acme.test/en/blog/garden-sheds");
    expect(canonicalOf(page(null, `<link rel="alternate canonical" href="${LOCALIZED}">`), DELIVERED)).toBe(LOCALIZED);
  });

  it("answers null without one, for an invalid or non-web one, for two that disagree, and for one in the body", () => {
    expect(canonicalOf(page(null), DELIVERED)).toBeNull();
    expect(canonicalOf(page("http://[bad"), DELIVERED)).toBeNull();
    expect(canonicalOf(page("javascript:alert(1)"), DELIVERED)).toBeNull();
    expect(canonicalOf(page(LOCALIZED, `<link rel="canonical" href="https://acme.test/other">`), DELIVERED)).toBeNull();
    expect(canonicalOf(page(LOCALIZED, `<link rel="canonical" href="${LOCALIZED}">`), DELIVERED)).toBe(LOCALIZED);
    expect(canonicalOf(`<html><head></head><body><link rel="canonical" href="${LOCALIZED}"></body></html>`, DELIVERED)).toBeNull();
    expect(canonicalOf("not html at all", DELIVERED)).toBeNull();
  });
});

describe("resolveLiveUrl", () => {
  it("follows permanent redirects to the page the site serves, whose canonical is itself", async () => {
    const s = site(MOVED, { [LOCALIZED]: page(LOCALIZED) });
    expect(await resolveLiveUrl(DELIVERED, s)).toEqual({ url: LOCALIZED, source: "redirect", httpStatus: 200 });
  });

  it("takes the canonical when it is on the same host and answers 200 itself", async () => {
    const canonical = "https://acme.test/en/blog/garden-sheds";
    const s = site({}, { [DELIVERED]: page(canonical) });
    expect(await resolveLiveUrl(DELIVERED, s)).toEqual({ url: canonical, source: "canonical", httpStatus: 200 });
    expect(s.asked).toEqual([`HEAD ${DELIVERED}`, `GET ${DELIVERED}`, `HEAD ${canonical}`]);
  });

  it("keeps the delivered address when the page is already where it says", async () => {
    const s = site({}, { [DELIVERED]: page(DELIVERED) });
    expect(await resolveLiveUrl(DELIVERED, s)).toEqual({ url: DELIVERED, source: "delivered", httpStatus: 200 });
    const noCanonical = site({}, { [DELIVERED]: page(null) });
    expect(await resolveLiveUrl(DELIVERED, noCanonical)).toEqual({ url: DELIVERED, source: "delivered", httpStatus: 200 });
  });

  it("ignores a canonical on another host, or one that redirects or is missing, and keeps the landing page", async () => {
    const offHost = site(MOVED, { [LOCALIZED]: page("https://bravo.test/garden-sheds") });
    expect(await resolveLiveUrl(DELIVERED, offHost)).toEqual({ url: LOCALIZED, source: "redirect", httpStatus: 200 });

    const apex = "https://acme.test/en/blog/garden-sheds";
    const otherSubdomain = site(MOVED, { [LOCALIZED]: page(apex) });
    expect((await resolveLiveUrl(DELIVERED, otherSubdomain)).url).toBe(LOCALIZED);

    const elsewhere = "https://www.acme.test/en/blog/sheds";
    const redirecting = site({ ...MOVED, [elsewhere]: { status: 301, location: LOCALIZED } }, { [LOCALIZED]: page(elsewhere) });
    expect((await resolveLiveUrl(DELIVERED, redirecting)).url).toBe(LOCALIZED);

    const missing = site({ ...MOVED, [elsewhere]: { status: 404, location: null } }, { [LOCALIZED]: page(elsewhere) });
    expect((await resolveLiveUrl(DELIVERED, missing)).url).toBe(LOCALIZED);
  });

  it("keeps the landing page when its HTML cannot be read", async () => {
    const s = site(MOVED, { [LOCALIZED]: new Error("socket hang up") });
    expect(await resolveLiveUrl(DELIVERED, s)).toEqual({ url: LOCALIZED, source: "redirect", httpStatus: 200 });
  });

  it("falls back to the delivered address when the page is unreachable, temporary, elsewhere or missing", async () => {
    const cases: Array<Record<string, HopAnswer | Error>> = [
      { [DELIVERED]: new Error("fetch failed") },
      { [DELIVERED]: { status: 503, location: null } },
      { [DELIVERED]: { status: 404, location: null } },
      { [DELIVERED]: { status: 302, location: LOCALIZED } },
      { [DELIVERED]: { status: 301, location: "https://bravo.test/garden-sheds" } },
    ];
    for (const hops of cases) {
      expect(await resolveLiveUrl(DELIVERED, site(hops))).toEqual({ url: DELIVERED, source: "delivered", httpStatus: null });
    }
    expect(await resolveLiveUrl("not a url", site({}))).toEqual({ url: "not a url", source: "delivered", httpStatus: null });
  });

  it("gives up within its budget and keeps the delivered address", async () => {
    const fetchHop: FetchHop = () => new Promise(() => undefined);
    const fetchPage: FetchPage = async () => ({ status: 200, html: null });
    expect(await resolveLiveUrl(DELIVERED, { fetchHop, fetchPage, budgetMs: 20 })).toEqual({ url: DELIVERED, source: "delivered", httpStatus: null });
  });
});
