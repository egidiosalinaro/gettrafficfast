"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { formatCount, formatDay, formatPosition } from "@/lib/format";
import { formatCtr } from "@/lib/lifecycle/grow";
import type { GrowthListing, GrowthOpportunityView } from "@/lib/lifecycle/grow-store";
import type { GrowActionRecord } from "@/lib/lifecycle/push-store";
import { pluralize } from "@/lib/utils";

/**
 * Growth → "Growing" (docs/LIFECYCLE.md, "Grow what Google already shows"):
 * the articles Google already shows that GTF is turning into clicks. For
 * each: the search, its position, the CTR against what that position
 * should earn, what GTF changed and when, and the outcome after 21 days.
 * GET /api/growth/growing, the `list_growth_opportunities` tool's function.
 *
 * Nothing here is a button: GTF does the work every day. Honest states: no
 * Search Console reads as words, a CTR nobody measured is "not measured".
 */

const FIRST = 6;

const ACTION_NAME: Record<GrowActionRecord["action"], string> = {
  title: "Title",
  answer: "Answer under the title",
  links: "Links from your pages",
  faq: "FAQ",
};

const STATUS_WORD: Partial<Record<GrowActionRecord["status"], string>> = {
  applied: "done",
  proposed: "proposed, waiting for you on Today",
  not_delivered: "stored, your site did not take the update yet",
  held: "held: it said something your sources do not",
};

function Changes({ item }: { item: GrowthOpportunityView }) {
  const actions = (item.latest?.actions ?? []).filter((a) => STATUS_WORD[a.status]);
  if (actions.length === 0) return null;
  return (
    <details className="group mt-1">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
        What GTF changed
        <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <ul className="space-y-1.5 pb-1 text-xs">
        {actions.map((action) => (
          <li key={action.action}>
            <span className="font-medium">{ACTION_NAME[action.action]}</span>
            <span className="text-muted-foreground">: {STATUS_WORD[action.status]}</span>
            {action.after && <span className="block whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{action.after}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function ItemRow({ item }: { item: GrowthOpportunityView }) {
  const expected = item.expectedCtr ?? item.latest?.opportunity?.expectedCtr ?? null;
  return (
    <li className="py-2.5">
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 flex-1">
          {item.publishedUrl ? (
            <a href={item.publishedUrl} target="_blank" rel="noopener noreferrer" className="block text-sm font-medium hover:underline [overflow-wrap:anywhere]">
              {item.title || item.keyword}
            </a>
          ) : (
            <span className="block text-sm font-medium [overflow-wrap:anywhere]">{item.title || item.keyword}</span>
          )}
          <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {item.query ? `“${item.query}”` : "no search listed yet"}
          </span>
        </span>
        <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          <span className="block">{item.position === null ? "no position" : `position ${formatPosition(item.position)}`}</span>
          <span className="block">
            CTR <span className="font-semibold text-foreground">{formatCtr(item.ctr)}</span>
            {expected !== null && <> vs {formatCtr(expected)} expected</>}
          </span>
          {item.impressions !== null && <span className="block">{formatCount(item.impressions)} impr.</span>}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {item.state === "waiting"
          ? item.missedClicks !== null && item.missedClicks > 0
            ? `Next in line: about ${formatCount(Math.round(item.missedClicks))} ${Math.round(item.missedClicks) === 1 ? "click" : "clicks"} missed in 28 days.`
            : "Next in line."
          : (item.latest?.line ?? (item.latest ? `Being improved since ${formatDay(item.latest.createdAt.slice(0, 10))}.` : null))}
      </p>
      <Changes item={item} />
    </li>
  );
}

export function GrowingView({ listing }: { listing: GrowthListing | null }) {
  const [all, setAll] = useState(false);
  let body: React.ReactNode;
  if (!listing) {
    body = <p className="text-xs text-muted-foreground">Loading...</p>;
  } else if (listing.state === "no_search_console") {
    body = (
      <p className="text-xs leading-snug text-muted-foreground">
        Connect Search Console: GTF improves the articles Google already shows from its numbers, and measures what each change did.
      </p>
    );
  } else {
    const shownItems = listing.items.filter((i) => i.state !== "not_eligible");
    const shown = all ? shownItems : shownItems.slice(0, FIRST);
    body = (
      <>
        <p className="text-sm">
          {listing.improvedToday > 0 ? `GTF improved ${pluralize(listing.improvedToday, "article")} today.` : "GTF improves up to 2 articles a day."}{" "}
          <span className="text-muted-foreground">
            {listing.waiting ? `${pluralize(listing.waiting, "article")} waiting.` : "Nothing waiting."}
            {listing.cadenceDays > 1 ? ` While they wait, Autopilot writes one new article every ${listing.cadenceDays} days.` : ""}
          </span>
        </p>
        {shownItems.length === 0 ? (
          <p className="text-xs leading-snug text-muted-foreground">
            No article to improve yet: GTF needs an article Google shows at positions 4 to 40 for a search with at least 20 impressions in 28 days.
          </p>
        ) : (
          <div className="rounded-xl border border-border bg-card px-3">
            <ul className="divide-y divide-border">
              {shown.map((item) => (
                <ItemRow key={item.articleId} item={item} />
              ))}
            </ul>
          </div>
        )}
        {shownItems.length > FIRST && (
          <button
            type="button"
            onClick={() => setAll((v) => !v)}
            className="inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-xl border border-border text-sm font-medium hover:bg-muted/40"
          >
            {all ? "Show fewer" : `Show ${shownItems.length} articles`}
            <ChevronDown className={all ? "h-4 w-4 rotate-180" : "h-4 w-4"} aria-hidden />
          </button>
        )}
        <p className="text-xs leading-snug text-muted-foreground">
          Expected CTR is a rough yardstick for each position from public studies, not a measurement of your site. Each article is changed at most once in 21 days, so its result can be measured.
        </p>
      </>
    );
  }
  return (
    <section id="growing" aria-labelledby="growing-title" className="scroll-mt-20 space-y-3" data-block="growing">
      <h2 id="growing-title" className="text-base font-semibold">
        Growing
      </h2>
      {body}
    </section>
  );
}

export function Growing() {
  const [listing, setListing] = useState<GrowthListing | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/growth/growing", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("unavailable");
        return (await response.json()) as GrowthListing;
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
  }, []);
  if (failed) return null;
  return <GrowingView listing={listing} />;
}
