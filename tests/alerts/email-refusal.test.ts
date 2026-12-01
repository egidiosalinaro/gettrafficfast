import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Resend refusing for its quota, billing or the key is reported to the
 * operator as a provider failure of "resend", which the dispatcher never
 * emails about. Any other refusal stays a log line.
 */

const reports = vi.hoisted(() => ({ calls: [] as Array<{ provider: string; kind: string; surface: string }> }));
vi.mock("@/lib/alerts/provider-failure", () => ({
  reportProviderFailure: async (_client: unknown, report: { provider: string; kind: string; surface: string }) => {
    reports.calls.push(report);
    return null;
  },
}));

import { sendNotificationEmail } from "@/lib/notifications/email";

let quiet: Array<ReturnType<typeof vi.spyOn>>;

beforeEach(() => {
  reports.calls.length = 0;
  vi.stubEnv("RESEND_API_KEY", "re_test_fictional");
  quiet = (["log", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  quiet.forEach((spy) => spy.mockRestore());
});

describe("sendNotificationEmail when Resend refuses", () => {
  it("reports a used-up quota as the operator's, and still returns false", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"name":"daily_quota_exceeded","message":"You have reached your daily email sending quota."}', { status: 429 })));
    expect(await sendNotificationEmail({ to: "someone@example.test", subject: "s", html: "h" })).toBe(false);
    expect(reports.calls).toEqual([expect.objectContaining({ provider: "resend", kind: "quota", surface: "email" })]);
  });

  it("reports a refused key, and not a rate limit or a bad request", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"name":"invalid_api_key"}', { status: 401 })));
    await sendNotificationEmail({ to: "someone@example.test", subject: "s", html: "h" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"name":"rate_limit_exceeded"}', { status: 429 })));
    await sendNotificationEmail({ to: "someone@example.test", subject: "s", html: "h" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"name":"validation_error"}', { status: 422 })));
    await sendNotificationEmail({ to: "someone@example.test", subject: "s", html: "h" });
    expect(reports.calls.map((c) => c.kind)).toEqual(["auth"]);
  });
});
