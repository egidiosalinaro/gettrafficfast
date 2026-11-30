"use client";

import { useState } from "react";
import Link from "next/link";
import type { AlsoTodayItem } from "@/lib/today/also-today";
import { BusyLabel, Problem } from "@/components/placements/ui";
import { PasteLinkButton } from "@/components/placements/posted-item";
import { answeredLine } from "@/components/placements/today-sheet";
import { postedPhrase } from "@/components/placements/reply-logic";

/**
 * "Also today" (2026-11-14): what needs a gesture today besides the
 * replies, one card each, with the action it already had (lib/today/
 * also-today.ts). An article opens where its actions live; a stale fact is
 * "Still true" here or "Update it" in Settings → Voice; a reply whose link
 * GTF stopped looking for has Paste link; a push opens its article. No
 * held or failed article is shown (2026-12-01): its production job resolves
 * it. No card starts anything paid.
 * With nothing to show, nothing is rendered: no heading, no empty box.
 */

/** The primary action of a card: one per card, 44px on a phone. */
const CARD_PRIMARY =
  "relative inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50";
/** The secondary one beside it. */
const CARD_SECONDARY =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground hover:bg-muted/60";

/** "Add 2 links and a new title, for “x growth tools”": what a push asks the person to do. */
export function pushSummary(item: Extract<AlsoTodayItem, { kind: "article_push" }>): string {
  const parts = [
    item.links > 0 ? `${item.links} link${item.links === 1 ? "" : "s"} from your best pages` : null,
    item.newTitle ? "a new search title" : null,
  ].filter(Boolean);
  return `Add ${parts.join(" and ")}, for “${item.mainQuery}”.`;
}

export interface AlsoTodayProps {
  items: AlsoTodayItem[];
  now: number;
  /** Rows whose request is running: their Paste link waits. */
  busyIds: ReadonlySet<string>;
  /** "Still true": null once recorded, else the sentence to show. */
  onConfirmFact: (sentence: string) => Promise<string | null>;
  /** Saves a posted reply's link: null once saved, else the server's sentence. */
  onSaveLink: (targetId: string, url: string) => Promise<string | null>;
}

export function AlsoToday({ items, now, busyIds, onConfirmFact, onSaveLink }: AlsoTodayProps) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="also-today" className="space-y-3">
      <div className="flex items-center justify-between gap-3 pt-1">
        <h2 id="also-today" className="text-[13px] font-semibold uppercase tracking-wider text-muted-foreground">
          Also today
        </h2>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {items.map((item) => (
          <AlsoTodayCard
            key={item.id}
            item={item}
            now={now}
            busyIds={busyIds}
            onConfirmFact={onConfirmFact}
            onSaveLink={onSaveLink}
          />
        ))}
      </div>
    </section>
  );
}

/**
 * The fact of a "Still true?" card. A sentence longer than its one-line quote
 * opens to the whole of it on click (Enter or Space too) and closes again, so
 * it can be read before it is answered. Both texts sit in one grid cell, the
 * hidden one invisible, so the card keeps the full sentence's height and the
 * actions under it never move.
 */
export function FactQuote({
  item,
  expanded,
  onToggle,
}: {
  item: Extract<AlsoTodayItem, { kind: "fact_stale" }>;
  expanded: boolean;
  onToggle: () => void;
}) {
  // The sentence says its own date; the age is what tells it is time to ask. Once confirmed, the age runs from the confirmation.
  const age = (
    <span className="text-muted-foreground">
      , {item.confirmedOn ? "confirmed" : "dated"} {item.age}
    </span>
  );
  if (item.quote === item.sentence) {
    return (
      <span className="text-[15px] leading-snug">
        &ldquo;{item.quote}&rdquo;
        {age}
      </span>
    );
  }
  const layer = (shown: boolean) => `[grid-area:1/1] ${shown ? "" : "invisible"}`;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className="grid rounded-md text-left text-[15px] leading-snug focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span data-fact="quote" aria-hidden={expanded || undefined} className={layer(!expanded)}>
        &ldquo;{item.quote}&rdquo;
        {age}
        <span className="text-[13px] font-medium text-muted-foreground underline underline-offset-2"> Show all</span>
      </span>
      <span data-fact="sentence" aria-hidden={!expanded || undefined} className={layer(expanded)}>
        &ldquo;{item.sentence}&rdquo;
        {age}
        <span className="text-[13px] font-medium text-muted-foreground underline underline-offset-2"> Show less</span>
      </span>
    </button>
  );
}

function AlsoTodayCard({
  item,
  now,
  busyIds,
  onConfirmFact,
  onSaveLink,
}: Omit<AlsoTodayProps, "items"> & { item: AlsoTodayItem }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  if (item.kind === "fact_stale") {
    const confirm = async () => {
      setBusy(true);
      setProblem(null);
      try {
        setProblem(await onConfirmFact(item.sentence));
      } finally {
        setBusy(false);
      }
    };
    return (
      <article data-also={item.kind} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
        <span className="text-xs font-semibold text-muted-foreground">Still true?</span>
        <FactQuote item={item} expanded={expanded} onToggle={() => setExpanded((open) => !open)} />
        <div className="mt-0.5 flex gap-2">
          <button type="button" onClick={() => void confirm()} disabled={busy} aria-busy={busy || undefined} className={CARD_PRIMARY}>
            <BusyLabel busy={busy}>Still true</BusyLabel>
          </button>
          <Link href={item.href} className={CARD_SECONDARY}>
            Update it
          </Link>
        </div>
        {problem && <Problem>{problem}</Problem>}
      </article>
    );
  }

  if (item.kind === "reply_link") {
    return (
      <article data-also={item.kind} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
        <span className="text-xs font-semibold text-muted-foreground">Paste the link of your reply</span>
        {item.text && <span className="truncate text-[15px] leading-snug">&ldquo;{item.text}&rdquo;</span>}
        <span className="text-[13px] leading-snug text-muted-foreground">
          {answeredLine(item)} · {postedPhrase(item.publishedAt, null, now)}
        </span>
        <span className="text-[13px] leading-snug text-muted-foreground">{item.line}</span>
        <div className="mt-0.5 flex gap-2">
          <PasteLinkButton
            target={item}
            busy={busyIds.has(item.targetId)}
            primary
            onSave={(url) => onSaveLink(item.targetId, url)}
            onProblem={setProblem}
          />
        </div>
        {problem && <Problem>{problem}</Problem>}
      </article>
    );
  }

  return (
    <article data-also={item.kind} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
      <span className="text-xs font-semibold text-muted-foreground">Push this article</span>
      <span className="text-[15px] font-semibold leading-snug">{item.title}</span>
      <span className="text-sm leading-snug text-muted-foreground">{pushSummary(item)}</span>
      <div className="mt-0.5 flex gap-2">
        <Link href={item.href} className={CARD_PRIMARY}>
          See what to change
        </Link>
      </div>
    </article>
  );
}
