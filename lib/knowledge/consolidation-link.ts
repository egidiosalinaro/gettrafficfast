import { HTMLElement, parse } from "node-html-parser";
import { readShortVersion } from "@/lib/content/anatomy";
import type { CanonicalArticle } from "@/lib/content/types";
import { linksTo } from "./linking";

/**
 * The link an overlapping page gets to the article the site keeps on the
 * same topic (the overlap fixes' `consolidate`, docs/LIFECYCLE.md
 * "Overlapping articles"): one short paragraph near the top, right after the
 * short version, so a reader and a crawler both find the article kept first.
 *
 * Built on the parsed tree (AGENTS §16): the only elements written are a
 * `<p>` and its `<a>`, the text escaped. A page that already links to the
 * article kept is left as it is: never two links to one target in a page.
 */

const LEAD: Record<string, string> = {
  en: "The complete guide to this topic is",
  it: "La guida completa a questo argomento è",
  es: "La guía completa sobre este tema es",
  fr: "Le guide complet sur ce sujet est",
  de: "Der vollständige Leitfaden zu diesem Thema ist",
};

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const isElement = (node: unknown): node is HTMLElement => node instanceof HTMLElement;

/** The sentence's opening words in the article's language; English otherwise. */
export function consolidationLead(language: string | null | undefined): string {
  return LEAD[(language ?? "").trim().toLowerCase().slice(0, 2)] ?? LEAD.en;
}

export type ConsolidationLink = { linked: true; bodyHtml: string } | { linked: false; reason: string };

export function addConsolidationLink(article: Pick<CanonicalArticle, "bodyHtml" | "language">, target: { url: string; title: string }): ConsolidationLink {
  if (!/^https?:\/\//i.test(target.url)) return { linked: false, reason: "the article kept has no live address" };
  if (linksTo(article.bodyHtml, target.url)) return { linked: false, reason: "the page already links to the article kept" };

  const root = parse(article.bodyHtml, { comment: false });
  const blocks = root.childNodes.filter(isElement).filter((node) => node.tagName?.toUpperCase() !== "FIGURE");
  let after: HTMLElement | null = null;
  const short = readShortVersion(article.bodyHtml);
  if (short && blocks[0]) {
    // A label alone in its paragraph takes the next paragraph as its answer.
    const labelOnly = blocks[0].text.replace(/\s+/g, " ").trim().length <= short.label.length + 2;
    after = labelOnly && blocks[1] ? blocks[1] : blocks[0];
  }
  const href = target.url.replace(/"/g, "%22");
  const paragraph = `<p>${escapeText(consolidationLead(article.language))} <a href="${href}">${escapeText(target.title)}</a>.</p>`;
  if (after) after.insertAdjacentHTML("afterend", paragraph);
  else root.insertAdjacentHTML("afterbegin", paragraph);
  return { linked: true, bodyHtml: root.toString() };
}
