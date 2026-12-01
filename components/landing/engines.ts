/**
 * Which answer engines the public pages may name, and how.
 *
 * An engine is on, per deployment, when its key is present (ChatGPT by
 * `OPENAI_API_KEY`, Claude by `ANTHROPIC_API_KEY`, Gemini by `GEMINI_API_KEY`,
 * Perplexity by `PERPLEXITY_API_KEY`). The landing used to name engines
 * unconditionally ("Perplexity · when enabled"), which reads like a feature
 * that has not shipped. The server page reads the registry and passes the
 * list down; these helpers only turn that list into words, so a client
 * component can use them without pulling the provider layer into the bundle.
 * The short names are the app's own (`engineLabel`), so the landing and the
 * dashboard cannot spell an engine two ways.
 */

import { engineLabel } from "@/lib/domain/operating-loop";

export const ANSWER_ENGINES = ["chatgpt", "claude", "gemini", "perplexity"] as const;
export type AnswerEngine = (typeof ANSWER_ENGINES)[number];

const LONG: Record<AnswerEngine, string> = {
  chatgpt: "ChatGPT with web search",
  claude: "Claude with web search",
  gemini: "Gemini with Google Search",
  perplexity: "Perplexity",
};

/**
 * Engines never asked, whatever the deployment: Copilot has no official API
 * that answers with sources, and the SERP vendor in use returns no AI
 * Overviews.
 */
const NEVER_ASKED = ["Copilot", "Google AI Overviews"] as const;

/** Keeps only the engines this page knows how to name, in a stable order. */
export function toAnswerEngines(names: readonly string[]): AnswerEngine[] {
  const set = new Set(names);
  return ANSWER_ENGINES.filter((engine) => set.has(engine));
}

export function engineName(engine: AnswerEngine): string {
  return engineLabel(engine);
}

function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "Gemini with Google Search and Perplexity", or "" when none is on. */
export function engineSentence(engines: readonly AnswerEngine[]): string {
  return listOf(engines.map((engine) => LONG[engine]));
}

/** "ChatGPT, Gemini and Perplexity": the short names, or "" when none is on. */
export function engineNames(engines: readonly AnswerEngine[]): string {
  return listOf(engines.map(engineName));
}

/** "Claude, Perplexity, Copilot and Google AI Overviews": every engine this deployment does not ask. */
export function notAskedEngines(engines: readonly AnswerEngine[]): string {
  const on = new Set(engines);
  return listOf([...ANSWER_ENGINES.filter((engine) => !on.has(engine)).map(engineLabel), ...NEVER_ASKED]);
}
