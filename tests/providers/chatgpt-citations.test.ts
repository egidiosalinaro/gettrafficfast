import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChatGptCitationProvider,
  DEFAULT_CHATGPT_CITATION_MODEL,
  estimateChatGptCost,
  isChatGptCitationsEnabled,
  parseChatGptResponse,
} from "@/lib/providers/citations/chatgpt";
import { CitationProviderError } from "@/lib/providers/citations/types";

/**
 * ChatGPT's sources are the url_citation annotations on the answer. A parser
 * that read the wrong field would find no sources, which reads exactly like
 * "not cited".
 */

const payload = {
  model: "gpt-6-luna-2026-01-01",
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
    expect(answer.model).toBe("gpt-6-luna-2026-01-01");
  });

  it("an answer without citations has no sources, never invented ones", () => {
    const answer = parseChatGptResponse("q", {
      output: [{ type: "message", content: [{ type: "output_text", text: "No idea.", annotations: [] }] }],
    });
    expect(answer.sources).toEqual([]);
    expect(answer.answer).toBe("No idea.");
  });

  it("estimates the search fee per call plus tokens", () => {
    expect(estimateChatGptCost(payload)).toBeCloseTo(0.01 + 0.0008 + 0.0005, 6);
    expect(estimateChatGptCost({ output: [] })).toBe(0);
  });
});

describe("ChatGptCitationProvider.probe", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function stubFetch(response: Response) {
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetchMock);
    return () => JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
  }

  // gpt-5-mini was shut down on 2026-12-11 and answered 404 on every probe.
  it("asks the current default model, never the retired gpt-5-mini, at low reasoning effort", async () => {
    vi.stubEnv("CITATIONS_CHATGPT_MODEL", "");
    const sent = stubFetch(new Response(JSON.stringify(payload), { status: 200 }));
    const answer = await new ChatGptCitationProvider("sk-test-fictional").probe({ query: "q", language: "en" });
    expect(DEFAULT_CHATGPT_CITATION_MODEL).not.toMatch(/^gpt-5-mini/);
    expect(sent()).toMatchObject({
      model: DEFAULT_CHATGPT_CITATION_MODEL,
      tools: [{ type: "web_search" }],
      reasoning: { effort: "low" },
    });
    expect(answer.sources).toHaveLength(2);
  });

  it("CITATIONS_CHATGPT_MODEL overrides the default; a non-reasoning model gets no reasoning field", async () => {
    vi.stubEnv("CITATIONS_CHATGPT_MODEL", " chat-fictional ");
    const sent = stubFetch(new Response(JSON.stringify(payload), { status: 200 }));
    await new ChatGptCitationProvider("sk-test-fictional").probe({ query: "q", language: "en" });
    expect(sent().model).toBe("chat-fictional");
    expect(sent()).not.toHaveProperty("reasoning");
  });

  it("a retired model's 404 is a provider error, never an answer that reads as not cited", async () => {
    stubFetch(new Response(JSON.stringify({ error: { message: "The model has been deprecated" } }), { status: 404 }));
    const probe = new ChatGptCitationProvider("sk-test-fictional", "gpt-retired").probe({ query: "q", language: "en" });
    await expect(probe).rejects.toBeInstanceOf(CitationProviderError);
    await expect(probe).rejects.toMatchObject({ status: 404 });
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
