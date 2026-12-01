import type { SupabaseClient } from "@supabase/supabase-js";
import { claimDailyAlert, notifyOperator, utcDay } from "@/lib/alerts/operator";
import { isLlmBillingRefusal } from "@/lib/providers/llm/types";
import { llmBillingAlertEmail } from "@/lib/notifications/email";

export { claimDailyAlert };

/**
 * What happens when the model accounts cannot pay.
 *
 * The LLM layer marks a call whose every provider refused for billing
 * (`LlmError.billingRefused`). Whoever caught it (the job worker, a cron that
 * calls a model directly) hands it here, and this module does three things,
 * all durable and all idempotent:
 *
 *   1. pauses LLM work: one `provider_pauses` row, `paused_until = now + 1h`.
 *      While it holds, the tick leaves LLM-bound jobs queued without spending
 *      an attempt and the crons skip enqueueing LLM work. When it expires the
 *      next run simply tries; a refusal renews it.
 *   2. tells Sentry once per provider per UTC day: `captureMessage`, level
 *      fatal, fingerprint `["llm-billing", provider]`.
 *   3. tells the operator once per UTC day: the email and the webhook
 *      (lib/alerts/operator.ts, key `llm-billing:email`).
 *
 * The dedupe and the channels are lib/alerts/operator.ts: an insert into
 * `operator_alerts` keyed by (alert, day); if the table cannot be written the
 * Sentry event is still sent, since Sentry groups it by fingerprint, but the
 * email and the webhook are not, because without the dedupe every tick would
 * send one.
 *
 * A primary that cannot pay behind a fallback that answers does not come
 * here (nothing is paused): the LLM layer hands it to the provider alerts
 * itself (lib/alerts/provider-failure.ts, key `provider:<id>:billing`).
 *
 * Reading the pause fails open: a pause that cannot be read is no pause, so
 * a missing table never stops production. See docs/AGENT_RUNTIME.md.
 */

export const LLM_PAUSE_KIND = "llm";
export const LLM_PAUSE_MS = 60 * 60 * 1000;

/**
 * Written to `jobs.last_error` when a job is held by the pause. It contains
 * "credits are depleted", so `llmFailureKind` reads it as billing and every
 * surface shows its own "delayed" sentence, never this one.
 */
export const LLM_PAUSED_MESSAGE =
  "LLM credits are depleted on every configured provider. The job is queued and resumes automatically when billing is topped up.";

/**
 * What a person sees when a request they made waits on a model that cannot be
 * paid. A route that calls a model in the request (analyse a site, suggest
 * keywords, propose prompts) answers 503 with this, after recording the
 * refusal like the worker does.
 */
export const LLM_CREDITS_RAN_OUT_MESSAGE =
  "The AI provider's credits ran out. Try again once they're topped up.";

function log(level: "info" | "warn" | "error", fields: Record<string, unknown>) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event: "llm_billing", ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/** The end of the current LLM pause, or null when LLM work may run. */
export async function llmPausedUntil(supabase: SupabaseClient, now = new Date()): Promise<Date | null> {
  try {
    const { data, error } = await supabase
      .from("provider_pauses")
      .select("paused_until")
      .eq("kind", LLM_PAUSE_KIND)
      .maybeSingle();
    if (error) {
      log("warn", { outcome: "pause_read_failed", error: error.message });
      return null;
    }
    const raw = (data as { paused_until?: string | null } | null)?.paused_until;
    if (!raw) return null;
    const until = new Date(raw);
    return Number.isFinite(until.getTime()) && until.getTime() > now.getTime() ? until : null;
  } catch (err) {
    log("warn", { outcome: "pause_read_failed", error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

export interface BillingRefusalContext {
  /** Who saw it: "jobs.tick", "cron.autopilot", … */
  source: string;
  jobId?: string;
  jobType?: string;
  step?: string;
}

export interface BillingRefusalOutcome {
  pausedUntil: Date;
  /** Providers whose Sentry event this call sent (empty when already sent today). */
  reported: string[];
  emailed: boolean;
}

/**
 * Pause and alert for a billing refusal. Returns null for any other error,
 * so callers can hand it whatever they caught. Never throws.
 */
export async function recordLlmBillingRefusal(
  supabase: SupabaseClient,
  err: unknown,
  context: BillingRefusalContext,
  now = new Date()
): Promise<BillingRefusalOutcome | null> {
  if (!isLlmBillingRefusal(err)) return null;

  const providers = [...new Set(err.billingRefused)];
  const pausedUntil = new Date(now.getTime() + LLM_PAUSE_MS);
  const detail = err.message;
  const day = utcDay(now);

  try {
    const { error } = await supabase.from("provider_pauses").upsert(
      {
        kind: LLM_PAUSE_KIND,
        paused_until: pausedUntil.toISOString(),
        reason: detail.slice(0, 2000),
        providers,
        updated_at: now.toISOString(),
      },
      { onConflict: "kind" }
    );
    if (error) log("error", { outcome: "pause_write_failed", error: error.message });
  } catch (writeError) {
    log("error", {
      outcome: "pause_write_failed",
      error: writeError instanceof Error ? writeError.message : String(writeError),
    });
  }

  const reported: string[] = [];
  for (const provider of providers) {
    const sent = await notifyOperator(
      supabase,
      {
        key: `llm-billing:${provider}`,
        period: day,
        level: "fatal",
        headline: `LLM billing refused: ${provider} cannot pay`,
        detail,
        fingerprint: ["llm-billing", provider],
        tags: {
          llm_billing: provider,
          source: context.source,
          ...(context.jobType ? { job_type: context.jobType } : {}),
          ...(context.step ? { step: context.step } : {}),
        },
        extra: { providers, job_id: context.jobId, paused_until: pausedUntil.toISOString() },
        provider,
        kind: "billing",
        channels: { sentry: true, deliver: false },
      },
      now
    );
    if (sent.sentry) reported.push(provider);
  }

  const email = llmBillingAlertEmail({ providers, detail, pausedUntil, source: context.source });
  const delivered = await notifyOperator(
    supabase,
    {
      key: "llm-billing:email",
      period: day,
      level: "fatal",
      headline: `LLM billing refused (${providers.join(" and ")}): generation is paused until ${pausedUntil.toISOString()}`,
      detail,
      fingerprint: ["llm-billing", "email"],
      provider: providers.join("+"),
      kind: "billing",
      email,
      channels: { sentry: false, deliver: true },
    },
    now
  );
  const emailed = delivered.emailed;

  log("error", {
    outcome: "paused",
    providers,
    paused_until: pausedUntil.toISOString(),
    source: context.source,
    job_id: context.jobId,
    job_type: context.jobType,
    step: context.step,
    reported,
    emailed,
  });

  return { pausedUntil, reported, emailed };
}

/**
 * For a cron that enqueues LLM work: the pause, logged with the reason when
 * it holds, so a skipped sweep says why in the function logs.
 */
export async function skipWhileLlmPaused(
  supabase: SupabaseClient,
  cron: string,
  now = new Date()
): Promise<Date | null> {
  const until = await llmPausedUntil(supabase, now);
  if (until) {
    log("warn", { outcome: "cron_skipped", cron, paused_until: until.toISOString() });
  }
  return until;
}
