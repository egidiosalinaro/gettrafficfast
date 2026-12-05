import { describe, expect, it } from "vitest";
import { articleUrlMatcher, isLocaleSegment, normalizeUrl, splitLocale } from "@/lib/analytics/url";

describe("normalizeUrl", () => {
  it("ignores scheme, www, trailing slash, query string and fragment", () => {
    const key = normalizeUrl("https://acme.test/blog/garden-sheds");
    expect(key).toBe("acme.test/blog/garden-sheds");
    for (const variant of [
      "http://acme.test/blog/garden-sheds",
      "https://www.acme.test/blog/garden-sheds/",
      "https://acme.test/blog/garden-sheds?utm_source=x",
      "https://acme.test/blog/garden-sheds#faq",
      "https://ACME.test:443/Blog/Garden-Sheds/?a=1#b",
    ]) {
      expect(normalizeUrl(variant), variant).toBe(key);
    }
  });

  it("strips query and fragment from a string that is not a full URL", () => {
    expect(normalizeUrl("acme.test/blog/x/?a=1#b")).toBe("acme.test/blog/x");
  });
});

describe("locale segments", () => {
  it("knows a language, with or without a region", () => {
    for (const segment of ["en", "it", "pt-br", "en_US", "zh-hans"]) expect(isLocaleSegment(segment), segment).toBe(true);
    for (const segment of ["go", "qa", "blog", "xx", "e", "english"]) expect(isLocaleSegment(segment), segment).toBe(false);
  });

  it("splits the locale off the path, never off a bare locale home", () => {
    expect(splitLocale("acme.test/en/blog/x")).toEqual({ locale: "en", unlocalized: "acme.test/blog/x" });
    expect(splitLocale("acme.test/blog/x")).toEqual({ locale: null, unlocalized: "acme.test/blog/x" });
    expect(splitLocale("acme.test/en")).toEqual({ locale: null, unlocalized: "acme.test/en" });
    expect(splitLocale("acme.test")).toEqual({ locale: null, unlocalized: "acme.test" });
  });
});

describe("articleUrlMatcher", () => {
  it("matches the current address and every alias to one article", () => {
    const match = articleUrlMatcher([
      { id: "a1", publishedUrl: "https://acme.test/en/blog/garden-sheds", aliases: ["https://acme.test/blog/garden-sheds"] },
    ]);
    expect(match("https://acme.test/en/blog/garden-sheds/")).toBe("a1");
    expect(match("https://www.acme.test/blog/garden-sheds?ref=x")).toBe("a1");
    expect(match("https://acme.test/blog/other")).toBeNull();
  });

  it("falls back across a locale prefix both ways, on the same host, with no alias at all", () => {
    const after = articleUrlMatcher([{ id: "a1", publishedUrl: "https://acme.test/en/blog/garden-sheds" }]);
    expect(after("https://acme.test/blog/garden-sheds")).toBe("a1");
    const before = articleUrlMatcher([{ id: "a1", publishedUrl: "https://acme.test/blog/garden-sheds" }]);
    expect(before("https://acme.test/en/blog/garden-sheds")).toBe("a1");
    // Another host is another site.
    expect(before("https://bravo.test/en/blog/garden-sheds")).toBeNull();
  });

  it("never matches one locale to another: a translation is a different page", () => {
    const match = articleUrlMatcher([{ id: "a1", publishedUrl: "https://acme.test/en/blog/garden-sheds" }]);
    expect(match("https://acme.test/it/blog/garden-sheds")).toBeNull();
  });

  it("prefers an exact address to the locale fallback", () => {
    const match = articleUrlMatcher([
      { id: "en", publishedUrl: "https://acme.test/en/blog/x" },
      { id: "plain", publishedUrl: "https://acme.test/blog/x" },
    ]);
    expect(match("https://acme.test/blog/x")).toBe("plain");
    expect(match("https://acme.test/en/blog/x")).toBe("en");
  });

  it("matches nobody when the fallback finds two articles", () => {
    const match = articleUrlMatcher([
      { id: "en", publishedUrl: "https://acme.test/en/blog/x" },
      { id: "it", publishedUrl: "https://acme.test/it/blog/x" },
    ]);
    expect(match("https://acme.test/blog/x")).toBeNull();
  });

  it("lets a current address win over another article's old one, and drops an alias two articles share", () => {
    const match = articleUrlMatcher([
      { id: "new-owner", publishedUrl: "https://acme.test/blog/x" },
      { id: "moved", publishedUrl: "https://acme.test/blog/x-2", aliases: ["https://acme.test/blog/x", "https://acme.test/old"] },
      { id: "other", publishedUrl: "https://acme.test/blog/y", aliases: ["https://acme.test/old"] },
    ]);
    expect(match("https://acme.test/blog/x")).toBe("new-owner");
    expect(match("https://acme.test/old")).toBeNull();
  });
});
