import { signatureHeaders } from "@/lib/publishing/webhook-signature";

/**
 * The operator's webhook: one POST per alert to `OPERATOR_ALERT_WEBHOOK_URL`,
 * signed like a publishing delivery when `OPERATOR_ALERT_WEBHOOK_SECRET` is
 * set (lib/publishing/webhook-signature.ts, v1 and v2 headers over the raw
 * body). The body carries `text` (Slack) and `content` (Discord) beside the
 * structured fields, so a chat webhook shows the alert as it is.
 *
 * It is the channel that does not depend on Resend, so an alert about email
 * itself still arrives. The URL comes from the operator's environment, never
 * from a customer, so it is fetched without `safeFetch`: an operator may
 * point it at a host on their own network (ntfy on a LAN). Never throws.
 */

export const OPERATOR_WEBHOOK_TIMEOUT_MS = 5_000;

export interface OperatorWebhookPayload {
  key: string;
  level: string;
  headline: string;
  detail: string;
  provider: string | null;
  kind: string | null;
  at: string;
  site: string;
}

type Env = Record<string, string | undefined>;

export function operatorWebhookUrl(env: Env = process.env): string | null {
  const url = env.OPERATOR_ALERT_WEBHOOK_URL?.trim();
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** The raw body sent, exported so a receiver's verification can be tested against it. */
export function operatorWebhookBody(payload: OperatorWebhookPayload): string {
  const text = `[GetTrafficFast] ${payload.headline}\n${payload.detail}`.slice(0, 1900);
  return JSON.stringify({ text, content: text, ...payload });
}

export async function postOperatorWebhook(
  payload: OperatorWebhookPayload,
  options: { env?: Env; fetchImpl?: typeof fetch; nowMs?: number } = {}
): Promise<boolean> {
  const env = options.env ?? process.env;
  const url = operatorWebhookUrl(env);
  if (!url) return false;
  const body = operatorWebhookBody(payload);
  const secret = env.OPERATOR_ALERT_WEBHOOK_SECRET?.trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OPERATOR_WEBHOOK_TIMEOUT_MS);
  try {
    const response = await (options.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(secret ? signatureHeaders(secret, body, options.nowMs) : {}),
      },
      body,
      signal: controller.signal,
    });
    if (!response.ok) {
      console.error(
        JSON.stringify({ level: "error", event: "operator_alert.webhook_failed", key: payload.key, status: response.status })
      );
      return false;
    }
    return true;
  } catch (err) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "operator_alert.webhook_failed",
        key: payload.key,
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return false;
  } finally {
    clearTimeout(timer);
  }
}
