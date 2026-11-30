import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateClaudeCost, isClaudeCitationsEnabled, parseClaudeSearchResponse } from "@/lib/providers/citations/claude";

/**
 * Claude's sources are the web_search_result_location citations on its text
 * blocks. Search results it read but did not cite are not sources.
 */

const payload = {
  model: "claude-haiku-5-5",
  content: [
    { type: "server_tool_use" },
    {
      type: "web_search_tool_result",
      content: [{ type: "web_search_result", url: "https://read-not-cited.test/page", title: "Read only" }],
    },
    {
      type: "text",
      text: "Heat the pan. ",
      citations: [{ type: "web_search_result_location", url: "https://www.example.com/seasoning", title: "Seasoning guide" }],
    },
    {
      type: "text",
      text: "Then oil it.",
      citations: [
        { type: "web_search_result_location", url: "https://www.example.com/seasoning/", title: "Again" },
        { type: "web_search_result_location", url: "https://other.test/basics", title: "Basics" },
      ],
    },
    { type: "text", text: "", citations: null },
  ],
  usage: { input_tokens: 20_000, output_tokens: 400, server_tool_use: { web_search_requests: 1 } },
};

describe("parseClaudeSearchResponse", () => {
  it("reads only the cited pages, once each, and joins the answer", () => {
    const answer = parseClaudeSearchResponse("how to season a cast iron pan", payload);
    expect(answer.engine).toBe("claude");
    expect(answer.answer).toBe("Heat the pan. Then oil it.");
    expect(answer.sources).toEqual([
      { url: "https://www.example.com/seasoning", domain: "example.com", title: "Seasoning guide" },
      { url: "https://other.test/basics", domain: "other.test", title: "Basics" },
    ]);
    expect(answer.sources.some((s) => s.domain === "read-not-cited.test")).toBe(false);
  });

  it("estimates the search fee plus the model's tokens", () => {
    expect(estimateClaudeCost(payload, "claude-haiku-5-5")).toBeCloseTo(0.01 + 0.002 + 0.0002, 6);
    expect(estimateClaudeCost({}, "claude-haiku-5-5")).toBe(0);
  });
});

describe("isClaudeCitationsEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is on with the key already there for writing, and off only when the operator says false", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-fictional");
    vi.stubEnv("CITATIONS_CLAUDE", "");
    expect(isClaudeCitationsEnabled()).toBe(true);
    vi.stubEnv("CITATIONS_CLAUDE", "false");
    expect(isClaudeCitationsEnabled()).toBe(false);
    vi.stubEnv("CITATIONS_CLAUDE", "");
    vi.stubEnv("ANTHROPIC_API_KEY", " ");
    expect(isClaudeCitationsEnabled()).toBe(false);
  });
});
