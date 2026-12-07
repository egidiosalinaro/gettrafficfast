"use client";

import { useState } from "react";
import { BusyLabel, Problem } from "@/components/placements/ui";

/**
 * Two lines Today says above its list (2026-12-08), each from `GET /api/today`
 * (lib/today/read.ts), which `get_today` answers too:
 *
 * - Another of the person's sites has replies waiting: its name, how many,
 *   and one button that switches to it (the switcher's own route). The case:
 *   the owner's agent ran his day on one site while this screen had the
 *   other selected, and To do looked empty of everything the agent listed.
 * - Replies left To do in the last day because their window ended: how
 *   many, and the Archive, where they still can be answered. A reply an
 *   agent listed this morning is said to have expired, never just gone.
 */

export interface OtherSite {
  id: string;
  name: string;
  domain: string | null;
  todo: number | null;
}

const SECONDARY =
  "relative inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground hover:bg-muted/60 disabled:opacity-50 md:min-h-9";

/** "GetTrafficFast has 80 replies to do." */
export function otherSiteLine(site: OtherSite): string {
  const count = site.todo ?? 0;
  return `${site.name} has ${count === 1 ? "1 reply" : `${count} replies`} to do.`;
}

/** The other sites worth saying: the ones with replies waiting. */
export function sitesWithReplies(sites: readonly OtherSite[] | null | undefined): OtherSite[] {
  return (sites ?? []).filter((site) => (site.todo ?? 0) > 0);
}

export function OtherSitesNote({ sites, current }: { sites: readonly OtherSite[]; current: string | null }) {
  const [switching, setSwitching] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const waiting = sitesWithReplies(sites);
  if (waiting.length === 0) return null;

  const switchTo = async (id: string) => {
    setSwitching(id);
    setProblem(null);
    try {
      const response = await fetch("/api/business/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessId: id }),
      });
      if (!response.ok) throw new Error("switch failed");
      // Everything on screen is the old site's: reload, as the switcher does.
      window.location.reload();
    } catch {
      setSwitching(null);
      setProblem("The site was not switched. Try again, or pick it in the site menu.");
    }
  };

  return (
    <section aria-label="Your other sites" className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
      {waiting.map((site) => (
        <div key={site.id} className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm">
            {current && <span className="text-muted-foreground">This is {current}. </span>}
            {otherSiteLine(site)}
          </p>
          <button type="button" className={SECONDARY} disabled={switching !== null} onClick={() => void switchTo(site.id)}>
            <BusyLabel busy={switching === site.id}>Switch to {site.name}</BusyLabel>
          </button>
        </div>
      ))}
      {problem && <Problem>{problem}</Problem>}
    </section>
  );
}

export function ExpiredNote({ line, onOpenArchive }: { line: string | null | undefined; onOpenArchive: () => void }) {
  if (!line) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border p-3">
      <p className="text-sm text-muted-foreground">{line}</p>
      <button type="button" className={SECONDARY} onClick={onOpenArchive}>
        See Archive
      </button>
    </div>
  );
}
