/**
 * Why a paid provider refused a call, in the terms the operator acts on. One
 * classifier for every vendor, so "the account cannot pay" means the same
 * thing for the model, the images, the SERP, the answer engines, X and email
 * (docs/AGENT_RUNTIME.md, "Operator alerts").
 *
 *   billing    — the account cannot pay: a 402, a depleted prepaid balance, a
 *                hard billing or spend limit. Stays until someone tops up.
 *   quota      — a plan quota that resets on its own (YouTube's daily units,
 *                Resend's daily or monthly sends).
 *   auth       — 401/403 that is not a quota: the key is wrong or revoked.
 *   rate_limit — 429 without a billing or quota word: slow down and retry.
 *   transient  — 5xx or no answer in time.
 *   other      — anything else (a bad request, a schema miss).
 *
 * Detection only, read from the status and the vendor's own words (AGENTS.md
 * §16 allows a regex to detect). No vendor's error decides anything here
 * beyond the kind; the callers decide what to skip and whom to tell.
 */

export type ProviderFailureKind = "billing" | "quota" | "auth" | "rate_limit" | "transient" | "other";

/** The kinds the operator has to act on: someone tops up, upgrades or fixes a key. */
export const OPERATOR_FAILURE_KINDS: readonly ProviderFailureKind[] = ["billing", "quota", "auth"];

/**
 * An account that cannot pay, in any of the ways the vendors word it: Gemini
 * ("credits are depleted", "prepayment credits"), Claude ("credit balance is
 * too low", a workspace spend limit), OpenAI (`insufficient_quota`,
 * `billing_hard_limit_reached`), Serper ("not enough credits"), X
 * ("CreditsDepleted", a usage or spend cap).
 */
export const BILLING_TEXT =
  /credits?\s*(?:are\s*|have\s*been\s*)?depleted|creditsdepleted|prepayment credits|insufficient\s*credits|not enough credits|payment\s*required|billing_hard_limit_reached|billing_not_active|insufficient_quota|credit balance is too low|account cannot pay|usage\s*cap|spend\s*cap|enforced_spend_limit_reached|reached your specified (?:workspace )?API usage limits/i;

/** A quota that resets by itself: YouTube's units, Resend's sends, Brave's month. */
export const QUOTA_TEXT = /quotaExceeded|dailyLimitExceeded|daily_quota_exceeded|monthly_quota_exceeded|QUOTA_LIMITED/i;

/** A key refused without a 401/403: Brave answers an invalid token with a 422. */
const AUTH_TEXT = /SUBSCRIPTION_TOKEN_INVALID/i;

const RATE_TEXT = /rate limit|too many requests/i;

const TRANSIENT_TEXT = /timed out|did not answer in time|ETIMEDOUT|ECONNRESET|socket hang up/i;

export function isBillingText(text: string): boolean {
  return BILLING_TEXT.test(text);
}

export function classifyProviderFailure(input: { status?: number | null; message: string }): ProviderFailureKind {
  const status = typeof input.status === "number" ? input.status : null;
  const message = input.message ?? "";
  if (status === 402 || BILLING_TEXT.test(message)) return "billing";
  if (QUOTA_TEXT.test(message)) return "quota";
  // GitHub answers a rate limit with a 403.
  if ((status === 403 || status === 429) && RATE_TEXT.test(message)) return "rate_limit";
  if (status === 401 || status === 403 || AUTH_TEXT.test(message)) return "auth";
  if (status === 429) return "rate_limit";
  if ((status !== null && status >= 500) || TRANSIENT_TEXT.test(message)) return "transient";
  return "other";
}

/**
 * The status and message of a caught error, looking through `cause` when the
 * error wraps a vendor's (web-search discovery wraps the SERP provider's).
 */
export function failureSignal(err: unknown): { status: number | null; message: string } {
  const messages: string[] = [];
  let status: number | null = null;
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof Error) messages.push(current.message);
    else if (depth === 0) messages.push(String(current));
    if (status === null && typeof current === "object" && "status" in current) {
      const value = (current as { status: unknown }).status;
      if (typeof value === "number") status = value;
    }
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : undefined;
  }
  return { status, message: messages.join(" ") };
}

export function classifyError(err: unknown): ProviderFailureKind {
  return classifyProviderFailure(failureSignal(err));
}

// ── Failures the provider layer saw but nobody above it was told ────────────

/**
 * A refusal the caller never sees because the layer recovered from it: the
 * primary model refused for billing and the fallback answered. The provider
 * layer has no database and no channel, so it hands the refusal to whoever
 * registered an observer (lib/alerts/provider-failure.ts, registered at
 * server start in instrumentation.ts). No observer: nothing happens.
 */
export interface ObservedProviderFailure {
  /** The provider id: "gemini", "anthropic", … */
  provider: string;
  kind: ProviderFailureKind;
  /** Which part of the platform called it: "llm", "images", … */
  surface: string;
  message: string;
  /** Who answered instead, when someone did. */
  recoveredBy?: string;
}

type Observer = (failure: ObservedProviderFailure) => Promise<void> | void;

// On globalThis rather than in module state: the server bundles
// instrumentation.ts apart from the routes, and a module-level variable set
// there may be a different instance from the one a route reads.
const OBSERVER = Symbol.for("gettrafficfast.providerFailureObserver");
type ObserverHolder = { [OBSERVER]?: Observer | null };

export function setProviderFailureObserver(next: Observer | null): void {
  (globalThis as ObserverHolder)[OBSERVER] = next;
}

/** Hands the failure to the observer and waits for it. Never throws. */
export async function observeProviderFailure(failure: ObservedProviderFailure): Promise<void> {
  const observer = (globalThis as ObserverHolder)[OBSERVER];
  if (!observer) return;
  try {
    await observer(failure);
  } catch (err) {
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "provider_failure.observer_failed",
        provider: failure.provider,
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }
}
