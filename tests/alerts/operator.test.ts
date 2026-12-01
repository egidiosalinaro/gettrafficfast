import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * The operator hears once per (key, period) on every configured channel,
 * none of which can break the caller. Email and webhook need the dedupe
 * row, stop at the daily cap, and email is never used to report email.
 */

const sentry = vi.hoisted(() => ({ messages: [] as Array<{ message: string; options: Record<string, unknown> }> }));
vi.mock("@sentry/nextjs", () => ({
  captureMessage: (message: string, options: Record<string, unknown>) => {
    sentry.messages.push({ message, options });
  },
  captureException: () => {},
}));

const emails = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string; html: string }>, to: "ops@example.test" as string | null }));
vi.mock("@/lib/notifications/email", () => ({
  operatorEmailAddress: () => emails.to,
  sendNotificationEmail: async (input: { to: string; subject: string; html: string }) => {
    emails.sent.push(input);
    return true;
  },
}));

import { claimDailyAlert, notifyOperator, operatorAlertMaxPerDay, type OperatorAlert } from "@/lib/alerts/operator";
import { operatorWebhookBody, postOperatorWebhook } from "@/lib/alerts/webhook";
import { signPayload, verifyTimestamped } from "@/lib/publishing/webhook-signature";

const NOW = new Date("2031-03-04T10:00:00Z");

function alert(overrides: Partial<OperatorAlert> = {}): OperatorAlert {
  return {
    key: "provider:serper:billing",
    period: "2031-03-04",
    level: "fatal",
    headline: "serper (serp) refused for billing: the account cannot pay",
    detail: 'Serper search failed (400): {"message":"Not enough credits"}',
    fingerprint: ["provider-alert", "serper", "billing"],
    provider: "serper",
    kind: "billing",
    ...overrides,
  };
}

let db: FakeSupabase;
const supabase = () => db as unknown as SupabaseClient;
let fetchMock: ReturnType<typeof vi.fn>;
let quiet: Array<ReturnType<typeof vi.spyOn>>;

beforeEach(() => {
  sentry.messages.length = 0;
  emails.sent.length = 0;
  emails.to = "ops@example.test";
  db = new FakeSupabase({ operator_alerts: [] });
  fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  quiet = (["log", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  quiet.forEach((spy) => spy.mockRestore());
});

describe("notifyOperator", () => {
  it("sends once per key and period, on Sentry and email, and logs the alert", async () => {
    const first = await notifyOperator(supabase(), alert(), NOW);
    const second = await notifyOperator(supabase(), alert(), NOW);

    expect(first).toMatchObject({ claimed: true, sentry: true, emailed: true, webhook: false, capped: false });
    expect(second).toMatchObject({ claimed: false, sentry: false, emailed: false });
    expect(sentry.messages).toHaveLength(1);
    expect(sentry.messages[0].options).toMatchObject({ level: "fatal", fingerprint: ["provider-alert", "serper", "billing"] });
    expect(emails.sent).toHaveLength(1);
    expect(emails.sent[0].subject).toContain("refused for billing");
    expect(emails.sent[0].html).toContain("Not enough credits");
    const logged = (quiet[2].mock.calls as unknown[][])
      .map((c) => String(c[0]))
      .find((line) => line.includes('"event":"operator_alert"'));
    expect(logged).toContain('"outcome":"alerted"');

    // A new period is a new alert.
    await notifyOperator(supabase(), alert({ period: "2031-03-05" }), new Date("2031-03-05T01:00:00Z"));
    expect(emails.sent).toHaveLength(2);
  });

  it("sends Sentry only when the dedupe cannot be written, and never throws", async () => {
    const broken = {
      from: () => {
        throw new Error("relation operator_alerts does not exist");
      },
    } as unknown as SupabaseClient;
    vi.stubEnv("OPERATOR_ALERT_WEBHOOK_URL", "https://hooks.example.test/alerts");

    const outcome = await notifyOperator(broken, alert(), NOW);
    expect(outcome).toMatchObject({ claimed: null, sentry: true, emailed: false, webhook: false });
    expect(sentry.messages).toHaveLength(1);
    expect(emails.sent).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();

    const without = await notifyOperator(null, alert(), NOW);
    expect(without).toMatchObject({ claimed: null, sentry: true, emailed: false });
  });

  it("never emails an alert about the email provider, and still posts the webhook", async () => {
    vi.stubEnv("OPERATOR_ALERT_WEBHOOK_URL", "https://hooks.example.test/alerts");
    const outcome = await notifyOperator(
      supabase(),
      alert({ key: "provider:resend:quota", provider: "resend", kind: "quota", level: "warning", headline: "resend (email): the plan's quota is used up" }),
      NOW
    );
    expect(outcome).toMatchObject({ claimed: true, emailed: false, webhook: true });
    expect(emails.sent).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("with no email address and no webhook, logs and tells Sentry", async () => {
    emails.to = null;
    const outcome = await notifyOperator(supabase(), alert(), NOW);
    expect(outcome).toMatchObject({ claimed: true, sentry: true, emailed: false, webhook: false });
  });

  it("stops email and webhook for the day at OPERATOR_ALERT_MAX_PER_DAY, Sentry goes on", async () => {
    vi.stubEnv("OPERATOR_ALERT_MAX_PER_DAY", "2");
    vi.stubEnv("OPERATOR_ALERT_WEBHOOK_URL", "https://hooks.example.test/alerts");
    for (const provider of ["serper", "perplexity", "chatgpt"]) {
      await notifyOperator(supabase(), alert({ key: `provider:${provider}:billing`, provider }), NOW);
    }
    expect(sentry.messages).toHaveLength(3);
    expect(emails.sent).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("honours the channels an alert asks for", async () => {
    const sentryOnly = await notifyOperator(supabase(), alert({ channels: { sentry: true, deliver: false } }), NOW);
    expect(sentryOnly).toMatchObject({ sentry: true, emailed: false });
    const deliverOnly = await notifyOperator(supabase(), alert({ key: "other", channels: { sentry: false, deliver: true } }), NOW);
    expect(deliverOnly).toMatchObject({ sentry: false, emailed: true });
    expect(sentry.messages).toHaveLength(1);
  });

  it("reads the daily cap as a whole number, else the default", () => {
    expect(operatorAlertMaxPerDay({})).toBe(10);
    expect(operatorAlertMaxPerDay({ OPERATOR_ALERT_MAX_PER_DAY: "0" })).toBe(0);
    expect(operatorAlertMaxPerDay({ OPERATOR_ALERT_MAX_PER_DAY: "3" })).toBe(3);
    expect(operatorAlertMaxPerDay({ OPERATOR_ALERT_MAX_PER_DAY: "lots" })).toBe(10);
    expect(operatorAlertMaxPerDay({ OPERATOR_ALERT_MAX_PER_DAY: "-1" })).toBe(10);
  });

  it("claimDailyAlert is the dedupe: true, then false", async () => {
    expect(await claimDailyAlert(supabase(), "k", "2031-03-04", "d", NOW)).toBe(true);
    expect(await claimDailyAlert(supabase(), "k", "2031-03-04", "d", NOW)).toBe(false);
  });
});

describe("the operator webhook", () => {
  const payload = {
    key: "provider:serper:billing",
    level: "fatal",
    headline: "serper refused",
    detail: "Not enough credits",
    provider: "serper",
    kind: "billing",
    at: NOW.toISOString(),
    site: "https://app.example.test",
  };

  it("posts the chat-readable text and the fields, signed over the raw body when a secret is set", async () => {
    const env = { OPERATOR_ALERT_WEBHOOK_URL: "https://hooks.example.test/alerts", OPERATOR_ALERT_WEBHOOK_SECRET: "s3cret" };
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await postOperatorWebhook(payload, { env, fetchImpl, nowMs: NOW.getTime() })).toBe(true);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://hooks.example.test/alerts");
    const body = String(init.body);
    expect(body).toBe(operatorWebhookBody(payload));
    const parsed = JSON.parse(body);
    expect(parsed.text).toContain("serper refused");
    expect(parsed.content).toBe(parsed.text);
    expect(parsed.kind).toBe("billing");
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Signature"]).toBe(signPayload("s3cret", body));
    expect(verifyTimestamped(body, headers["X-GTF-Signature"], headers["X-GTF-Timestamp"], "s3cret", NOW.getTime()).ok).toBe(true);
  });

  it("sends no signature without a secret, nothing without a URL, and never throws", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    await postOperatorWebhook(payload, { env: { OPERATOR_ALERT_WEBHOOK_URL: "https://hooks.example.test/a" }, fetchImpl });
    expect((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers).not.toHaveProperty("X-Signature");

    expect(await postOperatorWebhook(payload, { env: {}, fetchImpl })).toBe(false);
    expect(await postOperatorWebhook(payload, { env: { OPERATOR_ALERT_WEBHOOK_URL: "not a url" }, fetchImpl })).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const failing = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(await postOperatorWebhook(payload, { env: { OPERATOR_ALERT_WEBHOOK_URL: "https://hooks.example.test/a" }, fetchImpl: failing })).toBe(false);
    const refused = vi.fn(async () => new Response("no", { status: 500 }));
    expect(await postOperatorWebhook(payload, { env: { OPERATOR_ALERT_WEBHOOK_URL: "https://hooks.example.test/a" }, fetchImpl: refused })).toBe(false);
  });
});
