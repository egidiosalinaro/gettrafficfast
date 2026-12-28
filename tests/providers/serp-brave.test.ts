import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BraveSearchProvider,
  braveErrorMessage,
  braveFreshness,
  parseBraveResponse,
  type BraveResponse,
} from "@/lib/providers/serp/brave";
import { SerpProviderError } from "@/lib/providers/serp/types";
import { classifyError } from "@/lib/providers/failure";
import { DEFAULT_SCOPES, REDDIT_ARCHIVE_DAYS, WebSearchDiscoveryProvider } from "@/lib/providers/discovery/web-search";
import { DiscoveryProviderError } from "@/lib/providers/discovery/types";

/** Brave's Web Search API behind the SERP boundary. Every site and query here is fictional. */

const NOW = new Date("2026-12-28T10:00:00Z");

const PAYLOAD: BraveResponse = {
  type: "search",
  web: {
    results: [
      {
        title: "Guida ai codici sconto &amp; coupon",
        url: "https://www.example-shop.test/it/blog/codici",
        description: "Come creare <strong>codici</strong> sconto.",
        page_age: "2026-06-06T00:00:00",
        age: "June 6, 2026",
      },
      { title: "", url: "https://no-title.test/" },
      { title: "Senza link" },
      { title: "Un thread : r/ecommerce", url: "https://www.reddit.com/r/ecommerce/comments/1abc2d/x/", description: "s", age: "4 mesi fa" },
    ],
  },
};

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("braveFreshness", () => {
  it("uses Brave's named windows up to a month, never narrower than asked", () => {
    expect(braveFreshness(0.5, NOW)).toBe("pd");
    expect(braveFreshness(1, NOW)).toBe("pd");
    expect(braveFreshness(2, NOW)).toBe("pw");
    expect(braveFreshness(7, NOW)).toBe("pw");
    expect(braveFreshness(8, NOW)).toBe("pm");
    expect(braveFreshness(31, NOW)).toBe("pm");
  });

  it("asks for an explicit range beyond a month: Reddit's archive window is six months, not a year", () => {
    expect(braveFreshness(REDDIT_ARCHIVE_DAYS, NOW)).toMatch(/^\d{4}-\d{2}-\d{2}to2026-12-28$/);
    const from = new Date(NOW.getTime());
    from.setUTCDate(from.getUTCDate() - REDDIT_ARCHIVE_DAYS);
    expect(braveFreshness(REDDIT_ARCHIVE_DAYS, NOW)).toBe(`${from.toISOString().slice(0, 10)}to2026-12-28`);
    expect(braveFreshness(400, NOW)).toBe("2025-11-23to2026-12-28");
    expect(braveFreshness(45.2, NOW)).toBe("2026-11-12to2026-12-28");
  });
});

describe("parseBraveResponse", () => {
  it("maps results in Brave's order, decodes text and drops incomplete rows", () => {
    const data = parseBraveResponse("codici sconto", PAYLOAD, NOW);
    expect(data.results.map((r) => [r.position, r.domain])).toEqual([
      [1, "example-shop.test"],
      [4, "reddit.com"],
    ]);
    expect(data.results[0].title).toBe("Guida ai codici sconto & coupon");
    expect(data.results[0].snippet).toBe("Come creare codici sconto.");
    expect(data.raw).toBe(PAYLOAD);
  });

  it("returns People also ask and related searches empty: Brave has neither", () => {
    const data = parseBraveResponse("codici sconto", PAYLOAD, NOW);
    expect(data.peopleAlsoAsk).toEqual([]);
    expect(data.relatedSearches).toEqual([]);
    expect(parseBraveResponse("k", {}, NOW)).toEqual({ keyword: "k", results: [], peopleAlsoAsk: [], relatedSearches: [], raw: {} });
  });

  it("dates a result from page_age, else from the printed age, else not at all", () => {
    const data = parseBraveResponse("k", PAYLOAD, NOW);
    expect(data.results[0]).toMatchObject({ publishedAt: "2026-06-06T00:00:00.000Z", publishedAtPrecision: "day" });
    expect(data.results[1]).toMatchObject({ publishedAt: "2026-08-28T10:00:00.000Z", publishedAtPrecision: "month" });
    const undated = parseBraveResponse("k", { web: { results: [{ title: "T", url: "https://a.test/", page_age: "not a date" }] } }, NOW);
    expect(undated.results[0]).toMatchObject({ publishedAt: null, publishedAtPrecision: null });
  });
});

describe("BraveSearchProvider", () => {
  it("refuses to exist without a key", () => {
    expect(() => new BraveSearchProvider("")).toThrow(SerpProviderError);
  });

  it("GETs the web search with the token header and the mapped query, locale and count", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, PAYLOAD));
    vi.stubGlobal("fetch", fetchMock);
    const data = await new BraveSearchProvider("test-key").search({ keyword: "codici sconto", language: "it", maxResults: 25 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://api.search.brave.com/res/v1/web/search");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>)["X-Subscription-Token"]).toBe("test-key");
    expect(Object.fromEntries(parsed.searchParams)).toMatchObject({
      q: "codici sconto",
      country: "IT",
      search_lang: "it",
      ui_lang: "it-IT",
      count: "10",
    });
    expect(parsed.searchParams.has("freshness")).toBe(false);
    expect(data.results).toHaveLength(2);
  });

  it("falls back to English for a language it has no locale for, and sends freshness for a window", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal("fetch", fetchMock);
    await new BraveSearchProvider("test-key").search({ keyword: "q site:reddit.com", language: "pt", maxResults: 5, maxAgeDays: 7 });
    const params = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]).searchParams;
    expect(params.get("country")).toBe("US");
    expect(params.get("search_lang")).toBe("en");
    expect(params.get("count")).toBe("5");
    expect(params.get("freshness")).toBe("pw");
  });

  it("throws a SerpProviderError with the status on an HTTP error, read as transient", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(503, "upstream down")));
    const err = await new BraveSearchProvider("k").search({ keyword: "q", language: "en" }).catch((e) => e);
    expect(err).toBeInstanceOf(SerpProviderError);
    expect(err.provider).toBe("brave");
    expect(err.status).toBe(503);
    expect(classifyError(err)).toBe("transient");
  });

  it("reads a 402 as the account that cannot pay", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(402, { error: { code: "PAYMENT_REQUIRED", detail: "Payment required." } })));
    const err = await new BraveSearchProvider("k").search({ keyword: "q", language: "en" }).catch((e) => e);
    expect(err.status).toBe(402);
    expect(classifyError(err)).toBe("billing");
  });

  it("reads a 429 as a rate limit, after one short wait and one more try", async () => {
    const limited = () =>
      jsonResponse(
        429,
        { error: { code: "RATE_LIMITED", detail: "Request rate limit exceeded for plan.", meta: { quota_limit: 2000, quota_current: 12 } } },
        { "X-RateLimit-Reset": "1, 1419704", "X-RateLimit-Remaining": "0, 1988" }
      );
    const fetchMock = vi.fn(async () => limited());
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn(async () => {});
    const err = await new BraveSearchProvider("k", sleep).search({ keyword: "q", language: "en" }).catch((e) => e);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000, undefined);
    expect(err.status).toBe(429);
    expect(classifyError(err)).toBe("rate_limit");
  });

  it("answers from the retry when the per-second window reopens", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { code: "RATE_LIMITED" } }, { "X-RateLimit-Reset": "1, 100", "X-RateLimit-Remaining": "0, 50" }))
      .mockResolvedValueOnce(jsonResponse(200, PAYLOAD));
    vi.stubGlobal("fetch", fetchMock);
    const data = await new BraveSearchProvider("k", async () => {}).search({ keyword: "q", language: "en" });
    expect(data.results).toHaveLength(2);
  });

  it("does not wait when the month is spent, and reads it as a used-up quota", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        429,
        { error: { code: "RATE_LIMITED", detail: "Request rate limit exceeded for plan.", meta: { quota_limit: 2000, quota_current: 2000 } } },
        { "X-RateLimit-Reset": "1, 86400", "X-RateLimit-Remaining": "0, 0" }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn(async () => {});
    const err = await new BraveSearchProvider("k", sleep).search({ keyword: "q", language: "en" }).catch((e) => e);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(classifyError(err)).toBe("quota");
  });

  it("reads an invalid token (Brave's 422) as a refused key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(422, { error: { code: "SUBSCRIPTION_TOKEN_INVALID", detail: "The provided subscription token is invalid." } }))
    );
    const err = await new BraveSearchProvider("k").search({ keyword: "q", language: "en" }).catch((e) => e);
    expect(classifyError(err)).toBe("auth");
  });
});

describe("braveErrorMessage", () => {
  it("names the status and Brave's code, and survives a body that is not JSON", () => {
    expect(braveErrorMessage(500, "<html>oops</html>")).toBe("Brave search failed (500): <html>oops</html>");
    expect(braveErrorMessage(429, JSON.stringify({ error: { code: "QUOTA_LIMITED" } }))).toContain("(429 QUOTA_LIMITED)");
  });
});

describe("web-search discovery on Brave", () => {
  it("asks Brave for Reddit's archive window and finds threads with no People also ask", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return jsonResponse(200, url.includes("reddit.com") ? PAYLOAD : {});
      })
    );
    const found = await new WebSearchDiscoveryProvider(new BraveSearchProvider("k")).search({ query: "codici sconto", language: "it" });
    expect(urls).toHaveLength(DEFAULT_SCOPES.length);
    const reddit = new URL(urls.find((u) => decodeURIComponent(u).includes("site:reddit.com"))!);
    expect(reddit.searchParams.get("freshness")).toMatch(/^\d{4}-\d{2}-\d{2}to\d{4}-\d{2}-\d{2}$/);
    for (const url of urls.filter((u) => !decodeURIComponent(u).includes("site:reddit.com"))) {
      expect(new URL(url).searchParams.has("freshness")).toBe(false);
    }
    expect(found.map((d) => d.surface)).toContain("reddit");
  });

  it("stops the run on Brave's 429, as with any SERP vendor", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(429, { error: { code: "RATE_LIMITED" } })));
    const err = await new WebSearchDiscoveryProvider(new BraveSearchProvider("k")).search({ query: "q", language: "en" }).catch((e) => e);
    expect(err).toBeInstanceOf(DiscoveryProviderError);
    expect(err.cause).toBeInstanceOf(SerpProviderError);
    expect(err.cause.provider).toBe("brave");
    expect(classifyError(err)).toBe("rate_limit");
  });
});
