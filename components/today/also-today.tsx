"use client";

import { useState, type ReactNode } from "react";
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
 * "Still true" here, or updated here in the person's words ("What changed?",
 * one model call, lib/voice/update-fact.ts) with Settings → Voice beside it
 * as the fallback; a reply whose link
 * GTF stopped looking for has Paste link; a push opens its article. No
 * held or failed article is shown (2026-12-01): its production job resolves
 * it. Only "What changed?" calls a model, when the person sends it.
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

export type FactUpdateOutcome = { ok: true; written: string[] } | { ok: false; error: string };

/** The longest "What changed?" the card sends (FACT_UPDATE_MAX, lib/agents/fact-update.ts). */
const UPDATE_MAX = 500;

export interface AlsoTodayProps {
  items: AlsoTodayItem[];
  now: number;
  /** Rows whose request is running: their Paste link waits. */
  busyIds: ReadonlySet<string>;
  /** "Still true": null once recorded, else the sentence to show. */
  onConfirmFact: (sentence: string) => Promise<string | null>;
  /** "What changed?": the sentences written into About you, or the sentence that says why nothing was saved. */
  onUpdateFact: (sentence: string, update: string) => Promise<FactUpdateOutcome>;
  /** "Done" after an update: the card leaves. */
  onDismissFact: (sentence: string) => void;
  /** Saves a posted reply's link: null once saved, else the server's sentence. */
  onSaveLink: (targetId: string, url: string) => Promise<string | null>;
  /** The card that goes first: Post of the day (components/today/post-of-the-day.tsx), when there is one. */
  lead?: ReactNode;
}

export function AlsoToday({ items, now, busyIds, onConfirmFact, onUpdateFact, onDismissFact, onSaveLink, lead = null }: AlsoTodayProps) {
  if (items.length === 0 && !lead) return null;
  return (
    <section aria-labelledby="also-today" className="space-y-3">
      <div className="flex items-center justify-between gap-3 pt-1">
        <h2 id="also-today" className="text-[13px] font-semibold uppercase tracking-wider text-muted-foreground">
          Also today
        </h2>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {lead}
        {items.map((item) => (
          <AlsoTodayCard
            key={item.id}
            item={item}
            now={now}
            busyIds={busyIds}
            onConfirmFact={onConfirmFact}
            onUpdateFact={onUpdateFact}
            onDismissFact={onDismissFact}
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

/**
 * One "Update" of a Still true card: an empty field asks for words and
 * calls nothing; a refusal or a lost connection comes back as the sentence
 * to show. The field is never cleared here, so what was typed survives a
 * failure.
 */
export async function sendFactUpdate(
  sentence: string,
  update: string,
  onUpdateFact: AlsoTodayProps["onUpdateFact"]
): Promise<{ written: string[] } | { problem: string }> {
  const text = update.trim();
  if (!text) return { problem: "Say what changed first, in your own words." };
  try {
    const outcome = await onUpdateFact(sentence, text);
    return outcome.ok ? { written: outcome.written } : { problem: outcome.error };
  } catch {
    return { problem: "It was not saved. Try again, or edit it in Settings → Voice." };
  }
}

/** A Still true card once updated: the sentence as About you now has it, until Done. */
export function FactUpdated({
  item,
  written,
  onDone,
}: {
  item: Extract<AlsoTodayItem, { kind: "fact_stale" }>;
  written: string[];
  onDone: () => void;
}) {
  return (
    <article data-also={item.kind} data-fact-state="updated" className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
      <span className="text-xs font-semibold text-muted-foreground">Updated in About you</span>
      <p role="status" className="text-[15px] leading-snug">
        {written.length > 0 ? <>&ldquo;{written.join(" ")}&rdquo;</> : "The old sentence was removed."}
      </p>
      <div className="mt-0.5 flex flex-wrap items-center gap-2">
        <button type="button" onClick={onDone} className={CARD_PRIMARY}>
          Done
        </button>
        <Link href={item.href} className={CARD_SECONDARY}>
          See it in Settings
        </Link>
      </div>
    </article>
  );
}

/**
 * A stale fact of About you: "Still true", or "What changed?" in the
 * person's words, rewritten into About you by one model call and saved the
 * way a Settings edit is. The card then shows the sentence as written, until
 * Done. When the update fails, what was typed stays in the field and the
 * reason is shown beside the link to Settings → Voice.
 */
export function FactCard({
  item,
  onConfirmFact,
  onUpdateFact,
  onDismissFact,
}: {
  item: Extract<AlsoTodayItem, { kind: "fact_stale" }>;
} & Pick<AlsoTodayProps, "onConfirmFact" | "onUpdateFact" | "onDismissFact">) {
  const [busy, setBusy] = useState<"confirm" | "update" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [update, setUpdate] = useState("");
  const [written, setWritten] = useState<string[] | null>(null);
  const fieldId = `what-changed-${item.id}`;

  const confirm = async () => {
    setBusy("confirm");
    setProblem(null);
    try {
      setProblem(await onConfirmFact(item.sentence));
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    setBusy("update");
    setProblem(null);
    try {
      const step = await sendFactUpdate(item.sentence, update, onUpdateFact);
      if ("written" in step) setWritten(step.written);
      else setProblem(step.problem);
    } finally {
      setBusy(null);
    }
  };

  if (written) return <FactUpdated item={item} written={written} onDone={() => onDismissFact(item.sentence)} />;

  return (
    <article data-also={item.kind} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
      <span className="text-xs font-semibold text-muted-foreground">Still true?</span>
      <FactQuote item={item} expanded={expanded} onToggle={() => setExpanded((open) => !open)} />
      <div className="mt-0.5 flex gap-2">
        <button type="button" onClick={() => void confirm()} disabled={busy !== null} aria-busy={busy === "confirm" || undefined} className={CARD_PRIMARY}>
          <BusyLabel busy={busy === "confirm"}>Still true</BusyLabel>
        </button>
      </div>
      <form
        className="mt-1 flex flex-col gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <label htmlFor={fieldId} className="text-[13px] font-medium text-muted-foreground">
          Not any more? Say what changed
        </label>
        <div className="flex gap-2">
          <input
            id={fieldId}
            type="text"
            value={update}
            maxLength={UPDATE_MAX}
            onChange={(event) => setUpdate(event.target.value)}
            placeholder="e.g. I moved to Lisbon in November"
            readOnly={busy === "update"}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-[15px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <button type="submit" disabled={busy !== null} aria-busy={busy === "update" || undefined} className={`relative ${CARD_SECONDARY} disabled:opacity-50`}>
            <BusyLabel busy={busy === "update"}>Update</BusyLabel>
          </button>
        </div>
      </form>
      {problem && <Problem>{problem}</Problem>}
      <Link href={item.href} className="self-start text-[13px] text-muted-foreground underline underline-offset-2 hover:text-foreground">
        Or edit it in Settings
      </Link>
    </article>
  );
}

function AlsoTodayCard({
  item,
  now,
  busyIds,
  onConfirmFact,
  onUpdateFact,
  onDismissFact,
  onSaveLink,
}: Omit<AlsoTodayProps, "items"> & { item: AlsoTodayItem }) {
  const [problem, setProblem] = useState<string | null>(null);

  if (item.kind === "fact_stale") {
    return <FactCard item={item} onConfirmFact={onConfirmFact} onUpdateFact={onUpdateFact} onDismissFact={onDismissFact} />;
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
