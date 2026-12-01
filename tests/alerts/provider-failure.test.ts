import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * A provider refusal the step goes on without still reaches the operator,
 * once a day per (provider, kind). The case this exists for: the primary
 * model cannot pay, the fallback answers, the call succeeds, and until
 * 2026-12-01 only an `llm.fallback` warning said so.
 */

const sentry = vi.hoisted(() => ({ messages: [] as Array<{ message: string; options: Record<string, unknown> }> }));
vi.mock("@sentry/nextjs", () => ({
  captureMessage: (message: string, options: Record<string, unknown>) => {
    sentry.messages.push({ message, options });
  },
  captureException: () => {},
}));

const emails = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string }> }));
vi.mock("@/lib/notifications/email", () => ({
  operatorEmailAddress: () => "ops@example.test",
  sendNotificationEmail: async (input: { to: string; subject: string }) => {
    emails.sent.push(input);
    return true;
  },
}));

import {
  providerAlertKey,
  registerProviderFailureAlerts,
  reportProviderError,
  reportProviderFailure,
} from "@/lib/alerts/provider-failure";
import { setProviderFailureObserver } from "@/lib/providers/failure";
import { FallbackProvider } from "@/lib/providers/llm/fallback";
import { LlmError, isLlmBillingRefusal, type LLMProvider } from "@/lib/providers/llm/types";
import { SerpProviderError } from "@/lib/providers/serp/types";

const NOW = new Date("2031-03-04T10:00:00Z");

let db: FakeSupabase;
const supabase = () => db as unknown as SupabaseClient;
let quiet: Array<ReturnType<typeof vi.spyOn>>;

beforeEach(() => {
  sentry.messages.length = 0;
  emails.sent.length = 0;
  db = new FakeSupabase({ operator_alerts: [], provider_pauses: [] });
  quiet = (["log", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
});

afterEach(() => {
  setProviderFailureObserver(null);
  quiet.forEach((spy) => spy.mockRestore());
});

describe("reportProviderFailure", () => {
  it("alerts billing, quota and auth once a day per provider and kind, and nothing else", async () => {
    const report = { provider: "perplexity", surface: "citations", detail: "Perplexity failed (402)" };
    expect(await reportProviderFailure(supabase(), { ...report, kind: "billing" }, NOW)).toMatchObject({ claimed: true, emailed: true });
    expect(await reportProviderFailure(supabase(), { ...report, kind: "billing" }, NOW)).toMatchObject({ claimed: false });
    expect(await reportProviderFailure(supabase(), { ...report, kind: "rate_limit" }, NOW)).toBeNull();
    expect(await reportProviderFailure(supabase(), { ...report, kind: "transient" }, NOW)).toBeNull();
    expect(await reportProviderFailure(supabase(), { ...report, kind: "auth" }, NOW)).toMatchObject({ claimed: true });

    expect(sentry.messages.map((m) => m.options.fingerprint)).toEqual([
      ["provider-alert", "perplexity", "billing"],
      ["provider-alert", "perplexity", "auth"],
    ]);
    expect(sentry.messages.map((m) => m.options.level)).toEqual(["fatal", "error"]);
    expect(db.tables.operator_alerts.map((r) => r.alert_key)).toEqual([
      providerAlertKey("perplexity", "billing"),
      providerAlertKey("perplexity", "auth"),
    ]);
    // Alerting is not pausing: nothing else holds this provider's work.
    expect(db.tables.provider_pauses).toEqual([]);
  });

  it("classifies what a catch block caught", async () => {
    const err = new SerpProviderError('Serper search failed (400): {"message":"Not enough credits"}', "serper", undefined, { status: 400 });
    expect(await reportProviderError(supabase(), err, { provider: "serper", surface: "serp" }, NOW)).toBe("billing");
    expect(emails.sent[0].subject).toContain("serper (serp) refused for billing");

    const slow = new SerpProviderError("Serper search failed (429): slow down", "serper", undefined, { status: 429 });
    expect(await reportProviderError(supabase(), slow, { provider: "serper", surface: "serp" }, NOW)).toBe("rate_limit");
    expect(emails.sent).toHaveLength(1);
  });
});

function failing(name: string, err: Error): LLMProvider {
  return {
    name,
    generateText: async () => {
      throw err;
    },
    generateStructured: async () => {
      throw err;
    },
  };
}

function answering(name: string): LLMProvider {
  return {
    name,
    generateText: async () => ({ text: "ok", usage: { model: `${name}-m`, inputTokens: 1, outputTokens: 1, costUsd: 0.001 } }),
    generateStructured: async () => {
      throw new Error("unused");
    },
  };
}

const GEMINI_DEPLETED = new LlmError("Gemini credits are depleted.", "gemini", undefined, {
  retryable: false,
  report: false,
  billingRefused: ["gemini"],
});

describe("a primary that cannot pay behind a fallback", () => {
  it("alerts the operator when the fallback answers, without pausing the LLM layer", async () => {
    registerProviderFailureAlerts(supabase);
    const llm = new FallbackProvider(
      { name: "gemini", build: () => failing("gemini", GEMINI_DEPLETED) },
      { name: "anthropic", build: () => answering("anthropic") }
    );

    const first = await llm.generateText("x");
    expect(first.usage.fallback).toBe(true);
    await llm.generateText("x");

    expect(sentry.messages).toHaveLength(1);
    expect(sentry.messages[0].message).toContain("gemini (llm) refused for billing");
    expect(sentry.messages[0].message).toContain("anthropic is answering instead");
    expect(emails.sent).toHaveLength(1);
    expect(db.tables.operator_alerts.map((r) => r.alert_key)).toEqual(["provider:gemini:billing"]);
    expect(db.tables.provider_pauses).toEqual([]);
  });

  it("alerts when the fallback fails some other way, and leaves both refusing to lib/llm-billing", async () => {
    const seen: string[] = [];
    setProviderFailureObserver((failure) => {
      seen.push(`${failure.provider}:${failure.kind}:${failure.recoveredBy ?? "-"}`);
    });

    const mixed = new FallbackProvider(
      { name: "gemini", build: () => failing("gemini", GEMINI_DEPLETED) },
      { name: "anthropic", build: () => failing("anthropic", new LlmError("Claude did not answer in time.", "anthropic")) }
    );
    await expect(mixed.generateText("x")).rejects.toThrow(/The fallback failed too/);
    expect(seen).toEqual(["gemini:billing:-"]);

    const both = new FallbackProvider(
      { name: "gemini", build: () => failing("gemini", GEMINI_DEPLETED) },
      {
        name: "anthropic",
        build: () =>
          failing(
            "anthropic",
            new LlmError("Claude: the account cannot pay.", "anthropic", undefined, { retryable: false, report: false, billingRefused: ["anthropic"] })
          ),
      }
    );
    const err = await both.generateText("x").catch((e: unknown) => e);
    expect(isLlmBillingRefusal(err)).toBe(true);
    expect(seen).toEqual(["gemini:billing:-"]);

    const outage = new FallbackProvider(
      { name: "gemini", build: () => failing("gemini", new LlmError("Gemini request failed: 503", "gemini")) },
      { name: "anthropic", build: () => answering("anthropic") }
    );
    await outage.generateText("x");
    expect(seen).toEqual(["gemini:billing:-"]);
  });

  it("works with no database: Sentry and the log still hear it", async () => {
    registerProviderFailureAlerts(() => {
      throw new Error("Supabase admin client requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    });
    const llm = new FallbackProvider(
      { name: "gemini", build: () => failing("gemini", GEMINI_DEPLETED) },
      { name: "anthropic", build: () => answering("anthropic") }
    );
    await llm.generateText("x");
    expect(sentry.messages).toHaveLength(1);
    expect(emails.sent).toHaveLength(0);
  });
});
