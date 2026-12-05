"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { formatCount, formatDay, formatPosition } from "@/lib/format";
import type { SearchQueriesListing, SearchQueryView } from "@/lib/analytics/search-queries";
import type { GrowthDays } from "@/lib/growth/period";
import { pluralize } from "@/lib/utils";

/**
 * Growth → Google → "Top searches": the Google searches that show the site,
 * each with its impressions, clicks, position and the page or article it
 * lands on, over the period's settled days (GET /api/search-queries, the
 * `get_search_queries` tool's function). `SearchList` is also the article
 * modal's "Searches that show this article".
 *
 * Honest states: not connected, or no report yet, read as words, never as
 * an empty list that looks like "no searches"; and every list says it is
 * Google's data, late by a few days, without the searches Google hides.
 */

const FIRST = 10;

/** "acme.test/blog/post": an address as a person reads it. */
function shortPage(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
}

export function SearchList({ rows, showPage = true }: { rows: SearchQueryView[]; showPage?: boolean }) {
  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => (
        <li key={`${row.page}|${row.query}`} className="flex items-start justify-between gap-3 py-2">
          <span className="min-w-0 flex-1">
            <span className="block text-sm [overflow-wrap:anywhere]">{row.query}</span>
            {showPage && (
              <a
                href={row.page}
                target="_blank"
                rel="noopener noreferrer"
                className="block truncate text-xs text-muted-foreground hover:underline"
                title={row.page}
              >
                {row.articleTitle ?? shortPage(row.page)}
              </a>
            )}
          </span>
          <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
            <span className="block">
              <span className="font-semibold text-foreground">{formatCount(row.impressions)}</span> impr. ·{" "}
              <span className="font-semibold text-foreground">{formatCount(row.clicks)}</span> {row.clicks === 1 ? "click" : "clicks"}
            </span>
            <span className="block">{row.position === null ? "no position" : `position ${formatPosition(row.position)}`}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The one line under a list: whose data, which days, what is missing. */
export function searchesCaption(listing: SearchQueriesListing): string {
  const range = listing.window ? `${formatDay(listing.window.from)} to ${formatDay(listing.window.to)}` : null;
  return `From Google Search Console${range ? `, ${range}` : ""}. Google settles its data 2 to 3 days late and does not list rare searches.`;
}

export function TopSearchesView({ listing, days }: { listing: SearchQueriesListing | null; days: GrowthDays }) {
  const [all, setAll] = useState(false);
  const header = (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="top-searches-title" className="text-base font-semibold">
        Top searches on Google
      </h2>
      {listing?.state === "ready" && listing.matching !== null && listing.matching > 0 && (
        <span className="text-xs text-muted-foreground">
          {pluralize(listing.matching, "search", "searches")}, last {days} days
        </span>
      )}
    </div>
  );
  let body: React.ReactNode;
  if (!listing) {
    body = <p className="text-xs text-muted-foreground">Loading searches...</p>;
  } else if (listing.state === "not_connected") {
    return null; // The Google block above already offers the connection.
  } else if (listing.state !== "ready" || listing.rows.length === 0) {
    body = <p className="text-xs leading-snug text-muted-foreground">{listing.message}</p>;
  } else {
    const shown = all ? listing.rows : listing.rows.slice(0, FIRST);
    body = (
      <>
        <div className="rounded-xl border border-border bg-card px-3">
          <SearchList rows={shown} />
        </div>
        {listing.rows.length > FIRST && (
          <button
            type="button"
            onClick={() => setAll((v) => !v)}
            className="inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-xl border border-border text-sm font-medium hover:bg-muted/40"
          >
            {all ? "Show fewer" : `Show ${listing.rows.length} searches`}
            <ChevronDown className={all ? "h-4 w-4 rotate-180" : "h-4 w-4"} aria-hidden />
          </button>
        )}
        <p className="text-xs leading-snug text-muted-foreground">{searchesCaption(listing)}</p>
      </>
    );
  }
  return (
    <section id="top-searches" aria-labelledby="top-searches-title" className="scroll-mt-20 space-y-3" data-block="top-searches">
      {header}
      {body}
    </section>
  );
}

export function TopSearches({ days }: { days: GrowthDays }) {
  const [listing, setListing] = useState<SearchQueriesListing | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/search-queries?days=${days}&limit=50`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("unavailable");
        return (await response.json()) as SearchQueriesListing;
      })
      .then((payload) => {
        if (!cancelled) setListing(payload);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [days]);
  if (failed) return null;
  return <TopSearchesView listing={listing} days={days} />;
}
