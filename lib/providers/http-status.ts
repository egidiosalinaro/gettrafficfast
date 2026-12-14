import { safeFetch } from "@/lib/providers/safe-fetch";
import { SITE_URL } from "@/lib/site";

/**
 * One HTTP answer for one address, redirects NOT followed: the status and
 * where a redirect points. The redirect follower (lib/lifecycle/url-check.ts)
 * walks the hops itself, so it can tell a 301 from a 302 and stop at a
 * different domain.
 *
 * Through `safeFetch` (docs/INTEGRATIONS.md "Network safety"), because a
 * published URL is an address the customer's site chose: public addresses
 * only, a short deadline, a small body. HEAD first; a HEAD answered with an
 * error (some servers refuse HEAD, or answer it 404 or 405 wrongly) is asked
 * again with GET, so a "not found" is never recorded on HEAD's word alone.
 * Free: a request to the customer's own site.
 */

export const HOP_TIMEOUT_MS = 8_000;
/** A GET is only read for its status; a page bigger than this fails as an error, asked again another day. */
const MAX_BYTES = 5 * 1024 * 1024;
export const URL_CHECK_USER_AGENT = `Mozilla/5.0 (compatible; GetTrafficFast-LinkCheck/1.0; +${SITE_URL})`;

export interface HopAnswer {
  status: number;
  /** The Location header, as sent (relative or absolute); null without one. */
  location: string | null;
}

/** Asks one address once. Throws on a network failure, a timeout or a refused address. */
export type FetchHop = (url: string) => Promise<HopAnswer>;

async function ask(url: string, method: "HEAD" | "GET"): Promise<HopAnswer> {
  const response = await safeFetch(
    url,
    {
      method,
      redirect: "manual",
      headers: { "User-Agent": URL_CHECK_USER_AGENT, Accept: "text/html,application/xhtml+xml" },
    },
    { timeoutMs: HOP_TIMEOUT_MS, maxBytes: MAX_BYTES, maxRedirects: 0 }
  );
  // The body is never read: release it.
  await response.body?.cancel().catch(() => undefined);
  return { status: response.status, location: response.headers.get("location") };
}

export const fetchHop: FetchHop = async (url) => {
  const head = await ask(url, "HEAD");
  if (head.status < 400) return head;
  return ask(url, "GET");
};

export interface PageAnswer {
  status: number;
  /** The body of a 2xx HTML answer; null for anything else. */
  html: string | null;
}

/** Reads one page's HTML, redirects NOT followed. Throws on a network failure, a timeout or a refused address. */
export type FetchPage = (url: string) => Promise<PageAnswer>;

export const fetchPage: FetchPage = async (url) => {
  const response = await safeFetch(
    url,
    {
      method: "GET",
      redirect: "manual",
      headers: { "User-Agent": URL_CHECK_USER_AGENT, Accept: "text/html,application/xhtml+xml" },
    },
    { timeoutMs: HOP_TIMEOUT_MS, maxBytes: MAX_BYTES, maxRedirects: 0 }
  );
  const type = response.headers.get("content-type") ?? "";
  if (response.status < 200 || response.status >= 300 || !/html/i.test(type)) {
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status, html: null };
  }
  return { status: response.status, html: await response.text() };
};
