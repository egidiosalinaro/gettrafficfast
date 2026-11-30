import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateChatGptCost, isChatGptCitationsEnabled, parseChatGptResponse } from "@/lib/providers/citations/chatgpt";

/**
 * ChatGPT's sources are the url_citation annotations on the answer. A parser
 * that read the wrong field would find no sources, which reads exactly like
 * "not cited".
 */

const payload = {
  model: "gpt-5-mini-2026-01-01",
  output: [
    { type: "reasoning" },
    { type: "web_search_call" },
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: "Heat the pan, then oil it.",
          annotations: [
            { type: "url_citation", url: "https://www.example.com/seasoning?utm_source=openai", title: "Seasoning guide" },
            { type: "url_citation", url: "https://other.test/basics?ref=a&utm_source=openai", title: "Basics" },
            { type: "url_citation", url: "https://www.example.com/seasoning/", title: "Duplicate" },
            { type: "file_citation", url: "https://ignored.test/" },
            { type: "url_citation", url: "not a url" },
          ],
        },
      ],
    },
  ],
  usage: { input_tokens: 8_000, output_tokens: 1_000 },
};

describe("parseChatGptResponse", () => {
  it("reads the cited pages, without OpenAI's tracking tag, once each", () => {
    const answer = parseChatGptResponse("how to season a cast iron pan", payload);
    expect(answer.engine).toBe("chatgpt");
    expect(answer.answer).toBe("Heat the pan, then oil it.");
    expect(answer.sources).toEqual([
      { url: "https://www.example.com/seasoning", domain: "example.com", title: "Seasoning guide" },
      { url: "https://other.test/basics?ref=a", domain: "other.test", title: "Basics" },
    ]);
    expect(answer.model).toBe("gpt-5-mini-2026-01-01");
  });

  it("an answer without citations has no sources, never invented ones", () => {
    const answer = parseChatGptResponse("q", {
      output: [{ type: "message", content: [{ type: "output_text", text: "No idea.", annotations: [] }] }],
    });
    expect(answer.sources).toEqual([]);
    expect(answer.answer).toBe("No idea.");
  });

  it("estimates the search fee per call plus tokens", () => {
    expect(estimateChatGptCost(payload)).toBeCloseTo(0.01 + 0.002 + 0.002, 6);
    expect(estimateChatGptCost({ output: [] })).toBe(0);
  });
});

describe("isChatGptCitationsEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is on when the key is present, off without it, and off when the operator says false", () => {
    vi.stubEnv("CITATIONS_CHATGPT", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(isChatGptCitationsEnabled()).toBe(false);
    vi.stubEnv("OPENAI_API_KEY", "sk-test-fictional");
    expect(isChatGptCitationsEnabled()).toBe(true);
    vi.stubEnv("CITATIONS_CHATGPT", "false");
    expect(isChatGptCitationsEnabled()).toBe(false);
  });
});
