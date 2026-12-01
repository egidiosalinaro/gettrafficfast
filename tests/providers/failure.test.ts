import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyError,
  classifyProviderFailure,
  failureSignal,
  observeProviderFailure,
  setProviderFailureObserver,
} from "@/lib/providers/failure";
import { SerpProviderError } from "@/lib/providers/serp/types";
import { DiscoveryProviderError } from "@/lib/providers/discovery/types";
import { CitationProviderError } from "@/lib/providers/citations/types";
import { VideoProviderError } from "@/lib/providers/video/types";
import { ImageProviderError, imageFailureKind } from "@/lib/providers/images/types";
import { classifyXFailure } from "@/lib/providers/x/api";

/**
 * One classifier for every paid provider. The bodies below are invented in
 * the vendors' shapes; what is pinned is the kind each one is read as, and
 * the confusions that would page the operator for nothing (a rate limit) or
 * hide a balance to top up (a 400 that says "not enough credits").
 */

describe("classifyProviderFailure", () => {
  it("reads an account that cannot pay as billing, whatever the status", () => {
    const cases: Array<[number | null, string]> = [
      [402, "Payment Required"],
      [429, "Your prepayment credits are depleted. Manage billing in the console."],
      [400, '{"message":"Not enough credits"}'],
      [429, '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}'],
      [400, '{"error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the API."}}'],
      [402, '{"title":"CreditsDepleted"}'],
      [401, '{"error":{"message":"insufficient_quota"}}'],
      [400, "billing_hard_limit_reached"],
    ];
    for (const [status, message] of cases) {
      expect(classifyProviderFailure({ status, message }), message).toBe("billing");
    }
  });

  it("tells a rate limit apart from a quota that resets and from billing", () => {
    expect(classifyProviderFailure({ status: 429, message: "Too Many Requests" })).toBe("rate_limit");
    expect(
      classifyProviderFailure({ status: 429, message: "Resource exhausted: you exceeded your current quota, check your plan and billing details" })
    ).toBe("rate_limit");
    expect(classifyProviderFailure({ status: 429, message: '{"name":"daily_quota_exceeded"}' })).toBe("quota");
    expect(classifyProviderFailure({ status: 429, message: '{"name":"monthly_quota_exceeded"}' })).toBe("quota");
  });

  it("tells a used-up YouTube quota apart from a refused key", () => {
    expect(classifyProviderFailure({ status: 403, message: '{"error":{"errors":[{"reason":"quotaExceeded"}]}}' })).toBe("quota");
    expect(classifyProviderFailure({ status: 403, message: '{"error":{"errors":[{"reason":"forbidden"}]}}' })).toBe("auth");
    expect(classifyProviderFailure({ status: 401, message: "Unauthorized" })).toBe("auth");
    expect(classifyProviderFailure({ status: 403, message: "API rate limit exceeded for 203.0.113.9" })).toBe("rate_limit");
  });

  it("reads outages and the rest as nothing the operator must act on", () => {
    expect(classifyProviderFailure({ status: 503, message: "Service Unavailable" })).toBe("transient");
    expect(classifyProviderFailure({ status: null, message: "request timed out" })).toBe("transient");
    expect(classifyProviderFailure({ status: 400, message: "bad request: q is required" })).toBe("other");
  });
});

describe("failureSignal", () => {
  it("reads the status and the words of the wrapped vendor error", () => {
    const serp = new SerpProviderError('Serper search failed (400): {"message":"Not enough credits"}', "serper", undefined, {
      status: 400,
    });
    const wrapped = new DiscoveryProviderError('Web search failed for scope "reddit": …', "web-search", serp, { status: 400 });
    expect(failureSignal(wrapped).status).toBe(400);
    expect(classifyError(wrapped)).toBe("billing");
  });

  it("reads each provider's own error class", () => {
    expect(classifyError(new CitationProviderError("Perplexity failed (402): {}", "perplexity", undefined, { status: 402 }))).toBe(
      "billing"
    );
    expect(classifyError(new VideoProviderError("YouTube search failed (403): quotaExceeded", "youtube", undefined, { status: 403 }))).toBe(
      "quota"
    );
    expect(classifyError("a string")).toBe("other");
  });
});

describe("the old helpers read the shared words", () => {
  it("images and X keep their semantics", () => {
    expect(imageFailureKind(new ImageProviderError("refused (402)", "imagen", undefined, { status: 402 }))).toBe("billing");
    expect(imageFailureKind(new ImageProviderError("rate limited (429): slow down", "imagen", undefined, { status: 429 }))).toBe(
      "error"
    );
    expect(classifyXFailure(402, "{}", null).kind).toBe("billing");
    expect(classifyXFailure(429, '{"title":"Too Many Requests"}', null).kind).toBe("rate_limit");
    expect(classifyXFailure(403, '{"title":"Forbidden"}', null).kind).toBe("configuration");
  });
});

describe("the provider failure observer", () => {
  afterEach(() => setProviderFailureObserver(null));

  it("does nothing without an observer and never throws with one that fails", async () => {
    await expect(observeProviderFailure({ provider: "gemini", kind: "billing", surface: "llm", message: "x" })).resolves.toBeUndefined();
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    setProviderFailureObserver(() => {
      throw new Error("boom");
    });
    await expect(observeProviderFailure({ provider: "gemini", kind: "billing", surface: "llm", message: "x" })).resolves.toBeUndefined();
    quiet.mockRestore();
  });
});
