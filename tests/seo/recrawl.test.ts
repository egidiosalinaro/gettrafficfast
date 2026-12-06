import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveRobots } from "next/dist/build/webpack/loaders/metadata/resolve-route-data";
import {
  RECRAWL_BATCH_MAX,
  RECRAWL_INTERVAL_MS,
  recrawlKeyFilePath,
  requestRecrawl,
  resetRecrawlMemory,
} from "@/lib/seo/recrawl";
import robots from "@/app/robots";
import { GET as keyFile } from "@/app/api/indexnow/key/route";
import { POST as staticPages } from "@/app/api/indexnow/route";
import { publicPageUrls } from "@/lib/seo/sitemap";

/**
 * Recrawl requests (IndexNow) for this site's own pages: off without a key,
 * bounded (this host only, a capped batch, each URL once an hour), never
 * thrown; the key file and robots.txt; the fixed pages' route after a
 * deploy. Fictional key; fetch is mocked, nothing leaves the test.
 */

const KEY = "fictional-indexnow-key-0001";
const SITE = "https://gettrafficfa.st";

const ok = () => vi.fn(async () => new Response("", { status: 200 }));
const sentUrls = (fetchMock: ReturnType<typeof vi.fn>, call = 0) =>
  JSON.parse(String((fetchMock.mock.calls[call] as unknown as [string, RequestInit])[1].body)).urlList as string[];

beforeEach(() => {
  resetRecrawlMemory();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("requestRecrawl", () => {
  it("is off without a key, and calls nothing", async () => {
    const fetchMock = ok();
    expect(await requestRecrawl([`${SITE}/about`], { surface: "test", key: null, fetch: fetchMock })).toEqual({ status: "off" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends only this site's URLs, each once", async () => {
    const fetchMock = ok();
    const outcome = await requestRecrawl(
      [`${SITE}/about`, `${SITE}/about`, "https://elsewhere.example/page", "not a url", `${SITE}/pricing`],
      { surface: "test", key: KEY, siteUrl: SITE, fetch: fetchMock }
    );
    expect(outcome).toEqual({ status: "sent", urls: [`${SITE}/about`, `${SITE}/pricing`], httpStatus: 200 });
    expect(sentUrls(fetchMock)).toEqual([`${SITE}/about`, `${SITE}/pricing`]);
  });

  it("sends a URL at most once an hour", async () => {
    const fetchMock = ok();
    const now = Date.UTC(2026, 11, 6, 10);
    const options = { surface: "test", key: KEY, siteUrl: SITE, fetch: fetchMock };
    await requestRecrawl([`${SITE}/blog/a-post`], { ...options, now });
    expect(await requestRecrawl([`${SITE}/blog/a-post`], { ...options, now: now + 59 * 60_000 })).toEqual({ status: "nothing_to_send" });
    await requestRecrawl([`${SITE}/blog/a-post`], { ...options, now: now + RECRAWL_INTERVAL_MS });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caps one request at the batch size", async () => {
    const fetchMock = ok();
    const urls = Array.from({ length: RECRAWL_BATCH_MAX + 20 }, (_, i) => `${SITE}/blog/post-${i}`);
    await requestRecrawl(urls, { surface: "test", key: KEY, siteUrl: SITE, fetch: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentUrls(fetchMock)).toHaveLength(RECRAWL_BATCH_MAX);
  });

  it("never throws: a refusal is reported to the operator and returned", async () => {
    const onFailure = vi.fn();
    const refused = vi.fn(async () => new Response("", { status: 429 }));
    const outcome = await requestRecrawl([`${SITE}/about`], { surface: "test", key: KEY, siteUrl: SITE, fetch: refused, onFailure });
    expect(outcome).toMatchObject({ status: "failed", urls: [`${SITE}/about`] });
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect((onFailure.mock.calls[0][0] as { status: number }).status).toBe(429);

    const throwingAlert = vi.fn(() => {
      throw new Error("alert down");
    });
    resetRecrawlMemory();
    await expect(
      requestRecrawl([`${SITE}/about`], { surface: "test", key: KEY, siteUrl: SITE, fetch: refused, onFailure: throwingAlert })
    ).resolves.toMatchObject({ status: "failed" });
  });
});

describe("the key file", () => {
  it("answers the key as plain text at the rewritten path, and 404 without one", async () => {
    vi.stubEnv("INDEXNOW_KEY", KEY);
    const response = keyFile();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toBe(KEY);
    expect(recrawlKeyFilePath()).toBe(`/${KEY}.txt`);

    vi.stubEnv("INDEXNOW_KEY", "");
    expect(keyFile().status).toBe(404);
    expect(recrawlKeyFilePath()).toBeNull();
  });
});

describe("robots.txt and the key file", () => {
  it("allows /<key>.txt in every user-agent group when the key is set", () => {
    vi.stubEnv("INDEXNOW_KEY", KEY);
    const blocks = resolveRobots(robots()).trim().split("\n\n").filter((block) => block.includes("User-Agent"));
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    for (const block of blocks) {
      expect(block).toContain(`Allow: /${KEY}.txt\n`);
      expect(block).toContain("Disallow: /\n");
    }
  });

  it("names no key file without the key", () => {
    vi.stubEnv("INDEXNOW_KEY", "");
    expect(resolveRobots(robots())).not.toContain("indexnow");
    expect(resolveRobots(robots()).match(/Allow: \/[^\n]*\.txt\n/g)?.every((line) => line === "Allow: /llms.txt\n")).toBe(true);
  });
});

describe("POST /api/indexnow, the fixed pages after a deploy", () => {
  const call = (auth?: string) =>
    staticPages(new Request("https://gettrafficfa.st/api/indexnow", { method: "POST", headers: auth ? { authorization: auth } : {} }) as never);

  it("refuses a caller without CRON_SECRET", async () => {
    vi.stubEnv("CRON_SECRET", "fictional-cron-secret");
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
  });

  it("sends the sitemap's fixed pages, /about included, and no post", async () => {
    vi.stubEnv("CRON_SECRET", "fictional-cron-secret");
    vi.stubEnv("INDEXNOW_KEY", KEY);
    const fetchMock = ok();
    vi.stubGlobal("fetch", fetchMock);
    const response = await call("Bearer fictional-cron-secret");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "sent" });
    const urls = sentUrls(fetchMock);
    expect(urls).toEqual(publicPageUrls(SITE));
    expect(urls).toEqual(expect.arrayContaining([`${SITE}`, `${SITE}/pricing`, `${SITE}/about`, `${SITE}/docs`]));
    expect(urls.some((url) => url.includes("/blog/"))).toBe(false);
  });

  it("answers off without a key", async () => {
    vi.stubEnv("CRON_SECRET", "fictional-cron-secret");
    vi.stubEnv("INDEXNOW_KEY", "");
    expect(await (await call("Bearer fictional-cron-secret")).json()).toEqual({ status: "off" });
  });
});
