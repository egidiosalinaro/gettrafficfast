import { parse } from "node-html-parser";
import { parseEngineDate, type EngineDate } from "./dates";
import { SerpData, SerpProvider, SerpProviderError, SerpQuery, domainOf } from "./types";

/**
 * Brave Search — the Web Search API of Brave's own index. Optional: on when
 * BRAVE_SEARCH_API_KEY is set (lib/providers/serp/registry.ts).
 *
 * Brave answers with organic results only, as far as this boundary is
 * concerned: it has no "People also ask" and no related searches, so both
 * come back empty and every reader treats them as absent, not as a failure.
 * Its positions are Brave's ranking, not Google's.
 */

const ENDPOINT = "https://api.search.brave.com/res/v1/web/search";

/** Brave caps `count` at 20; the platform never asks for more than a page of 10. */
const MAX_COUNT = 10;

/**
 * Locale per content language: `country` is where results come from,
 * `search_lang` the language of the pages, `ui_lang` the language Brave
 * prints dates in ("4 mesi fa"), which the date parser reads.
 */
const LOCALES: Record<string, { country: string; searchLang: string; uiLang: string }> = {
  en: { country: "US", searchLang: "en", uiLang: "en-US" },
  it: { country: "IT", searchLang: "it", uiLang: "it-IT" },
  es: { country: "ES", searchLang: "es", uiLang: "es-ES" },
  fr: { country: "FR", searchLang: "fr", uiLang: "fr-FR" },
  de: { country: "DE", searchLang: "de", uiLang: "de-DE" },
};

interface BraveWebResult {
  title?: string;
  url?: string;
  description?: string;
  /** The date Brave shows, in `ui_lang`: "June 6, 2025", "4 months ago". */
  age?: string;
  /** Brave's own reading of the page date, ISO without a zone: "2025-06-06T00:00:00". */
  page_age?: string;
}

export interface BraveResponse {
  type?: string;
  web?: { results?: BraveWebResult[] };
}

interface BraveErrorBody {
  error?: {
    code?: string;
    detail?: string;
    meta?: { quota_limit?: number; quota_current?: number };
  };
}

function day(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Brave's `freshness` for "pages dated within the last N days" — the same
 * window Serper's `tbs` asks Google for (`timeFilter`). Brave's named
 * windows where they are not narrower than the one wanted (pd: 24 hours,
 * pw: 7 days, pm: 31 days); beyond a month an explicit range ending today,
 * so Reddit's six-month archive window is asked for as six months, not as
 * a year.
 */
export function braveFreshness(maxAgeDays: number, now: Date = new Date()): string {
  if (maxAgeDays <= 1) return "pd";
  if (maxAgeDays <= 7) return "pw";
  if (maxAgeDays <= 31) return "pm";
  const from = new Date(now.getTime());
  from.setUTCDate(from.getUTCDate() - Math.ceil(maxAgeDays));
  return `${day(from)}to${day(now)}`;
}

/** Brave's text with its entities decoded and any highlight markup dropped. */
function plainText(value: string | undefined): string {
  if (!value) return "";
  return parse(value).text.replace(/\s+/g, " ").trim();
}

/**
 * The page date: Brave's `page_age` when it reads as an instant no later
 * than the search, else the printed `age`, read like any engine's date.
 */
function resultDate(item: BraveWebResult, now: Date): EngineDate | null {
  const raw = item.page_age?.trim();
  if (raw) {
    const at = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw}Z`);
    if (Number.isFinite(at.getTime()) && at.getTime() <= now.getTime() + 24 * 60 * 60 * 1000) {
      return { at: at.toISOString(), precision: "day" };
    }
  }
  return parseEngineDate(item.age, now);
}

/**
 * Pure mapping from Brave's payload to the platform shape, exported so the
 * contract is pinned by tests without a network. `now` is when the search
 * ran.
 */
export function parseBraveResponse(keyword: string, payload: BraveResponse, now: Date = new Date()): SerpData {
  // Position is the item's place in Brave's list, computed before
  // incomplete rows are dropped, as for every provider.
  const results = (payload.web?.results ?? [])
    .map((item, index) => {
      const date = resultDate(item, now);
      return {
        position: index + 1,
        title: plainText(item.title),
        url: item.url ?? "",
        domain: domainOf(item.url ?? ""),
        snippet: plainText(item.description),
        publishedAt: date?.at ?? null,
        publishedAtPrecision: date?.precision ?? null,
      };
    })
    .filter((item) => item.title.length > 0 && item.domain.length > 0);

  return {
    keyword,
    results,
    peopleAlsoAsk: [],
    relatedSearches: [],
    raw: payload,
  };
}

/**
 * The error message, in Brave's own words, with the marker the one
 * classifier (lib/providers/failure.ts) reads: a 429 whose monthly quota is
 * spent is a used-up quota for the operator, not a rate limit to wait out.
 */
export function braveErrorMessage(status: number, body: string): string {
  let parsed: BraveErrorBody | null = null;
  try {
    parsed = JSON.parse(body) as BraveErrorBody;
  } catch {
    parsed = null;
  }
  const code = parsed?.error?.code ?? "";
  const meta = parsed?.error?.meta;
  const quotaSpent =
    code === "QUOTA_LIMITED" ||
    (typeof meta?.quota_limit === "number" &&
      meta.quota_limit > 0 &&
      typeof meta.quota_current === "number" &&
      meta.quota_current >= meta.quota_limit);
  const marker = status === 429 && quotaSpent && code !== "QUOTA_LIMITED" ? " QUOTA_LIMITED" : "";
  return `Brave search failed (${status}${code ? ` ${code}` : ""}):${marker} ${body.slice(0, 300)}`;
}

/**
 * Seconds until the per-second window reopens, from Brave's
 * `X-RateLimit-Reset: "<per-second>, <per-month>"`, when the monthly
 * allowance is not spent; null when waiting would not help.
 */
function shortRetryAfter(headers: Headers): number | null {
  const reset = (headers.get("x-ratelimit-reset") ?? "").split(",").map((v) => Number(v.trim()));
  const remaining = (headers.get("x-ratelimit-remaining") ?? "").split(",").map((v) => Number(v.trim()));
  if (remaining.length > 1 && remaining[1] === 0) return null;
  const seconds = reset[0];
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 2) return null;
  return Math.max(1, seconds);
}

type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

const defaultSleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true }
    );
  });

export class BraveSearchProvider implements SerpProvider {
  readonly name = "brave";

  constructor(
    private readonly apiKey: string,
    private readonly sleep: Sleep = defaultSleep
  ) {
    if (!apiKey) throw new SerpProviderError("BRAVE_SEARCH_API_KEY is not set", "brave");
  }

  async search(query: SerpQuery): Promise<SerpData> {
    const locale = LOCALES[query.language.slice(0, 2).toLowerCase()] ?? LOCALES.en;
    const now = new Date();

    const params = new URLSearchParams({
      q: query.keyword,
      country: locale.country,
      search_lang: locale.searchLang,
      ui_lang: locale.uiLang,
      count: String(Math.min(Math.max(query.maxResults ?? MAX_COUNT, 1), MAX_COUNT)),
      result_filter: "web",
      text_decorations: "false",
    });
    if (query.maxAgeDays) params.set("freshness", braveFreshness(query.maxAgeDays, now));
    const url = `${ENDPOINT}?${params.toString()}`;

    const call = () =>
      fetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-Subscription-Token": this.apiKey,
        },
        signal: query.signal ?? null,
      });

    let response = await call();
    // A per-second limit reopens within a second or two: one wait, one more
    // try. A spent month, or a longer wait, is the caller's failure to read.
    if (response.status === 429) {
      const wait = shortRetryAfter(response.headers);
      if (wait !== null) {
        await response.text().catch(() => "");
        await this.sleep(wait * 1000, query.signal);
        response = await call();
      }
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new SerpProviderError(braveErrorMessage(response.status, body), "brave", undefined, {
        status: response.status,
      });
    }

    return parseBraveResponse(query.keyword, (await response.json()) as BraveResponse, now);
  }
}
