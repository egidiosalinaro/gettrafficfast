import { afterEach, describe, expect, it, vi } from "vitest";
import { fallbackOnlyAtBuild, isBuildPhase } from "@/lib/blog/build-phase";

/**
 * A failed blog read renders an empty page only while building; after
 * that it throws, so Next.js keeps the last good page instead of caching
 * an empty blog, a sitemap without posts or a 404 for a live post.
 */

const phase = process.env.NEXT_PHASE;
afterEach(() => {
  if (phase === undefined) delete process.env.NEXT_PHASE;
  else process.env.NEXT_PHASE = phase;
});

describe("fallbackOnlyAtBuild", () => {
  it("returns the fallback during next build", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.NEXT_PHASE = "phase-production-build";
    expect(isBuildPhase()).toBe(true);
    expect(fallbackOnlyAtBuild(new Error("no database"), [], "test")).toEqual([]);
  });

  it("throws at run time", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    delete process.env.NEXT_PHASE;
    expect(() => fallbackOnlyAtBuild(new Error("no database"), [], "test")).toThrow("no database");
  });
});
