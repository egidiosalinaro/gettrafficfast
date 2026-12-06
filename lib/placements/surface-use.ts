/**
 * Which platforms a site replies on (2026-12-06), from two sources: what the
 * person said (Settings → Voice and facts, "Where you reply":
 * `excludedSurfaces`) and what they did.
 *
 * The case: Run my day proposed LinkedIn posts to a person who had never
 * posted a reply on LinkedIn, after dozens of LinkedIn finds had gone by
 * unanswered. A proposal nobody acts on is noise in To do and, upstream, a
 * paid search and a paid judgement.
 *
 * The learned rule: a platform where the site has never marked a reply as
 * posted, and where at least `QUIET_AFTER` proposals were passed over
 * (skipped by the person, or left until they expired), is quiet. A quiet
 * platform is not searched and its finds leave To do, exactly like one the
 * person turned off; the first reply the person marks as posted there (from
 * the Archive, or a post they add themselves) ends it, because the rule
 * counts posted replies first. Filtered out (by the rules or the qualifier)
 * is not a proposal: the person never saw it.
 *
 * Pure: the rows are the count rows the inbox already reads.
 */

import { isExpired, isMine, type ViewRow } from "./inbox-view";

/** Passed-over proposals, with no reply ever posted, that make a platform quiet. */
export const QUIET_AFTER = 10;

export interface SurfaceUse {
  surface: string;
  /** Replies marked as posted there, removed ones included: they were posted. */
  posted: number;
  /** Proposals skipped by the person or left to expire. */
  passedOver: number;
  /** "off": the person turned it off. "quiet": learned, as above. "on": proposed. */
  state: "on" | "off" | "quiet";
}

/** Per platform, what the site did with what it was shown. Platforms with no row are not listed. */
export function surfaceUse(
  rows: readonly ViewRow[],
  excluded: readonly string[],
  now: number
): SurfaceUse[] {
  const by = new Map<string, { posted: number; passedOver: number }>();
  for (const row of rows) {
    const surface = row.surface;
    if (!surface) continue;
    const entry = by.get(surface) ?? { posted: 0, passedOver: 0 };
    if (row.status === "published_manually") entry.posted += 1;
    else if (row.status === "dismissed" || (!isMine(row) && isExpired(row, now))) entry.passedOver += 1;
    by.set(surface, entry);
  }
  const off = new Set(excluded);
  for (const surface of off) if (!by.has(surface)) by.set(surface, { posted: 0, passedOver: 0 });
  return [...by.entries()].map(([surface, use]) => ({
    surface,
    ...use,
    state: off.has(surface) ? "off" : use.posted === 0 && use.passedOver >= QUIET_AFTER ? "quiet" : "on",
  }));
}

/** The platforms not proposed now: turned off, or quiet. */
export function silencedSurfaces(use: readonly SurfaceUse[]): Set<string> {
  return new Set(use.filter((u) => u.state !== "on").map((u) => u.surface));
}

/**
 * The sentence for a platform that is not proposed, as Settings and the
 * tools say it; null for one that is.
 */
export function surfaceUseLine(use: SurfaceUse, label: string): string | null {
  if (use.state === "off") return `${label} is off: GTF does not look there.`;
  if (use.state === "quiet") {
    return `${label} is paused: you never posted a reply there, and ${use.passedOver} proposals went by. Post one there (from the Archive or your own) and GTF looks again.`;
  }
  return null;
}

