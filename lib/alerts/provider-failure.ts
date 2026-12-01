import type { SupabaseClient } from "@supabase/supabase-js";
import {
  OPERATOR_FAILURE_KINDS,
  classifyProviderFailure,
  failureSignal,
  setProviderFailureObserver,
  type ObservedProviderFailure,
  type ProviderFailureKind,
} from "@/lib/providers/failure";
import { notifyOperator, utcDay, type OperatorAlertLevel, type OperatorAlertOutcome } from "./operator";

/**
 * A paid provider refused, and the step that called it goes on without it:
 * the article is written without research, the probe is recorded as an
 * error, the email is not sent. Silence toward the customer, one alert
 * toward the operator: this is where the two meet.
 *
 * Only the kinds a person has to act on alert (billing, quota, auth); a rate
 * limit or an outage is retried by the caller and says nothing here. One
 * alert per (provider, kind) per UTC day, key `provider:<id>:<kind>`, so two
 * hundred articles refused by the same empty balance are one message.
 *
 * Pausing is not done here: a pause means something only where a reader
 * holds the work (the LLM layer, images, X: lib/llm-billing.ts,
 * lib/media/degradation.ts, lib/placements/x-budget.ts). Never throws.
 */

const LEVELS: Partial<Record<ProviderFailureKind, OperatorAlertLevel>> = {
  billing: "fatal",
  auth: "error",
  quota: "warning",
};

export interface ProviderFailureReport {
  /** The provider id the caller knows it by: "serper", "chatgpt", "gemini", "resend", … */
  provider: string;
  /** Which part of the platform called it: "serp", "citations", "llm", "email", … */
  surface: string;
  kind: ProviderFailureKind;
  detail: string;
  /** Who saw it: "jobs.produce-article", "cron.probe-citations", … */
  source?: string;
  /** Who answered instead, when the layer recovered. */
  recoveredBy?: string;
}

export function providerAlertKey(provider: string, kind: ProviderFailureKind): string {
  return `provider:${provider}:${kind}`;
}

export function providerAlertHeadline(report: Pick<ProviderFailureReport, "provider" | "surface" | "kind" | "recoveredBy">): string {
  const who = `${report.provider} (${report.surface})`;
  switch (report.kind) {
    case "billing":
      return report.recoveredBy
        ? `${who} refused for billing: the account cannot pay; ${report.recoveredBy} is answering instead`
        : `${who} refused for billing: the account cannot pay`;
    case "quota":
      return `${who}: the plan's quota is used up`;
    case "auth":
      return `${who} refused the key`;
    default:
      return `${who} is failing`;
  }
}

function consequence(report: ProviderFailureReport): string {
  if (report.recoveredBy) {
    return `The fallback answered, so nothing is paused and customers see no difference; until this is fixed every call pays ${report.recoveredBy}'s price.`;
  }
  return "The step that needed it is skipped and the rest of the work goes on; customers are not told.";
}

/** Alerts the operator when `report.kind` is one a person acts on; null otherwise. */
export async function reportProviderFailure(
  supabase: SupabaseClient | null,
  report: ProviderFailureReport,
  now: Date = new Date()
): Promise<OperatorAlertOutcome | null> {
  if (!OPERATOR_FAILURE_KINDS.includes(report.kind)) return null;
  const level = LEVELS[report.kind] ?? "error";
  return notifyOperator(
    supabase,
    {
      key: providerAlertKey(report.provider, report.kind),
      period: utcDay(now),
      level,
      headline: providerAlertHeadline(report),
      detail: `${consequence(report)} ${report.detail}`.trim(),
      fingerprint: ["provider-alert", report.provider, report.kind],
      tags: {
        provider_alert: report.provider,
        provider_failure: report.kind,
        surface: report.surface,
        ...(report.source ? { source: report.source } : {}),
      },
      extra: report.recoveredBy ? { recovered_by: report.recoveredBy } : undefined,
      provider: report.provider,
      kind: report.kind,
    },
    now
  );
}

/**
 * What a catch block calls with whatever it caught: classified from the
 * status and the vendor's words, alerted when the kind needs a person.
 * Returns the kind, so the caller can still decide its own next move.
 */
export async function reportProviderError(
  supabase: SupabaseClient | null,
  err: unknown,
  context: { provider: string; surface: string; source?: string },
  now: Date = new Date()
): Promise<ProviderFailureKind> {
  const signal = failureSignal(err);
  const kind = classifyProviderFailure(signal);
  await reportProviderFailure(supabase, { ...context, kind, detail: signal.message.slice(0, 1000) }, now);
  return kind;
}

/**
 * Connects the provider layer's observer (lib/providers/failure.ts) to the
 * alerts, with the service-role client. Called once at server start
 * (instrumentation.ts). Each (provider, kind) is claimed at most once a day
 * per server instance, so an LLM layer that keeps falling back does not
 * write the dedupe row on every call.
 */
export function registerProviderFailureAlerts(admin: () => SupabaseClient): void {
  const seen = new Set<string>();
  setProviderFailureObserver(async (failure: ObservedProviderFailure) => {
    const now = new Date();
    const memo = `${providerAlertKey(failure.provider, failure.kind)}|${utcDay(now)}`;
    if (seen.has(memo)) return;
    let client: SupabaseClient | null = null;
    try {
      client = admin();
    } catch {
      client = null;
    }
    const outcome = await reportProviderFailure(
      client,
      {
        provider: failure.provider,
        surface: failure.surface,
        kind: failure.kind,
        detail: failure.message.slice(0, 1000),
        source: "provider-observer",
        recoveredBy: failure.recoveredBy,
      },
      now
    );
    if (outcome && outcome.claimed !== null) seen.add(memo);
  });
}
