import { after } from "next/server";
import { indexNowKey, indexNowKeyPath, submitIndexNow } from "@/lib/providers/indexnow";
import { reportProviderError } from "@/lib/alerts/provider-failure";
import { SITE_URL } from "@/lib/site";

/**
 * Asks the search engines to recrawl pages of this site that were just
 * published or changed (the provider is lib/providers/indexnow.ts;
 * docs/BLOG.md, "IndexNow"). Two callers: the blog receiver, for the post
 * it stored, and POST /api/indexnow, for the fixed public pages after a
 * deploy.
 *
 * Bounded: one request per call, at most RECRAWL_BATCH_MAX URLs, only URLs
 * on this site's host, and each URL at most once an hour (per server
 * instance: a retried or quickly redelivered post is not sent again).
 * Never throws: a refusal is reported to the operator and the caller goes
 * on; a delivery never fails because of it.
 */

export const RECRAWL_BATCH_MAX = 100;
export const RECRAWL_INTERVAL_MS = 60 * 60 * 1000;

/** URL → when it was last sent, on this server instance. */
const lastSent = new Map<string, number>();

/** For tests: forget what was sent. */
export function resetRecrawlMemory(): void {
  lastSent.clear();
}

/** The key file's path (`/<key>.txt`) for robots.txt, or null when recrawl requests are off. */
export function recrawlKeyFilePath(value?: string): string | null {
  const key = indexNowKey(value ?? process.env.INDEXNOW_KEY);
  return key ? indexNowKeyPath(key) : null;
}

export type RecrawlOutcome =
  | { status: "off" }
  | { status: "nothing_to_send" }
  | { status: "sent"; urls: string[]; httpStatus: number }
  | { status: "failed"; urls: string[]; error: string };

export interface RecrawlOptions {
  /** Where the request came from, for the operator alert. */
  surface: string;
  fetch?: typeof fetch;
  now?: number;
  /** Defaults to INDEXNOW_KEY. */
  key?: string | null;
  siteUrl?: string;
  /** Defaults to reportProviderError with no database client. */
  onFailure?: (error: unknown) => Promise<unknown> | unknown;
}

function sameHost(url: string, host: string): boolean {
  try {
    return new URL(url).host === host;
  } catch {
    return false;
  }
}

/** The URLs worth sending now: on this host, distinct, not sent within the hour, capped. */
export function urlsToSend(urls: readonly string[], host: string, now: number): string[] {
  const out: string[] = [];
  for (const url of new Set(urls)) {
    if (out.length >= RECRAWL_BATCH_MAX) break;
    if (!sameHost(url, host)) continue;
    const sent = lastSent.get(url);
    if (sent !== undefined && now - sent < RECRAWL_INTERVAL_MS) continue;
    out.push(url);
  }
  return out;
}

function prune(now: number): void {
  for (const [url, at] of lastSent) if (now - at >= RECRAWL_INTERVAL_MS) lastSent.delete(url);
}

export async function requestRecrawl(urls: readonly string[], options: RecrawlOptions): Promise<RecrawlOutcome> {
  try {
    const key = options.key === undefined ? indexNowKey() : options.key;
    if (!key) return { status: "off" };
    const siteUrl = (options.siteUrl ?? SITE_URL).replace(/\/+$/, "");
    const now = options.now ?? Date.now();
    prune(now);
    const batch = urlsToSend(urls, new URL(siteUrl).host, now);
    if (batch.length === 0) return { status: "nothing_to_send" };
    // Marked before the call, kept on failure: a failing endpoint is asked
    // at most once an hour per URL, like a working one.
    for (const url of batch) lastSent.set(url, now);
    try {
      const httpStatus = await submitIndexNow({ siteUrl, key, urls: batch }, options.fetch);
      return { status: "sent", urls: batch, httpStatus };
    } catch (error) {
      console.error(`recrawl (${options.surface}): ${(error as Error).message}`);
      try {
        await (options.onFailure ?? ((err: unknown) =>
          reportProviderError(null, err, { provider: "indexnow", surface: options.surface })))(error);
      } catch {
        // The alert is best effort; the caller goes on either way.
      }
      return { status: "failed", urls: batch, error: (error as Error).message };
    }
  } catch (error) {
    console.error(`recrawl (${options.surface}): unexpected`, (error as Error).message);
    return { status: "failed", urls: [], error: (error as Error).message };
  }
}

/**
 * The receiver's call: after the response is sent, so the delivery is
 * answered at once. Outside a request (a script, a test without one) it
 * runs detached instead. Never throws.
 */
export function recrawlAfterResponse(urls: readonly string[], options: RecrawlOptions): void {
  const task = () => requestRecrawl(urls, options);
  try {
    after(task);
  } catch {
    void task();
  }
}
