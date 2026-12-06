/**
 * IndexNow: tells Bing (which also feeds Copilot and ChatGPT search),
 * Yandex, Naver, Seznam and the other participating engines that a page of
 * this site was published or changed, so they recrawl it now instead of on
 * their own schedule (docs/BLOG.md, "IndexNow").
 *
 * Only this deployment's own public pages are ever sent: never a customer's
 * site, never anything about an account. Free, no account: the "key" is a
 * value the site picks and proves it owns by serving it at `/<key>.txt`.
 *
 * On when `INDEXNOW_KEY` is set (AGENTS.md §12): a deployment-level switch,
 * read at build time too (next.config.ts serves the key file through a
 * rewrite), so a new key takes a redeploy. No `@/` imports: next.config.ts
 * imports this file.
 */

export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";

/** The protocol's own rule for a key: 8 to 128 of a-z, A-Z, 0-9 and "-". */
const KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/;

/** The protocol's limit per request. */
export const INDEXNOW_MAX_URLS = 10_000;

/** A slow endpoint must not hold a function open. */
const TIMEOUT_MS = 5_000;

/** The key, or null when unset or not a valid key (then IndexNow is off). */
export function indexNowKey(value: string | undefined = process.env.INDEXNOW_KEY): string | null {
  const key = value?.trim() ?? "";
  return KEY_PATTERN.test(key) ? key : null;
}

/** Where the key file is served: `/<key>.txt`, at the root as the protocol asks. */
export function indexNowKeyPath(key: string): string {
  return `/${key}.txt`;
}

/**
 * next.config.ts's rewrite from `/<key>.txt` to the route that answers the
 * key (app/api/indexnow/key/route.ts); none without a key.
 */
export function indexNowRewrites(
  value: string | undefined = process.env.INDEXNOW_KEY
): Array<{ source: string; destination: string }> {
  const key = indexNowKey(value);
  return key ? [{ source: indexNowKeyPath(key), destination: "/api/indexnow/key" }] : [];
}

/** A refused submission, with the status the failure classifier reads. */
export class IndexNowError extends Error {
  constructor(
    message: string,
    readonly status: number | null
  ) {
    super(message);
    this.name = "IndexNowError";
  }
}

export interface IndexNowSubmission {
  /** This site's origin, "https://example.com". */
  siteUrl: string;
  key: string;
  /** Absolute URLs on that origin's host. */
  urls: readonly string[];
}

/**
 * One POST to the shared endpoint. Resolves with the status on 200 or 202
 * (202: accepted, the key is being checked); throws an IndexNowError
 * otherwise (400 bad request, 403 key not found at keyLocation, 422 URLs
 * not on the host, 429 too many requests) or on a network error.
 */
export async function submitIndexNow(
  { siteUrl, key, urls }: IndexNowSubmission,
  fetchImpl: typeof fetch = fetch
): Promise<number> {
  const origin = siteUrl.replace(/\/+$/, "");
  const body = {
    host: new URL(origin).host,
    key,
    keyLocation: `${origin}${indexNowKeyPath(key)}`,
    urlList: urls.slice(0, INDEXNOW_MAX_URLS),
  };
  let response: Response;
  try {
    response = await fetchImpl(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new IndexNowError(`IndexNow request failed: ${(error as Error).message}`, null);
  }
  if (response.status === 200 || response.status === 202) return response.status;
  const detail = (await response.text().catch(() => "")).slice(0, 300);
  throw new IndexNowError(`IndexNow answered ${response.status}${detail ? `: ${detail}` : ""}`, response.status);
}
