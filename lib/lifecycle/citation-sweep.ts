import type { SupabaseClient } from "@supabase/supabase-js";
import * as Sentry from "@sentry/nextjs";
import { reportProviderError } from "@/lib/alerts/provider-failure";
import { runBounded } from "@/lib/jobs/bounded";
import { findCitation, recordCitationProbe } from "@/lib/lifecycle/citations";
import {
  CitationProviderError,
  type CitationAnswer,
  type CitationProvider,
} from "@/lib/providers/citations/types";

/**
 * The probing half of the weekly article citation sweep
 * (app/api/cron/probe-citations): which articles are due is the route's
 * business, asking the engines and storing what they said is this one's.
 *
 * Every engine of one article is asked at once, and a few articles run at
 * once. Asked one call at a time, 25 articles over three engines took longer
 * than the function's 300 s (2026-12-08, 2026-12-22): the platform killed the
 * sweep mid-article and the last articles were never asked. So the sweep now
 * has a deadline of its own and stops starting articles before it; an article
 * never started has no row, and stays due for the next run.
 *
 * One engine failing never costs the other engines' measurements nor the rest
 * of the sweep: each probe settles on its own (`Promise.allSettled`), and a
 * failure is a note, an operator report and a Sentry event, as before.
 *
 * Rate limits. At most `articleConcurrency` calls are in flight per engine
 * (each article asks each engine once). A 429 or a 5xx pauses that engine for
 * its Retry-After (bounded) and is asked once more; a second 429 stops that
 * engine for the rest of the run, since answering a rate limit with more
 * requests is how a key gets throttled harder. The other engines go on.
 *
 * The AI Visibility run (lib/jobs/workflows/aeo-run.ts) shares only the
 * providers with this sweep, not this code: it has its own job-tick deadline,
 * concurrency and retries.
 */

export interface SweepLimits {
  /** Articles in flight at once, so also the most calls in flight per engine. */
  articleConcurrency: number;
  /** Wall clock for one engine call. */
  probeTimeoutMs: number;
  /** Below this much time before the deadline, no article and no retry starts. */
  minTimeLeftMs: number;
  /** Pause after a transient failure when the vendor sent no Retry-After. */
  defaultBackoffMs: number;
  /** Longest pause honoured, whatever Retry-After says. */
  maxBackoffMs: number;
  /** Calls per engine per article, the first included. */
  maxAttempts: number;
}

/**
 * Four articles at once: 25 articles at a slow ChatGPT (about 37 s, the 90th
 * percentile of the visibility runs' asks) take about 230 s, and Claude, the
 * engine with the tightest per-minute limit, sees about 35 asks a minute.
 */
export const SWEEP_LIMITS: SweepLimits = {
  articleConcurrency: 4,
  probeTimeoutMs: 45_000,
  minTimeLeftMs: 15_000,
  defaultBackoffMs: 2_000,
  maxBackoffMs: 20_000,
  maxAttempts: 2,
};

/**
 * The sweep's own budget inside the function's 300 s (`maxDuration`): what is
 * left covers the last writes and the response.
 */
export const SWEEP_BUDGET_MS = 270_000;

export interface SweepArticle {
  id: string;
  userId: string;
  businessId: string | null;
  publishedUrl: string;
  keyword: string;
}

export interface SweepOutcome {
  /** Probes answered and stored (negatives included). */
  probed: number;
  cited: number;
  /** Probes that failed or were skipped, one note each. */
  errors: number;
  /** Articles that were started; the rest of `articles` were never asked. */
  started: number;
  /** Engines stopped for the rest of the run by a persistent rate limit. */
  rateLimited: string[];
  notes: string[];
}

/** A probe that was not asked: no call was made, so nothing to report upstream. */
class ProbeSkipped extends Error {}

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`probe timed out after ${ms} ms`)), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function probeArticleCitations(params: {
  supabase: SupabaseClient;
  providers: CitationProvider[];
  articles: SweepArticle[];
  languageOf: (businessId: string | null) => Promise<string>;
  /** Epoch ms after which nothing new starts. */
  deadline: number;
  limits?: Partial<SweepLimits>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SweepOutcome> {
  const { supabase, providers, articles } = params;
  const limits = { ...SWEEP_LIMITS, ...params.limits };
  const now = params.now ?? Date.now;
  const sleep = params.sleep ?? realSleep;
  const timeLeft = () => params.deadline - now();

  const engines = new Map(providers.map((p) => [p.name, { pausedUntil: 0, stopped: false }]));
  const outcome: SweepOutcome = { probed: 0, cited: 0, errors: 0, started: 0, rateLimited: [], notes: [] };

  const ask = async (provider: CitationProvider, query: string, language: string): Promise<CitationAnswer> => {
    const engine = engines.get(provider.name)!;
    for (let attempt = 1; ; attempt += 1) {
      if (engine.stopped) throw new ProbeSkipped("skipped: rate limited earlier in this run");
      const wait = engine.pausedUntil - now();
      if (wait > 0) {
        if (timeLeft() - wait < limits.minTimeLeftMs) throw new ProbeSkipped("skipped: rate limited, no time left to wait");
        await sleep(wait);
      }

      const timeout = withTimeout(Math.min(limits.probeTimeoutMs, Math.max(1_000, timeLeft() - 5_000)));
      try {
        return await provider.probe({ query, language, signal: timeout.signal });
      } catch (err) {
        if (!(err instanceof CitationProviderError) || !err.transient) throw err;
        const backoff = Math.min(
          limits.maxBackoffMs,
          err.retryAfterSeconds !== undefined ? err.retryAfterSeconds * 1000 : limits.defaultBackoffMs * attempt
        );
        engine.pausedUntil = Math.max(engine.pausedUntil, now() + backoff);
        if (attempt < limits.maxAttempts && timeLeft() - backoff >= limits.minTimeLeftMs) continue;
        if (err.status === 429 && !engine.stopped) {
          engine.stopped = true;
          outcome.rateLimited.push(provider.name);
        }
        throw err;
      } finally {
        timeout.clear();
      }
    }
  };

  const probeArticle = async (article: SweepArticle): Promise<void> => {
    let language: string;
    try {
      language = await params.languageOf(article.businessId);
    } catch (err) {
      outcome.errors += providers.length;
      outcome.notes.push(`${article.id}: language lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    const settled = await Promise.allSettled(
      providers.map(async (provider) => {
        const answer = await ask(provider, article.keyword, language);
        const match = findCitation(answer.sources, article.publishedUrl);
        await recordCitationProbe({
          supabase,
          userId: article.userId,
          businessId: article.businessId,
          articleId: article.id,
          engine: answer.engine,
          query: article.keyword,
          match,
          answer: answer.answer,
        });
        return match !== null;
      })
    );

    for (let i = 0; i < settled.length; i += 1) {
      const result = settled[i];
      const provider = providers[i];
      if (result.status === "fulfilled") {
        outcome.probed += 1;
        if (result.value) outcome.cited += 1;
        continue;
      }
      const err = result.reason;
      outcome.errors += 1;
      outcome.notes.push(`${article.id} via ${provider.name}: ${err instanceof Error ? err.message : String(err)}`);
      if (err instanceof ProbeSkipped) continue;
      await reportProviderError(supabase, err, {
        provider: provider.name,
        surface: "citations",
        source: "cron.probe-citations",
      });
      Sentry.captureException(err, {
        tags: { stage: "citation_sweep", engine: provider.name },
        extra: { article_id: article.id },
      });
    }
  };

  const run = await runBounded(articles, limits.articleConcurrency, probeArticle, {
    admit: () => (timeLeft() < limits.minTimeLeftMs ? "stop" : "start"),
  });
  outcome.started = run.started;
  if (run.error) throw run.error;
  return outcome;
}
