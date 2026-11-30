import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCitationProviders, setCitationProviders } from "@/lib/providers/citations/registry";
import { notAskedEngines, toAnswerEngines } from "@/components/landing/engines";

/** An engine without its switch or key is not in the list, so no screen can show it as 0%. */

describe("getCitationProviders", () => {
  beforeEach(() => {
    setCitationProviders(undefined);
    for (const name of ["CITATIONS_CHATGPT", "OPENAI_API_KEY", "CITATIONS_CLAUDE", "ANTHROPIC_API_KEY", "CITATIONS_GEMINI", "GEMINI_API_KEY", "PERPLEXITY_API_KEY"]) {
      vi.stubEnv(name, "");
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setCitationProviders(undefined);
  });

  it("is empty when nothing is switched on, even with every key present", () => {
    vi.stubEnv("OPENAI_API_KEY", "fictional");
    vi.stubEnv("ANTHROPIC_API_KEY", "fictional");
    vi.stubEnv("GEMINI_API_KEY", "fictional");
    expect(getCitationProviders()).toEqual([]);
  });

  it("lists the switched-on engines, ChatGPT first", () => {
    vi.stubEnv("CITATIONS_CHATGPT", "true");
    vi.stubEnv("OPENAI_API_KEY", "fictional");
    vi.stubEnv("CITATIONS_CLAUDE", "true");
    vi.stubEnv("ANTHROPIC_API_KEY", "fictional");
    vi.stubEnv("CITATIONS_GEMINI", "true");
    vi.stubEnv("GEMINI_API_KEY", "fictional");
    expect(getCitationProviders().map((p) => p.name)).toEqual(["chatgpt", "claude", "gemini"]);
  });

  it("hides ChatGPT when its switch is on but the key is missing", () => {
    vi.stubEnv("CITATIONS_CHATGPT", "true");
    vi.stubEnv("CITATIONS_GEMINI", "true");
    vi.stubEnv("GEMINI_API_KEY", "fictional");
    expect(getCitationProviders().map((p) => p.name)).toEqual(["gemini"]);
  });
});

describe("the public wording", () => {
  it("keeps every engine the pages can name, and lists the rest as not asked", () => {
    expect(toAnswerEngines(["perplexity", "chatgpt", "unknown"])).toEqual(["chatgpt", "perplexity"]);
    expect(notAskedEngines(["gemini"])).toBe("ChatGPT, Claude, Perplexity, Copilot and Google AI Overviews");
    expect(notAskedEngines(["chatgpt", "claude", "gemini", "perplexity"])).toBe("Copilot and Google AI Overviews");
  });
});
