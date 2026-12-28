import { SerpProvider } from "./types";
import { BraveSearchProvider } from "./brave";
import { SerperProvider } from "./serper";
import { providerOn } from "@/lib/providers/switch";

/**
 * Resolves the SERP provider, or null when none is configured — SERP research
 * degrades to "skipped", never to a failure. The only place a SERP vendor is
 * chosen; nothing above this file names one.
 *
 * SERP_PROVIDER=brave|serper names the vendor, and only that one is used (no
 * key for it means no provider, as with IMAGE_PROVIDER). Unset, the first
 * vendor whose key is set: Brave on BRAVE_SEARCH_API_KEY, then Serper on
 * SERPER_API_KEY. Each is on by its key (lib/providers/switch.ts), with an
 * optional kill switch: BRAVE_SEARCH_ENABLED=false, SERPER_ENABLED=false.
 */

export const SERP_PROVIDERS = ["brave", "serper"] as const;
export type SerpProviderName = (typeof SERP_PROVIDERS)[number];

type Env = Record<string, string | undefined>;

function keyOf(name: SerpProviderName, env: Env): string | null {
  const key = name === "brave" ? env.BRAVE_SEARCH_API_KEY : env.SERPER_API_KEY;
  const on = providerOn(name === "brave" ? "BRAVE_SEARCH_ENABLED" : "SERPER_ENABLED", key, env);
  return on ? (key as string).trim() : null;
}

/** Which vendor this environment selects, or null for none. Pure: tests pin it. */
export function selectSerpProvider(env: Env = process.env): SerpProviderName | null {
  const named = env.SERP_PROVIDER?.trim().toLowerCase();
  if (named && (SERP_PROVIDERS as readonly string[]).includes(named)) {
    return keyOf(named as SerpProviderName, env) ? (named as SerpProviderName) : null;
  }
  if (named) {
    console.warn(
      JSON.stringify({ level: "warn", event: "serp.unknown_provider", provider: named, using: "the first vendor with a key" })
    );
  }
  return SERP_PROVIDERS.find((name) => keyOf(name, env) !== null) ?? null;
}

export function resolveSerpProvider(env: Env = process.env): SerpProvider | null {
  const name = selectSerpProvider(env);
  if (!name) return null;
  const key = keyOf(name, env) as string;
  return name === "brave" ? new BraveSearchProvider(key) : new SerperProvider(key);
}

let cached: SerpProvider | null | undefined;

export function getSerpProvider(): SerpProvider | null {
  if (cached !== undefined) return cached;
  cached = resolveSerpProvider();
  return cached;
}

/** Test seam. */
export function setSerpProvider(provider: SerpProvider | null | undefined): void {
  cached = provider;
}
