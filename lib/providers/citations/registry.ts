import { CitationProvider } from "./types";
import { PerplexityCitationProvider } from "./perplexity";
import { GeminiCitationProvider, isGeminiCitationsEnabled } from "./gemini";
import { ChatGptCitationProvider, isChatGptCitationsEnabled } from "./chatgpt";
import { ClaudeCitationProvider, isClaudeCitationsEnabled } from "./claude";

/**
 * Resolves every configured answer engine.
 *
 * A LIST, not a single provider: `ai_citations.engine` exists because one
 * engine's citation rate says little on its own, and because engines disagree.
 * Adding the next one is a file here plus an env var, never a change above
 * this layer. Copilot and Google AI Overviews are not here: Copilot has no
 * official API that answers with sources, and the SERP vendor in use
 * (Serper) does not return AI Overviews (docs/CITATIONS.md).
 *
 * An empty list is a normal state: citation probing is optional, and the sweep
 * reports it as disabled instead of failing.
 */

let cached: CitationProvider[] | undefined;

export function getCitationProviders(): CitationProvider[] {
  if (cached !== undefined) return cached;

  const providers: CitationProvider[] = [];

  // ChatGPT and Claude with their official web search tools. Each is opt-in
  // by its own flag because its key exists for other work (images, writing).
  if (isChatGptCitationsEnabled()) {
    providers.push(new ChatGptCitationProvider(process.env.OPENAI_API_KEY as string));
  }
  if (isClaudeCitationsEnabled()) {
    providers.push(new ClaudeCitationProvider(process.env.ANTHROPIC_API_KEY as string));
  }

  // Gemini with Google Search grounding: no new vendor, it reuses the key the
  // platform already has. Opt-in because grounded queries are billed.
  if (isGeminiCitationsEnabled()) {
    providers.push(new GeminiCitationProvider(process.env.GEMINI_API_KEY as string));
  }

  const perplexityKey = process.env.PERPLEXITY_API_KEY;
  if (perplexityKey) {
    providers.push(
      new PerplexityCitationProvider(perplexityKey, process.env.PERPLEXITY_MODEL || undefined)
    );
  }

  cached = providers;
  return cached;
}

/** Test seam. */
export function setCitationProviders(providers: CitationProvider[] | undefined): void {
  cached = providers;
}
