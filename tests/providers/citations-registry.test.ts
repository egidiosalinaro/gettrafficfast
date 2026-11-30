import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCitationProviders, setCitationProviders } from "@/lib/providers/citations/registry";
import { notAskedEngines, toAnswerEngines } from "@/components/landing/engines";

/** An engine without its switch or key is not in the list, so no screen can show it as 0%. */

describe("getCitationProviders", () => {
  const ENV = ["CITATIONS_CHATGPT", "OPENAI_API_KEY", "CITATIONS_CLAUDE", "ANTHROPIC_API_KEY", "CITATIONS_GEMINI", "GEMINI_API_KEY", "CITATIONS_PERPLEXITY", "PERPLEXITY_API_KEY"];
  beforeEach(() => {
    setCitationProviders(undefined);
    for (const name of ENV) vi.stubEnv(name, "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setCitationProviders(undefined);
  });

  it("is empty without keys, so no screen can show an engine", () => {
    expect(getCitationProviders()).toEqual([]);
  });

  it("turns each engine on by its key alone, ChatGPT first", () => {
    vi.stubEnv("OPENAI_API_KEY", "fictional");
    vi.stubEnv("ANTHROPIC_API_KEY", "fictional");
    vi.stubEnv("GEMINI_API_KEY", "fictional");
    vi.stubEnv("PERPLEXITY_API_KEY", "fictional");
    expect(getCitationProviders().map((p) => p.name)).toEqual(["chatgpt", "claude", "gemini", "perplexity"]);
  });

  it("hides an engine without its key, whatever the switch says", () => {
    vi.stubEnv("CITATIONS_CHATGPT", "true");
    vi.stubEnv("GEMINI_API_KEY", "fictional");
    expect(getCitationProviders().map((p) => p.name)).toEqual(["gemini"]);
  });

  it("an old CITATIONS_GEMINI=true still reads as on; false turns an engine off", () => {
    vi.stubEnv("GEMINI_API_KEY", "fictional");
    vi.stubEnv("CITATIONS_GEMINI", "true");
    vi.stubEnv("ANTHROPIC_API_KEY", "fictional");
    vi.stubEnv("CITATIONS_CLAUDE", "false");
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
