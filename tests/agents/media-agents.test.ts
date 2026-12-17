import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { setLlmProvider } from "@/lib/providers/llm/registry";
import type { LLMProvider, LlmStructuredResult, LlmTextResult } from "@/lib/providers/llm/types";
import { createBudget, AgentContext } from "@/lib/agents/contract";
import { runAgent } from "@/lib/agents/runner";
import { videoSearchQueries, videoSelectAgent } from "@/lib/agents/video-select";

const usage = { model: "stub", inputTokens: 50, outputTokens: 100, costUsd: 0.001 };

function stubProvider(structured: unknown, capture?: (prompt: string) => void): LLMProvider {
  return {
    name: "stub",
    async generateText(): Promise<LlmTextResult> {
      return { text: "", usage };
    },
    async generateStructured<T>(prompt: string, schema: z.ZodType<T>): Promise<LlmStructuredResult<T>> {
      capture?.(prompt);
      return { value: schema.parse(structured), usage, raw: "" };
    },
  };
}

const ctx = (): AgentContext => ({
  userId: "user-1",
  articleId: "article-1",
  jobId: "job-1",
  language: "English",
  runId: "run-1",
  budget: createBudget(1),
});

const HEADINGS = [
  { id: "one", level: 2, text: "Section one" },
  { id: "two", level: 2, text: "Section two" },
];

afterEach(() => setLlmProvider(null));

describe("video-select agent", () => {
  const CANDIDATES = [
    {
      videoId: "real1",
      title: "Parcel sorting machine walkthrough",
      channel: "Logistics TV",
      description: "A tour of a sorting facility",
      publishedAt: "2025-01-01T00:00:00Z",
    },
  ];

  it("asks the judge, per pick, whether the video shows a rival's product, whoever made it (2026-12-17)", async () => {
    let prompt = "";
    setLlmProvider(stubProvider({ selections: [] }, (p) => (prompt = p)));

    await runAgent(
      videoSelectAgent,
      {
        keyword: "parcel sorting",
        businessName: "Parcelo",
        businessNiche: "parcel tracking software",
        namedTools: ["ShipRival", "Shopify"],
        language: "English",
        title: "How parcel sorting works",
        headings: HEADINGS,
        candidates: CANDIDATES,
        maxSelections: 1,
      },
      ctx()
    );

    expect(prompt).toContain("An article for Parcelo (parcel tracking software)");
    expect(prompt).toContain("set rival to true when that product competes with Parcelo");
    expect(prompt).toContain("WHOEVER made it, an independent creator included");
    expect(prompt).toContain("ShipRival, Shopify");
    expect(prompt).not.toContain("promotional");
  });

  it("drops a pick marked as a rival's product and says which (2026-12-17)", async () => {
    setLlmProvider(
      stubProvider({
        selections: [
          { videoId: "real1", headingId: "two", reason: "A rival's setup tutorial", confidence: 0.9, product: "ShipRival", rival: true },
        ],
      })
    );

    const result = await runAgent(
      videoSelectAgent,
      { keyword: "parcel sorting", language: "English", title: "T", headings: HEADINGS, candidates: CANDIDATES, maxSelections: 1 },
      ctx()
    );

    expect(result.selections).toEqual([]);
    expect(result.rivals).toEqual([{ videoId: "real1", product: "ShipRival" }]);
  });

  it("returns selections tied to real candidates and sections", async () => {
    setLlmProvider(
      stubProvider({
        selections: [
          { videoId: "real1", headingId: "two", reason: "Shows the machine in motion", confidence: 0.9, product: "", rival: false },
        ],
      })
    );

    const result = await runAgent(
      videoSelectAgent,
      {
        keyword: "parcel sorting",
        language: "English",
        title: "How parcel sorting works",
        headings: HEADINGS,
        candidates: CANDIDATES,
        maxSelections: 1,
      },
      ctx()
    );

    expect(result.selections).toHaveLength(1);
    expect(result.selections[0].videoId).toBe("real1");
  });

  it("discards hallucinated video ids and unknown sections at the boundary", async () => {
    setLlmProvider(
      stubProvider({
        selections: [
          { videoId: "made-up", headingId: "two", reason: "Looks plausible but is invented", confidence: 0.95, rival: false },
          { videoId: "real1", headingId: "nowhere", reason: "Real video, invented section", confidence: 0.95, rival: false },
        ],
      })
    );

    const result = await runAgent(
      videoSelectAgent,
      {
        keyword: "parcel sorting",
        language: "English",
        title: "T",
        headings: HEADINGS,
        candidates: CANDIDATES,
        maxSelections: 1,
      },
      ctx()
    );

    expect(result.selections).toEqual([]);
  });

  it("accepts an empty selection as a first-class outcome", async () => {
    setLlmProvider(stubProvider({ selections: [] }));
    const result = await runAgent(
      videoSelectAgent,
      {
        keyword: "k",
        language: "English",
        title: "T",
        headings: HEADINGS,
        candidates: CANDIDATES,
        maxSelections: 1,
      },
      ctx()
    );
    expect(result.selections).toEqual([]);
  });
});

describe("videoSearchQueries", () => {
  it("tries the title, the keyword, then the sections, skipping repeats and generic headings, at most four", () => {
    expect(
      videoSearchQueries({
        title: "How to reduce churn",
        keyword: "how to reduce churn",
        headings: [
          { level: 2, text: "Why customers leave" },
          { level: 3, text: "A sub point" },
          { level: 2, text: "FAQ" },
          { level: 2, text: "Win-back emails that work" },
          { level: 2, text: "Measuring retention" },
          { level: 2, text: "One too many" },
        ],
      })
    ).toEqual(["How to reduce churn", "Why customers leave", "Win-back emails that work", "Measuring retention"]);
  });
});
