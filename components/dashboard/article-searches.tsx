"use client";

import { useEffect, useState } from "react";
import { SearchList, searchesCaption } from "@/components/growth/top-searches";
import type { SearchQueriesListing } from "@/lib/analytics/search-queries";

/**
 * "Searches that show this article", in the article modal: the article's
 * Google searches over the last 28 settled days, the biggest first
 * (GET /api/search-queries?articleId=, the `get_search_queries` tool's
 * function). Shown only when Search Console is connected; no report yet
 * reads as words, never as an empty list.
 */

const SHOWN = 8;

export function ArticleSearchesView({ listing }: { listing: SearchQueriesListing }) {
  if (listing.state === "not_connected" || listing.state === "no_property") return null;
  return (
    <div className="space-y-1" data-testid="article-searches">
      <p className="text-xs font-medium text-muted-foreground">Searches that show this article, last {listing.days} days</p>
      {listing.state !== "ready" || listing.rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{listing.message}</p>
      ) : (
        <>
          <SearchList rows={listing.rows} showPage={false} />
          <p className="text-xs text-muted-foreground">{searchesCaption(listing)}</p>
        </>
      )}
    </div>
  );
}

export function ArticleSearches({ articleId }: { articleId: string }) {
  const [listing, setListing] = useState<SearchQueriesListing | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/search-queries?days=28&limit=${SHOWN}&articleId=${encodeURIComponent(articleId)}`)
      .then(async (response) => (response.ok ? ((await response.json()) as SearchQueriesListing) : null))
      .then((payload) => {
        if (!cancelled && payload) setListing(payload);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [articleId]);
  if (!listing) return null;
  return <ArticleSearchesView listing={listing} />;
}
