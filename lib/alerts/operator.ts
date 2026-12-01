import type { SupabaseClient } from "@supabase/supabase-js";
import * as Sentry from "@sentry/nextjs";
import { operatorEmailAddress, sendNotificationEmail } from "@/lib/notifications/email";
import { SITE_URL } from "@/lib/site";
import { postOperatorWebhook } from "./webhook";

/**
 * The one way the platform tells its operator something is wrong on the
 * platform's side: a provider that cannot pay, a quota used up, a key
 * refused, a spend cap reached. Customers are never told this way; they see
 * their own sentence on the screen ("delayed", "images skipped").
 *
 * One alert per (key, period), deduped by an insert into `operator_alerts`:
 * the caller whose row lands sends, every other caller that period does not.
 * Then, each channel independent and best effort, none of them throws:
 *
 *   - a structured log line, always: `{"event":"operator_alert",…}`, the
 *     fallback of a self-hoster who reads stdout;
 *   - Sentry `captureMessage` (when the DSN is set), fingerprinted, so it
 *     groups even when the dedupe could not be written;
 *   - an email to the operator (`OPERATOR_EMAIL`, default `CONTACT_EMAIL`),
 *     except for an alert about Resend itself;
 *   - a POST to `OPERATOR_ALERT_WEBHOOK_URL` when it is set.
 *
 * Email and webhook need the dedupe row: without it every tick would send
 * one, so an unwritable table means log and Sentry only. And they stop for
 * the day once `OPERATOR_ALERT_MAX_PER_DAY` alerts (default 10) were recorded
 * today, so one incident across six providers does not send thirty messages.
 */

export type OperatorAlertLevel = "fatal" | "error" | "warning";

export interface OperatorAlert {
  /** The dedupe key: `provider:<id>:<kind>`, `llm-billing:<provider>`, … */
  key: string;
  /** The dedupe period as a date, YYYY-MM-DD: today, or the 1st for a monthly alert. */
  period: string;
  level: OperatorAlertLevel;
  headline: string;
  detail: string;
  fingerprint: string[];
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  /** The provider the alert is about, when there is one. */
  provider?: string | null;
  kind?: string | null;
  /** The email to send; a plain one from the headline and the detail when absent. */
  email?: { subject: string; html: string };
  /** Which channels this alert uses beside the log. Both by default. */
  channels?: { sentry?: boolean; deliver?: boolean };
}

export interface OperatorAlertOutcome {
  /** True: this call sent it. False: already sent this period. Null: the dedupe could not be written. */
  claimed: boolean | null;
  sentry: boolean;
  emailed: boolean;
  webhook: boolean;
  /** Email and webhook held back by the daily cap. */
  capped: boolean;
}

/** The provider whose failure cannot be told by email: it is the email. */
export const EMAIL_PROVIDER = "resend";

export const DEFAULT_OPERATOR_ALERT_MAX_PER_DAY = 10;

type Env = Record<string, string | undefined>;

function log(level: "info" | "warn" | "error", fields: Record<string, unknown>) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event: "operator_alert", ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** `OPERATOR_ALERT_MAX_PER_DAY`: a whole number ≥ 0, else the default. */
export function operatorAlertMaxPerDay(env: Env = process.env): number {
  const raw = env.OPERATOR_ALERT_MAX_PER_DAY?.trim();
  if (!raw) return DEFAULT_OPERATOR_ALERT_MAX_PER_DAY;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : DEFAULT_OPERATOR_ALERT_MAX_PER_DAY;
}

/**
 * Claims the alert for `key` in `day`. True when this caller is the first,
 * false when it was already sent, null when the dedupe could not be written.
 */
export async function claimDailyAlert(
  supabase: SupabaseClient,
  key: string,
  day: string,
  detail: string,
  now: Date = new Date()
): Promise<boolean | null> {
  try {
    const { data, error } = await supabase
      .from("operator_alerts")
      .upsert(
        { alert_key: key, day, detail: detail.slice(0, 1000), sent_at: now.toISOString() },
        { onConflict: "alert_key,day", ignoreDuplicates: true }
      )
      .select("alert_key");
    if (error) {
      log("warn", { outcome: "alert_dedupe_failed", key, error: error.message });
      return null;
    }
    return Array.isArray(data) && data.length > 0;
  } catch (err) {
    log("warn", { outcome: "alert_dedupe_failed", key, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Alerts recorded since the start of today (UTC); null when the table cannot be read. */
async function alertsRecordedToday(supabase: SupabaseClient, now: Date): Promise<number | null> {
  try {
    const { count, error } = await supabase
      .from("operator_alerts")
      .select("alert_key", { count: "exact", head: true })
      .gte("sent_at", `${utcDay(now)}T00:00:00.000Z`);
    if (error || typeof count !== "number") return null;
    return count;
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function plainEmail(alert: OperatorAlert): { subject: string; html: string } {
  return {
    subject: `[GetTrafficFast] ${alert.headline}`,
    html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111">
  <h2 style="margin:0 0 16px">${escapeHtml(alert.headline)}</h2>
  <p>Customers are not told: the step is skipped for them and the rest of the work goes on.</p>
  <p style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:12px;font-size:13px;color:#991b1b">${escapeHtml(alert.detail.slice(0, 1000))}</p>
  <p style="font-size:12px;color:#888">One message per period for this alert (key <code>${escapeHtml(alert.key)}</code>).</p>
</div>`,
  };
}

/**
 * Sends the alert on every configured channel, once per (key, period).
 * `supabase` must be the service role (the table is not a person's to
 * write); null runs without the dedupe: log and Sentry only. Never throws.
 */
export async function notifyOperator(
  supabase: SupabaseClient | null,
  alert: OperatorAlert,
  now: Date = new Date()
): Promise<OperatorAlertOutcome> {
  const outcome: OperatorAlertOutcome = { claimed: null, sentry: false, emailed: false, webhook: false, capped: false };
  try {
    outcome.claimed = supabase ? await claimDailyAlert(supabase, alert.key, alert.period, alert.detail, now) : null;
    if (outcome.claimed === false) return outcome;

    const useSentry = alert.channels?.sentry ?? true;
    const deliver = (alert.channels?.deliver ?? true) && outcome.claimed === true;

    if (useSentry) {
      Sentry.captureMessage(alert.headline, {
        level: alert.level,
        fingerprint: alert.fingerprint,
        ...(alert.tags ? { tags: alert.tags } : {}),
        extra: { ...alert.extra, alert_key: alert.key, detail: alert.detail.slice(0, 1000) },
      });
      outcome.sentry = true;
    }

    if (deliver && supabase) {
      const max = operatorAlertMaxPerDay();
      const today = await alertsRecordedToday(supabase, now);
      // An unreadable count is not a reason to stay silent: the dedupe held.
      outcome.capped = today !== null && today > max;
    }

    if (deliver && !outcome.capped) {
      const to = alert.provider === EMAIL_PROVIDER ? null : operatorEmailAddress();
      if (to) {
        outcome.emailed = await sendNotificationEmail({ to, ...(alert.email ?? plainEmail(alert)) });
      }
      outcome.webhook = await postOperatorWebhook({
        key: alert.key,
        level: alert.level,
        headline: alert.headline,
        detail: alert.detail.slice(0, 1000),
        provider: alert.provider ?? null,
        kind: alert.kind ?? null,
        at: now.toISOString(),
        site: SITE_URL,
      });
    }

    log(alert.level === "warning" ? "warn" : "error", {
      outcome: "alerted",
      key: alert.key,
      period: alert.period,
      level: alert.level,
      provider: alert.provider ?? null,
      kind: alert.kind ?? null,
      headline: alert.headline,
      detail: alert.detail.slice(0, 300),
      dedupe: outcome.claimed === null ? "unavailable" : "claimed",
      sentry: outcome.sentry,
      emailed: outcome.emailed,
      webhook: outcome.webhook,
      capped: outcome.capped,
    });
  } catch (err) {
    log("error", { outcome: "alert_failed", key: alert.key, error: err instanceof Error ? err.message : String(err) });
  }
  return outcome;
}
