import { afterEach, describe, expect, it, vi } from "vitest";
import { getSerpProvider, resolveSerpProvider, selectSerpProvider, setSerpProvider } from "@/lib/providers/serp/registry";

/** Which SERP vendor an environment selects. Keys here are placeholders. */

afterEach(() => {
  setSerpProvider(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("selectSerpProvider", () => {
  it("picks nothing without a key", () => {
    expect(selectSerpProvider({})).toBeNull();
    expect(selectSerpProvider({ BRAVE_SEARCH_API_KEY: "  ", SERPER_API_KEY: "" })).toBeNull();
  });

  it("unset, prefers Brave when its key is set, else Serper", () => {
    expect(selectSerpProvider({ BRAVE_SEARCH_API_KEY: "b", SERPER_API_KEY: "s" })).toBe("brave");
    expect(selectSerpProvider({ BRAVE_SEARCH_API_KEY: "b" })).toBe("brave");
    expect(selectSerpProvider({ SERPER_API_KEY: "s" })).toBe("serper");
  });

  it("honours SERP_PROVIDER, in any case, and uses only the vendor it names", () => {
    expect(selectSerpProvider({ SERP_PROVIDER: "serper", BRAVE_SEARCH_API_KEY: "b", SERPER_API_KEY: "s" })).toBe("serper");
    expect(selectSerpProvider({ SERP_PROVIDER: " Brave ", BRAVE_SEARCH_API_KEY: "b", SERPER_API_KEY: "s" })).toBe("brave");
    expect(selectSerpProvider({ SERP_PROVIDER: "brave", SERPER_API_KEY: "s" })).toBeNull();
    expect(selectSerpProvider({ SERP_PROVIDER: "serper", BRAVE_SEARCH_API_KEY: "b" })).toBeNull();
  });

  it("reads an unknown SERP_PROVIDER as unset, and says so in the log", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(selectSerpProvider({ SERP_PROVIDER: "bing", SERPER_API_KEY: "s" })).toBe("serper");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("serp.unknown_provider"));
  });

  it("keeps each vendor's kill switch: off despite its key", () => {
    expect(selectSerpProvider({ BRAVE_SEARCH_API_KEY: "b", BRAVE_SEARCH_ENABLED: "false", SERPER_API_KEY: "s" })).toBe("serper");
    expect(selectSerpProvider({ SERPER_API_KEY: "s", SERPER_ENABLED: "off" })).toBeNull();
    expect(selectSerpProvider({ SERP_PROVIDER: "brave", BRAVE_SEARCH_API_KEY: "b", BRAVE_SEARCH_ENABLED: "0" })).toBeNull();
    expect(selectSerpProvider({ BRAVE_SEARCH_API_KEY: "b", BRAVE_SEARCH_ENABLED: "true" })).toBe("brave");
  });
});

describe("resolveSerpProvider", () => {
  it("builds the selected vendor", () => {
    expect(resolveSerpProvider({ BRAVE_SEARCH_API_KEY: "b" })?.name).toBe("brave");
    expect(resolveSerpProvider({ SERPER_API_KEY: "s" })?.name).toBe("serper");
    expect(resolveSerpProvider({})).toBeNull();
  });
});

describe("getSerpProvider", () => {
  it("reads the process environment once and caches the answer", () => {
    vi.stubEnv("SERP_PROVIDER", "");
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "b");
    vi.stubEnv("SERPER_API_KEY", "s");
    expect(getSerpProvider()?.name).toBe("brave");
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "");
    expect(getSerpProvider()?.name).toBe("brave");
    setSerpProvider(undefined);
    expect(getSerpProvider()?.name).toBe("serper");
  });
});
