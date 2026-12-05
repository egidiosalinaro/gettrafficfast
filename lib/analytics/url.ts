/**
 * Comparable form of a page URL: no scheme, no `www.`, no trailing slash, no
 * query, lowercased. How Google's page rows are matched to articles
 * (lib/analytics/search-console.ts, lib/analytics/search-queries.ts).
 */
export function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.hostname.toLowerCase().replace(/^www\./, "")}${path}`.toLowerCase();
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

