import { describe, expect, it, vi } from "vitest";
import {
  INDEXNOW_ENDPOINT,
  IndexNowError,
  indexNowKey,
  indexNowKeyPath,
  indexNowRewrites,
  submitIndexNow,
} from "@/lib/providers/indexnow";

/** The IndexNow boundary: the key's format, the key file's rewrite, one POST. Fictional key and site. */

const KEY = "fictional-indexnow-key-0001";

describe("the IndexNow key", () => {
  it("is on only with a key the protocol accepts", () => {
    expect(indexNowKey(KEY)).toBe(KEY);
    expect(indexNowKey(`  ${KEY}\n`)).toBe(KEY);
    expect(indexNowKey(undefined)).toBeNull();
    expect(indexNowKey("")).toBeNull();
    expect(indexNowKey("short")).toBeNull();
    expect(indexNowKey("has/slash-and-more")).toBeNull();
    expect(indexNowKey("x".repeat(129))).toBeNull();
  });

  it("is served from the root as /<key>.txt through a rewrite, and only when set", () => {
    expect(indexNowKeyPath(KEY)).toBe(`/${KEY}.txt`);
    expect(indexNowRewrites(KEY)).toEqual([{ source: `/${KEY}.txt`, destination: "/api/indexnow/key" }]);
    expect(indexNowRewrites(undefined)).toEqual([]);
    expect(indexNowRewrites("bad key!")).toEqual([]);
  });
});

describe("submitIndexNow", () => {
  it("posts JSON with the host, the key, the key's location and the URLs", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    const status = await submitIndexNow(
      { siteUrl: "https://example.test/", key: KEY, urls: ["https://example.test/about"] },
      fetchMock as unknown as typeof fetch
    );
    expect(status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(INDEXNOW_ENDPOINT);
    expect(url).toBe("https://api.indexnow.org/indexnow");
    expect(new Headers(init.headers).get("content-type")).toContain("application/json");
    expect(JSON.parse(String(init.body))).toEqual({
      host: "example.test",
      key: KEY,
      keyLocation: `https://example.test/${KEY}.txt`,
      urlList: ["https://example.test/about"],
    });
  });

  it("takes 202 (key being checked) as accepted", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 202 }));
    await expect(
      submitIndexNow({ siteUrl: "https://example.test", key: KEY, urls: ["https://example.test/"] }, fetchMock as never)
    ).resolves.toBe(202);
  });

  it("throws an error carrying the status on a refusal, and on a network error", async () => {
    const refused = vi.fn(async () => new Response("Key not valid", { status: 403 }));
    const error = await submitIndexNow({ siteUrl: "https://example.test", key: KEY, urls: ["https://example.test/"] }, refused as never).catch(
      (err: unknown) => err
    );
    expect(error).toBeInstanceOf(IndexNowError);
    expect((error as IndexNowError).status).toBe(403);
    expect((error as Error).message).toContain("Key not valid");

    const down = vi.fn(async () => {
      throw new Error("connection reset");
    });
    const network = await submitIndexNow({ siteUrl: "https://example.test", key: KEY, urls: ["https://example.test/"] }, down as never).catch(
      (err: unknown) => err
    );
    expect((network as IndexNowError).status).toBeNull();
  });
});
