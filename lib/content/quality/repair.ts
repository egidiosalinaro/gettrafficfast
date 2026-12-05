import { HTMLElement, Node, parse } from "node-html-parser";
import { isDataHeading } from "../anatomy";
import { collapseWhitespace, countWords } from "../text";
import { AuditFindingLike, isBlockingFinding } from "./blocking";
import { figuresIn, GateContext, lookalikeHosts, privateFigures, unsupportedNumbers } from "./claims";
import { unknownCompanies, unsupportedOfferings } from "./facts";

/**
 * The last automatic repair of a held draft, with no model: the blocks that
 * carry what holds it are taken out of the document, and the caller runs the
 * whole pipeline and every gate again on what is left. It never rewrites a
 * sentence. A block is a paragraph, a list item, a quote, a table row; what
 * marks it is the gates' own detectors run on that block alone (a figure no
 * source supports, a figure from About you, a look-alike address, an
 * offering the business never stated, a company no source names), plus the
 * figures a blocking audit finding names. A "From our data" section is
 * removed whole when asked, since every figure in it is presented as the
 * site's own data.
 *
 * Null when the draft cannot be repaired this way: the problem sits in a
 * heading (the outline and its anchors would no longer match), nothing was
 * found to remove, or removing it would cost more than
 * `MAX_REMOVED_SHARE` of the words. Pure: no I/O, no model.
 */

/** Removing more than this share of the words is a different article, not a repair. */
export const MAX_REMOVED_SHARE = 0.25;

/** Shown in the article's record of what was removed: enough to recognise the block. */
const SNIPPET_CHARS = 160;

const LEAF_BLOCKS = "p, li, blockquote, td, th, dd, dt, figcaption";
const HEADINGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);

export interface TrimOptions {
  /** Figures named by a blocking audit finding: a block stating one is removed. */
  figures?: ReadonlySet<string>;
  /** Remove the "From our data" section, heading and all. */
  dropDataSection?: boolean;
}

export interface TrimResult {
  bodyHtml: string;
  /** The text of each block taken out, clamped. */
  removed: string[];
}

function textOf(el: HTMLElement): string {
  return collapseWhitespace(el.structuredText ?? el.text);
}

function flagged(el: HTMLElement, context: GateContext, figures: ReadonlySet<string>): boolean {
  const html = el.toString();
  if (unsupportedNumbers(html, context).length > 0) return true;
  if (privateFigures(html, context).length > 0) return true;
  if (lookalikeHosts(html, context).length > 0) return true;
  // The fact gate (facts.ts): an offering the business never stated, a company no source names.
  if (unsupportedOfferings(html, context).length > 0) return true;
  if (unknownCompanies(html, context).length > 0) return true;
  if (figures.size > 0) {
    for (const figure of figuresIn(textOf(el))) if (figures.has(figure)) return true;
  }
  return false;
}

/** The element to take out for a flagged leaf: a table cell takes its row with it. */
function removable(el: HTMLElement): HTMLElement {
  if (el.tagName === "TD" || el.tagName === "TH") {
    const row = el.closest("tr");
    if (row) return row as HTMLElement;
  }
  return el;
}

function elementChildren(el: HTMLElement): HTMLElement[] {
  return el.childNodes.filter((child: Node): child is HTMLElement => child instanceof HTMLElement);
}

/** A list, a table or a quote left with nothing in it goes too. */
function pruneEmptyContainers(root: HTMLElement): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const el of root.querySelectorAll("ul, ol, tbody, thead, table, blockquote")) {
      const empty =
        el.tagName === "TABLE" ? el.querySelectorAll("tr").length === 0 : elementChildren(el).length === 0 && !textOf(el);
      if (empty) {
        el.remove();
        changed = true;
      }
    }
  }
}

function dropDataSection(root: HTMLElement, removed: string[]): void {
  let inSection = false;
  for (const child of elementChildren(root)) {
    if (child.tagName === "H2") {
      if (inSection) break;
      inSection = isDataHeading(textOf(child));
    }
    if (inSection) {
      const text = textOf(child);
      if (text) removed.push(text.slice(0, SNIPPET_CHARS));
      child.remove();
    }
  }
}

export function trimUnverifiable(bodyHtml: string, context: GateContext, options: TrimOptions = {}): TrimResult | null {
  const root = parse(bodyHtml, { comment: false });
  const figures = options.figures ?? new Set<string>();
  const wordsBefore = countWords(textOf(root));
  const removed: string[] = [];

  if (options.dropDataSection) dropDataSection(root, removed);

  // A heading that states the problem cannot be removed without breaking
  // the outline the document was canonicalised from.
  for (const heading of root.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (flagged(heading, context, figures)) return null;
  }

  // The innermost flagged blocks only: a list item whose paragraph is
  // flagged goes, the list around it stays.
  const leaves = root.querySelectorAll(LEAF_BLOCKS).filter((el) => flagged(el, context, figures));
  const targets = leaves.filter(
    (el) => !el.querySelectorAll(LEAF_BLOCKS).some((inner) => leaves.includes(inner))
  );
  for (const el of targets) {
    const target = removable(el);
    if (HEADINGS.has(target.tagName)) return null;
    const text = textOf(target);
    if (text) removed.push(text.slice(0, SNIPPET_CHARS));
    target.remove();
  }

  if (removed.length === 0) return null;
  pruneEmptyContainers(root);

  const wordsAfter = countWords(textOf(root));
  if (wordsBefore > 0 && (wordsBefore - wordsAfter) / wordsBefore > MAX_REMOVED_SHARE) return null;

  return { bodyHtml: root.toString(), removed };
}

/** Under this a figure is a list count or a step number far more often than a claim. */
const MIN_NAMED_FIGURE = 10;

/**
 * The figures an audit finding names that can mark a block: not years, not
 * 0, and not small whole numbers ("3 steps"), which a finding repeats from
 * the article's structure as often as from a claim.
 */
export function namedFigures(message: string): Set<string> {
  const figures = new Set<string>();
  for (const value of figuresIn(message)) {
    if (/^(?:19|20)\d{2}$/.test(value) || value === "0") continue;
    if (!value.includes(".") && Number(value) < MIN_NAMED_FIGURE) continue;
    figures.add(value);
  }
  return figures;
}

/**
 * The audit findings read again against a trimmed body. A blocking finding
 * that names figures, none of which the body still states, was about a
 * block that is gone: it is kept as an `info` note saying so. Any other
 * finding stands as it was, so one that names no figure still holds.
 */
export function findingsAfterTrim<F extends AuditFindingLike>(findings: F[], bodyText: string, trimmed = true): F[] {
  const left = figuresIn(bodyText);
  return findings.map((finding) => {
    if (!isBlockingFinding(finding)) return finding;
    const named = namedFigures(finding.message);
    if (named.size === 0 || [...named].some((figure) => left.has(figure))) return finding;
    return {
      ...finding,
      severity: "info",
      message: trimmed
        ? `Removed automatically: the block stating ${[...named].join(", ")} was taken out. The audit said: ${finding.message}`
        : `Not in the article: it does not state ${[...named].join(", ")}. The audit said: ${finding.message}`,
    };
  });
}
