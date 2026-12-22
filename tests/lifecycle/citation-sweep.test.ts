import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CitationProviderError, type CitationProvider } from "@/lib/providers/citations/types";

/**
 * The article citation sweep asks every engine of an article at once and a
 * few articles at once, inside a deadline of its own: asked one call at a
 * time, 25 articles over three engines outran the function's 300 s and the
 * last articles were never asked. One engine failing, timing out or rate
 * limiting never costs the others their measurement.
 *
 * Fake timers: every latency below is the real one, in milliseconds, and the
 * test reads the simulated clock, so the durations are what production would
 * take at those latencies.
 */

const state = vi.hoisted(() => ({
  recorded: [] as Array<{ articleId: string; engine: string; cited: boolean }>,
  reported: [] as string[],
  sentry: [] as string[],
}));

vi.mock("@sentry/nextjs", () => ({
  captureException: (_err: unknown, ctx: { tags: { engine: string } }) => state.sentry.push(ctx.tags.engine),
}));
vi.mock("@/lib/alerts/provider-failure", () => ({
  reportProviderError: async (_s: unknown, _err: unknown, report: { provider: string }) => {
    state.reported.push(report.provider);
  },
}));
vi.mock("@/lib/lifecycle/citations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/lifecycle/citations")>()),
  recordCitationProbe: async (p: { articleId: string; engine: string; match: unknown }) => {
    state.recorded.push({ articleId: p.articleId, engine: p.engine, cited: p.match !== null });
  },
}));

import { probeArticleCitations, SWEEP_BUDGET_MS, SWEEP_LIMITS, type SweepArticle } from "@/lib/lifecycle/citation-sweep";

const supabase = {} as SupabaseClient;

function articles(n: number): SweepArticle[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `a${i + 1}`,
    userId: "owner-1",
    businessId: "biz-1",
    publishedUrl: `https://example-bakery.test/post-${i + 1}`,
    keyword: `keyword ${i + 1}`,
  }));
}

interface Call {
  engine: string;
  query: string;
  start: number;
  end?: number;
}

/**
 * A fake engine: answers after `latency(query)` ms, honours the abort signal,
 * and logs when each call starts and ends. `fail(query, attempt)` may throw.
 */
function engine(
  name: string,
  latency: (query: string) => number,
  calls: Call[],
  fail?: (query: string, attempt: number) => Error | undefined
): CitationProvider {
  const attempts = new Map<string, number>();
  return {
    name,
    probe: ({ query, signal }) => {
      const call: Call = { engine: name, query, start: Date.now() };
      calls.push(call);
      const attempt = (attempts.get(query) ?? 0) + 1;
      attempts.set(query, attempt);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          call.end = Date.now();
          const err = fail?.(query, attempt);
          if (err) return reject(err);
          resolve({ engine: name, query, answer: "an answer", sources: [], raw: {} });
        }, latency(query));
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          call.end = Date.now();
          reject(signal.reason);
        });
      });
    },
  };
}

/** Peak number of calls overlapping in time, optionally for one engine. */
function peak(calls: Call[], engineName?: string): number {
  const edges = calls
    .filter((c) => !engineName || c.engine === engineName)
    .flatMap((c) => [
      { t: c.start, d: 1 },
      { t: c.end ?? Infinity, d: -1 },
    ])
    .sort((a, b) => a.t - b.t || a.d - b.d);
  let now = 0;
  let max = 0;
  for (const e of edges) {
    now += e.d;
    max = Math.max(max, now);
  }
  return max;
}

async function sweep(params: Omit<Parameters<typeof probeArticleCitations>[0], "supabase" | "languageOf" | "deadline"> & { deadline?: number }) {
  const startedAt = Date.now();
  const promise = probeArticleCitations({
    supabase,
    languageOf: async () => "en",
    deadline: params.deadline ?? startedAt + SWEEP_BUDGET_MS,
    ...params,
  });
  await vi.runAllTimersAsync();
  const outcome = await promise;
  return { outcome, elapsed: Date.now() - startedAt };
}

beforeEach(() => {
  vi.useFakeTimers();
  state.recorded = [];
  state.reported = [];
  state.sentry = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("probeArticleCitations", () => {
  it("asks an article's engines at once: the article takes its slowest engine, not the sum", async () => {
    const calls: Call[] = [];
    const providers = [
      engine("chatgpt", () => 4_400, calls),
      engine("claude", () => 7_000, calls),
      engine("gemini", () => 1_400, calls),
    ];
    const { outcome, elapsed } = await sweep({ providers, articles: articles(1) });

    expect(outcome.probed).toBe(3);
    expect(peak(calls)).toBe(3);
    expect(new Set(calls.map((c) => c.start)).size).toBe(1);
    expect(elapsed).toBe(7_000);
  });

  it("stores the other engines when one fails, and reports the failure as before", async () => {
    const calls: Call[] = [];
    const providers = [
      engine("chatgpt", () => 4_000, calls, () => new CitationProviderError("ChatGPT probe failed (401): bad key", "chatgpt", undefined, { status: 401 })),
      engine("claude", () => 7_000, calls),
      engine("gemini", () => 1_500, calls),
    ];
    const { outcome } = await sweep({ providers, articles: articles(2) });

    expect(state.recorded.map((r) => `${r.articleId}:${r.engine}`).sort()).toEqual([
      "a1:claude",
      "a1:gemini",
      "a2:claude",
      "a2:gemini",
    ]);
    expect(outcome).toMatchObject({ probed: 4, errors: 2, started: 2 });
    expect(outcome.notes).toEqual([
      "a1 via chatgpt: ChatGPT probe failed (401): bad key",
      "a2 via chatgpt: ChatGPT probe failed (401): bad key",
    ]);
    // A non-transient failure is not retried.
    expect(calls.filter((c) => c.engine === "chatgpt")).toHaveLength(2);
    expect(state.reported).toEqual(["chatgpt", "chatgpt"]);
    expect(state.sentry).toEqual(["chatgpt", "chatgpt"]);
  });

  it("cuts a hung engine off at the probe timeout without holding the others", async () => {
    const calls: Call[] = [];
    const providers = [
      engine("chatgpt", () => 10 * 60_000, calls),
      engine("claude", () => 7_000, calls),
      engine("gemini", () => 1_500, calls),
    ];
    const { outcome, elapsed } = await sweep({ providers, articles: articles(1) });

    expect(state.recorded.map((r) => r.engine).sort()).toEqual(["claude", "gemini"]);
    expect(outcome.notes).toEqual([`a1 via chatgpt: probe timed out after ${SWEEP_LIMITS.probeTimeoutMs} ms`]);
    expect(elapsed).toBe(SWEEP_LIMITS.probeTimeoutMs);
  });

  it("never has more calls in flight per engine than articles in flight", async () => {
    const calls: Call[] = [];
    const jitter = (q: string) => 1_000 + (Number(q.split(" ")[1]) % 5) * 900;
    const providers = [engine("chatgpt", jitter, calls), engine("claude", (q) => jitter(q) + 2_000, calls), engine("gemini", () => 1_400, calls)];
    const { outcome } = await sweep({ providers, articles: articles(25) });

    expect(outcome).toMatchObject({ probed: 75, errors: 0, started: 25 });
    for (const name of ["chatgpt", "claude", "gemini"]) {
      expect(peak(calls, name)).toBeLessThanOrEqual(SWEEP_LIMITS.articleConcurrency);
    }
    expect(peak(calls, "chatgpt")).toBe(SWEEP_LIMITS.articleConcurrency);
  });

  it("on a 429 pauses that engine for its Retry-After, then asks once more", async () => {
    const calls: Call[] = [];
    const rateLimit = new CitationProviderError("Claude probe failed (429): slow down", "claude", undefined, {
      status: 429,
      retryAfterSeconds: 5,
    });
    const providers = [
      engine("chatgpt", () => 4_000, calls),
      engine("claude", () => 1_000, calls, (q, attempt) => (q === "keyword 1" && attempt === 1 ? rateLimit : undefined)),
    ];
    const t0 = Date.now();
    const { outcome } = await sweep({ providers, articles: articles(2), limits: { articleConcurrency: 1 } });

    expect(outcome).toMatchObject({ probed: 4, errors: 0, rateLimited: [] });
    const claude = calls.filter((c) => c.engine === "claude");
    expect(claude.map((c) => [c.query, c.start - t0])).toEqual([
      ["keyword 1", 0],
      // Retry-After 5 s from the 429 at 1 s.
      ["keyword 1", 6_000],
      ["keyword 2", 7_000],
    ]);
    // ChatGPT was not held by Claude's pause.
    expect((calls.find((c) => c.engine === "chatgpt")?.end ?? 0) - t0).toBe(4_000);
    expect(state.reported).toEqual([]);
  });

  it("holds the engine's other calls in flight while it is paused", async () => {
    const calls: Call[] = [];
    const providers = [
      engine("gemini", () => 1_000, calls, (q, attempt) =>
        q === "keyword 1" && attempt === 1
          ? new CitationProviderError("Gemini grounded probe failed (429)", "gemini", undefined, { status: 429, retryAfterSeconds: 10 })
          : undefined
      ),
    ];
    // Article 2's first call is already in flight when article 1's 429 lands;
    // article 3 starts after and has to wait for the pause.
    await sweep({ providers, articles: articles(3), limits: { articleConcurrency: 2 } });

    const t0 = calls[0].start;
    const third = calls.find((c) => c.query === "keyword 3");
    expect((third?.start ?? 0) - t0).toBeGreaterThanOrEqual(11_000);
  });

  it("stops an engine that is still rate limited after its retry, and goes on with the others", async () => {
    const calls: Call[] = [];
    const rateLimit = () => new CitationProviderError("ChatGPT probe failed (429)", "chatgpt", undefined, { status: 429, retryAfterSeconds: 2 });
    const providers = [engine("chatgpt", () => 500, calls, rateLimit), engine("gemini", () => 1_500, calls)];
    const { outcome } = await sweep({ providers, articles: articles(5), limits: { articleConcurrency: 1 } });

    expect(outcome.rateLimited).toEqual(["chatgpt"]);
    // Two calls (the first and its retry), then nothing more for the run.
    expect(calls.filter((c) => c.engine === "chatgpt")).toHaveLength(2);
    expect(state.recorded.filter((r) => r.engine === "gemini")).toHaveLength(5);
    expect(outcome.notes.filter((n) => n.includes("skipped: rate limited earlier in this run"))).toHaveLength(4);
    // The 429 itself is reported once; the skips made no call to report.
    expect(state.reported).toEqual(["chatgpt"]);
  });

  it("stops starting articles before the deadline; the ones started finish", async () => {
    const calls: Call[] = [];
    const providers = [engine("chatgpt", () => 20_000, calls), engine("claude", () => 7_000, calls)];
    const { outcome, elapsed } = await sweep({
      providers,
      articles: articles(25),
      deadline: Date.now() + 60_000,
      limits: { articleConcurrency: 2 },
    });

    // Starts at 0, 20 and 40 s; at 60 s less than the minimum is left. The
    // pair started at 40 s has 20 s left, so its probes get 15 s: Claude
    // answers, ChatGPT is cut off before the deadline instead of after it.
    expect(outcome.started).toBe(6);
    expect(outcome.probed).toBe(10);
    expect(outcome.notes).toEqual([
      "a5 via chatgpt: probe timed out after 15000 ms",
      "a6 via chatgpt: probe timed out after 15000 ms",
    ]);
    expect(elapsed).toBeLessThanOrEqual(60_000);
    expect(new Set(state.recorded.map((r) => r.articleId)).size).toBe(6);
  });

  it("fits 25 articles inside the budget at production latencies", async () => {
    // Medians of the 2026-12-22 sweep (ChatGPT 4.4 s, Claude 7.0 s, Gemini
    // 1.4 s), and a slow day at the visibility runs' 90th percentile
    // (ChatGPT 36.8 s, Claude 7.5 s, Gemini 6.9 s).
    const typical = [
      engine("chatgpt", () => 4_400, []),
      engine("claude", () => 7_000, []),
      engine("gemini", () => 1_400, []),
    ];
    const slow = [
      engine("chatgpt", () => 36_800, []),
      engine("claude", () => 7_500, []),
      engine("gemini", () => 6_900, []),
    ];

    const a = await sweep({ providers: typical, articles: articles(25) });
    expect(a.outcome).toMatchObject({ probed: 75, started: 25 });
    expect(a.elapsed).toBe(49_000);

    const b = await sweep({ providers: slow, articles: articles(25) });
    expect(b.outcome).toMatchObject({ probed: 75, started: 25 });
    expect(b.elapsed).toBeLessThan(SWEEP_BUDGET_MS);
  });

  it("skips an article whose language cannot be read, and goes on", async () => {
    const calls: Call[] = [];
    const providers = [engine("gemini", () => 1_000, calls)];
    let lookups = 0;
    const promise = probeArticleCitations({
      supabase,
      providers,
      articles: articles(2),
      languageOf: async () => {
        lookups += 1;
        if (lookups === 1) throw new Error("db down");
        return "en";
      },
      deadline: Date.now() + SWEEP_BUDGET_MS,
      limits: { articleConcurrency: 1 },
    });
    await vi.runAllTimersAsync();
    const outcome = await promise;
    expect(outcome.notes).toEqual(["a1: language lookup failed: db down"]);
    expect(state.recorded.map((r) => r.articleId)).toEqual(["a2"]);
  });
});
