import { costOf, DEFAULT_MODELS } from "@/lib/providers/llm/anthropic";
import {
  CitationAnswer,
  CitationProvider,
  CitationProviderError,
  CitationQuery,
  CitationSource,
  domainOf,
  retryAfterSecondsFrom,
} from "./types";

/**
 * Claude, through the Anthropic Messages API with the server-side web search
 * tool, which returns the pages the answer cites as `web_search_result_location`
 * citations on its text blocks.
 *
 * Opt-in by `CITATIONS_CLAUDE=true`: `ANTHROPIC_API_KEY` already exists for
 * writing, and that key existing is not consent to pay for searches.
 *
 * Only cited pages are sources, never every search result the tool returned:
 * a page Claude read and did not cite was not cited.
 */

const ENDPOINT = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";

/** One search per question: what a person's single ask would trigger, and a bounded fee. */
const MAX_SEARCHES = 1;

const MAX_OUTPUT_TOKENS = 1_024;

export function isClaudeCitationsEnabled(): boolean {
  return process.env.CITATIONS_CLAUDE === "true" && Boolean(process.env.ANTHROPIC_API_KEY);
}

interface TextCitation {
  type?: string;
  url?: string;
  title?: string;
}

interface ContentBlock {
  type?: string;
  text?: string;
  citations?: TextCitation[] | null;
}

export interface ClaudeSearchResponse {
  model?: string;
  content?: ContentBlock[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    server_tool_use?: { web_search_requests?: number };
  };
}

/**
 * Published list price of a web search, plus the model's tokens (search
 * results are billed as input). An estimate recorded as one.
 */
const SEARCH_FEE_USD = 0.01;

export function estimateClaudeCost(payload: ClaudeSearchResponse, model: string): number {
  const searches = payload.usage?.server_tool_use?.web_search_requests ?? 0;
  const tokens = costOf(payload.model || model, payload.usage?.input_tokens ?? 0, payload.usage?.output_tokens ?? 0);
  return Number((searches * SEARCH_FEE_USD + tokens).toFixed(6));
}

/** Pure mapping from the Messages payload to the platform shape. */
export function parseClaudeSearchResponse(
  query: string,
  payload: ClaudeSearchResponse,
  engine = "claude",
  model = DEFAULT_MODELS.fast
): CitationAnswer {
  const seen = new Set<string>();
  const sources: CitationSource[] = [];
  const texts: string[] = [];

  for (const block of payload.content ?? []) {
    if (block.type !== "text") continue;
    if (block.text) texts.push(block.text);
    for (const citation of block.citations ?? []) {
      if (citation.type !== "web_search_result_location") continue;
      const url = citation.url?.trim() ?? "";
      if (!url) continue;
      const key = url.replace(/\/+$/, "").toLowerCase();
      if (seen.has(key)) continue;
      const domain = domainOf(url);
      if (!domain) continue;
      seen.add(key);
      sources.push({ url, domain, title: citation.title?.trim() ?? "" });
    }
  }

  return {
    engine,
    query,
    answer: texts.join("").trim(),
    sources,
    raw: payload,
    model: payload.model?.trim() || undefined,
    costUsd: estimateClaudeCost(payload, model),
  };
}

export class ClaudeCitationProvider implements CitationProvider {
  readonly name = "claude";

  constructor(
    private readonly apiKey: string,
    private readonly model: string = process.env.CITATIONS_CLAUDE_MODEL || DEFAULT_MODELS.fast
  ) {
    if (!apiKey) throw new CitationProviderError("ANTHROPIC_API_KEY is not set", "claude");
  }

  async probe(query: CitationQuery): Promise<CitationAnswer> {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "x-api-key": this.apiKey,
        "anthropic-version": API_VERSION,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        // No brand is named: the probe observes the engine, it does not steer
        // it into citing us.
        system: `Search the web, then answer factually and concisely in the language with code "${query.language}". Cite your sources.`,
        messages: [{ role: "user", content: query.query }],
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: MAX_SEARCHES }],
      }),
      signal: query.signal ?? null,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new CitationProviderError(
        `Claude probe failed (${response.status}): ${body.slice(0, 300)}`,
        "claude",
        undefined,
        {
          status: response.status,
          retryAfterSeconds: retryAfterSecondsFrom(response.headers.get("retry-after")),
        }
      );
    }

    const parsed = parseClaudeSearchResponse(
      query.query,
      (await response.json()) as ClaudeSearchResponse,
      this.name,
      this.model
    );
    return { ...parsed, model: parsed.model ?? this.model };
  }
}
