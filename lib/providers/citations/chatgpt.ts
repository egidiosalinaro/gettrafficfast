import {
  CitationAnswer,
  CitationProvider,
  CitationProviderError,
  CitationQuery,
  CitationSource,
  domainOf,
  engineEnabled,
  retryAfterSecondsFrom,
} from "./types";

/**
 * ChatGPT, through OpenAI's Responses API with the hosted web search tool:
 * the official way to ask an OpenAI model a question and get back the pages
 * its answer cites (`url_citation` annotations on the output text).
 *
 * On when `OPENAI_API_KEY` is set (`CITATIONS_CHATGPT=false` turns it off).
 * The same key renders images for a site whose image provider is OpenAI
 * (lib/providers/images/registry.ts).
 *
 * Only the pages the answer cites are sources. The search step may read more
 * pages than it cites; a page that was read but not cited was not cited, and
 * counting it would inflate the rate.
 */

const ENDPOINT = "https://api.openai.com/v1/responses";

/**
 * A small search-capable model: we want the sources, not the prose. OpenAI
 * retires models on a schedule (platform.openai.com/docs/deprecations) and a
 * retired one answers 404 on every probe: `gpt-5-mini` was shut down on
 * 2026-12-11. `CITATIONS_CHATGPT_MODEL` swaps it without a deploy.
 */
export const DEFAULT_CHATGPT_CITATION_MODEL = "gpt-6-luna";

export function isChatGptCitationsEnabled(): boolean {
  return engineEnabled("CITATIONS_CHATGPT", process.env.OPENAI_API_KEY);
}

interface UrlCitation {
  type?: string;
  url?: string;
  title?: string;
}

interface OutputItem {
  type?: string;
  content?: Array<{ type?: string; text?: string; annotations?: UrlCitation[] }>;
}

export interface ChatGptResponse {
  model?: string;
  output?: OutputItem[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

/**
 * Published list prices, used only to ESTIMATE a probe's cost: a fee per web
 * search call plus the default model's tokens (search content is billed as
 * input). One place to edit when a price or the default moves; recorded on the
 * probe as an estimate.
 */
const SEARCH_CALL_FEE_USD = 0.01;
const INPUT_USD_PER_MILLION = 0.1;
const OUTPUT_USD_PER_MILLION = 0.5;

export function estimateChatGptCost(payload: ChatGptResponse): number {
  const calls = (payload.output ?? []).filter((item) => item.type === "web_search_call").length;
  const input = payload.usage?.input_tokens ?? 0;
  const output = payload.usage?.output_tokens ?? 0;
  return Number(
    (
      calls * SEARCH_CALL_FEE_USD +
      (input / 1_000_000) * INPUT_USD_PER_MILLION +
      (output / 1_000_000) * OUTPUT_USD_PER_MILLION
    ).toFixed(6)
  );
}

/**
 * OpenAI tags the links it cites with `utm_source=openai`. The tag is not part
 * of the page: left on, the exact-URL match against the article would miss.
 */
function withoutOpenAiTag(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.searchParams.get("utm_source") !== "openai") return url;
    parsed.searchParams.delete("utm_source");
    return parsed.toString().replace(/\?$/, "");
  } catch {
    return url;
  }
}

/** Pure mapping from the Responses payload to the platform shape. */
export function parseChatGptResponse(
  query: string,
  payload: ChatGptResponse,
  engine = "chatgpt"
): CitationAnswer {
  const seen = new Set<string>();
  const sources: CitationSource[] = [];
  const texts: string[] = [];

  for (const item of payload.output ?? []) {
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      if (part.type !== "output_text") continue;
      if (part.text) texts.push(part.text);
      for (const annotation of part.annotations ?? []) {
        if (annotation.type !== "url_citation") continue;
        const url = withoutOpenAiTag(annotation.url?.trim() ?? "");
        if (!url) continue;
        const key = url.replace(/\/+$/, "").toLowerCase();
        if (seen.has(key)) continue;
        const domain = domainOf(url);
        if (!domain) continue;
        seen.add(key);
        sources.push({ url, domain, title: annotation.title?.trim() ?? "" });
      }
    }
  }

  return {
    engine,
    query,
    answer: texts.join("").trim(),
    sources,
    raw: payload,
    model: payload.model?.trim() || undefined,
    costUsd: estimateChatGptCost(payload),
  };
}

export class ChatGptCitationProvider implements CitationProvider {
  readonly name = "chatgpt";

  constructor(
    private readonly apiKey: string,
    private readonly model: string = process.env.CITATIONS_CHATGPT_MODEL?.trim() || DEFAULT_CHATGPT_CITATION_MODEL
  ) {
    if (!apiKey) throw new CitationProviderError("OPENAI_API_KEY is not set", "chatgpt");
  }

  async probe(query: CitationQuery): Promise<CitationAnswer> {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        // No brand is named: the probe observes the engine, it does not steer
        // it into citing us.
        instructions: `Search the web, then answer factually and concisely in the language with code "${query.language}". Cite your sources.`,
        input: query.query,
        tools: [{ type: "web_search" }],
        // Only reasoning models accept the field; a non-reasoning override
        // would be refused with a 400.
        ...(/^(gpt-[5-9]|o\d)/.test(this.model) ? { reasoning: { effort: "low" } } : {}),
        store: false,
      }),
      signal: query.signal ?? null,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new CitationProviderError(
        `ChatGPT probe failed (${response.status}): ${body.slice(0, 300)}`,
        "chatgpt",
        undefined,
        {
          status: response.status,
          retryAfterSeconds: retryAfterSecondsFrom(response.headers.get("retry-after")),
        }
      );
    }

    const parsed = parseChatGptResponse(query.query, (await response.json()) as ChatGptResponse, this.name);
    return { ...parsed, model: parsed.model ?? this.model };
  }
}
