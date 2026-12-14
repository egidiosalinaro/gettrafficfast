import { parse } from "node-html-parser";
import {
  fetchHop as defaultFetchHop,
  fetchPage as defaultFetchPage,
  type FetchHop,
  type FetchPage,
} from "@/lib/providers/http-status";
import { traceUrl } from "./url-check";

/**
 * The address an article is live at, as the site itself states it
 * (docs/ANALYTICS.md "Moved pages: URL aliases and redirects", "At publish").
 *
 * A destination answers a delivery with the address it published at, but a
 * site can serve the page somewhere else: an i18n prefix (`/blog/x` answers
 * 308 to `/en/blog/x`), a `www.` redirect, a canonical tag. Google indexes
 * the canonical, so that is the address the index check, Search Console
 * attribution and internal links have to use.
 *
 * Right after a delivery:
 * 1. walk the redirects (`traceUrl`: 301/308 only, same registrable domain,
 *    at most MAX_HOPS, ending on a 200);
 * 2. read the landing page's `<link rel="canonical">` in its head;
 * 3. take the canonical only when it is on the landing page's own host and
 *    answers 200 itself, with no redirect.
 *
 * Anything else falls back, never forward: an unreachable page, a temporary
 * or cross-site redirect, a 404 keep the delivered address (what was stored
 * before this existed); an off-host, invalid, conflicting or broken canonical
 * keeps the redirect's landing address. Free (requests to the customer's own
 * site through `safeFetch`), bounded (RESOLVE_BUDGET_MS for the whole
 * resolution), never throws.
 */

export const RESOLVE_BUDGET_MS = 20_000;

/** Where the stored address came from: as delivered, after the redirects, or the page's canonical. */
export type LiveUrlSource = "delivered" | "redirect" | "canonical";

export interface ResolvedLiveUrl {
  url: string;
  source: LiveUrlSource;
  /** The status the address answered; null when it could not be confirmed. */
  httpStatus: number | null;
}

/** The address `<link rel="canonical">` in the page's head points to, absolute; null when none, invalid or conflicting. */
export function canonicalOf(html: string, pageUrl: string): string | null {
  let head;
  try {
    head = parse(html).querySelector("head");
  } catch {
    return null;
  }
  if (!head) return null;
  const found = new Set<string>();
  for (const link of head.querySelectorAll("link")) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("canonical")) continue;
    const href = link.getAttribute("href")?.trim();
    if (!href) continue;
    try {
      const url = new URL(href, pageUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      url.hash = "";
      found.add(url.toString());
    } catch {
      return null;
    }
  }
  // Two different canonicals: search engines ignore both, so does this.
  return found.size === 1 ? [...found][0] : null;
}

const sameAddress = (a: string, b: string): boolean => {
  try {
    return new URL(a).toString() === new URL(b).toString();
  } catch {
    return a === b;
  }
};

async function resolve(delivered: string, fetchHop: FetchHop, fetchPage: FetchPage): Promise<ResolvedLiveUrl> {
  const trace = await traceUrl(delivered, fetchHop);
  if ((trace.result !== "ok" && trace.result !== "moved") || (trace.result === "moved" && !trace.redirectTo)) {
    return { url: delivered, source: "delivered", httpStatus: null };
  }
  const landing: ResolvedLiveUrl =
    trace.result === "moved" && trace.redirectTo
      ? { url: trace.redirectTo, source: "redirect", httpStatus: trace.httpStatus }
      : { url: delivered, source: "delivered", httpStatus: trace.httpStatus };

  let html: string | null;
  try {
    html = (await fetchPage(landing.url)).html;
  } catch {
    return landing;
  }
  const canonical = html ? canonicalOf(html, landing.url) : null;
  if (!canonical || sameAddress(canonical, landing.url)) return landing;
  if (new URL(canonical).host.toLowerCase() !== new URL(landing.url).host.toLowerCase()) return landing;
  const check = await traceUrl(canonical, fetchHop);
  if (check.result !== "ok") return landing;
  return { url: canonical, source: "canonical", httpStatus: check.httpStatus };
}

/** Resolves a delivered address to the one the site serves and declares. Never throws. */
export async function resolveLiveUrl(
  delivered: string,
  deps: { fetchHop?: FetchHop; fetchPage?: FetchPage; budgetMs?: number } = {}
): Promise<ResolvedLiveUrl> {
  const fallback: ResolvedLiveUrl = { url: delivered, source: "delivered", httpStatus: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ResolvedLiveUrl>((done) => {
    timer = setTimeout(() => done(fallback), deps.budgetMs ?? RESOLVE_BUDGET_MS);
  });
  try {
    return await Promise.race([
      resolve(delivered, deps.fetchHop ?? defaultFetchHop, deps.fetchPage ?? defaultFetchPage).catch(() => fallback),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export type ResolveLiveUrl = (delivered: string) => Promise<ResolvedLiveUrl>;
