import { HTMLElement, parse } from "node-html-parser";
import { anatomyLabels, isFaqHeading, isReadNextHeading, readShortVersion } from "@/lib/content/anatomy";
import { clampText, collapseWhitespace, countWords, slugify } from "@/lib/content/text";
import type { CanonicalArticle, CanonicalHeading } from "@/lib/content/types";

/**
 * Grow what Google already shows: the two blocks it writes into an article's
 * body (docs/LIFECYCLE.md), built on the parsed tree (AGENTS §16), never on
 * the source string. Text is escaped; the only elements written are `<p>`,
 * `<strong>`, `<h2>` and `<h3>`. Pure.
 *
 * - `withAnswerBlock`: the answer right under the headline, as the article
 *   anatomy's short version ("<p><strong>The short version:</strong> …</p>"):
 *   the existing one's text is replaced, label kept; with none, one is added
 *   first.
 * - `withFaq`: questions appended to the article's FAQ section, or a new
 *   "Frequently asked questions" section before Read next.
 *
 * `headings`, `excerpt` and `wordCount` are recomputed from the new body so
 * the Canonical Article's invariants hold (every h2/h3 has a unique id,
 * `headings` mirrors them).
 */

const isElement = (node: unknown): node is HTMLElement => node instanceof HTMLElement;
const tagOf = (node: HTMLElement) => node.tagName?.toUpperCase() ?? "";

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const FAQ_TITLE: Record<string, string> = {
  en: "Frequently asked questions",
  it: "Domande frequenti",
  es: "Preguntas frecuentes",
  fr: "Questions fréquentes",
  de: "Häufig gestellte Fragen",
};

export function faqTitle(language: string | null | undefined): string {
  return FAQ_TITLE[(language ?? "").trim().toLowerCase().slice(0, 2)] ?? FAQ_TITLE.en;
}

/** Ids for every h2/h3 that lacks one, unique in the document; `headings` read back in order. */
function settle(root: HTMLElement): CanonicalHeading[] {
  const all = root.querySelectorAll("h2, h3");
  const used = new Set(all.map((el) => el.getAttribute("id")).filter((id): id is string => Boolean(id)));
  for (const el of all) {
    if (el.getAttribute("id")) continue;
    const base = slugify(el.text) || "section";
    let id = base;
    let n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    el.setAttribute("id", id);
  }
  return all.map((el) => ({ level: (tagOf(el) === "H2" ? 2 : 3) as 2 | 3, id: el.getAttribute("id") ?? "", text: collapseWhitespace(el.text) }));
}

function finish(canonical: CanonicalArticle, root: HTMLElement, excerpt?: string): CanonicalArticle {
  const headings = settle(root);
  const bodyHtml = root.toString().trim();
  return {
    ...canonical,
    bodyHtml,
    headings,
    wordCount: countWords(root.text),
    ...(excerpt ? { excerpt: clampText(excerpt, 160) } : {}),
  };
}

/** The answer under the headline (the short version's text), or null when the article does not open with one. */
export function openingAnswer(bodyHtml: string): string | null {
  return readShortVersion(bodyHtml)?.text ?? null;
}

/** The article with `answer` as its short version (replaced, label kept; or added first). */
export function withAnswerBlock(canonical: CanonicalArticle, answer: string): CanonicalArticle {
  const root = parse(canonical.bodyHtml, { comment: false });
  const blocks = root.childNodes.filter(isElement).filter((node) => tagOf(node) !== "FIGURE");
  const short = readShortVersion(canonical.bodyHtml);
  const text = escapeText(collapseWhitespace(answer));
  if (short && blocks[0]) {
    const first = blocks[0];
    const labelOnly = collapseWhitespace(first.text).length <= short.label.length + 2;
    if (labelOnly && blocks[1] && tagOf(blocks[1]) === "P") {
      blocks[1].set_content(text);
    } else {
      first.set_content(`<strong>${escapeText(short.label)}:</strong> ${text}`);
    }
  } else {
    const paragraph = `<p><strong>${escapeText(anatomyLabels(canonical.language).shortVersion)}:</strong> ${text}</p>`;
    const firstBlock = blocks[0];
    if (firstBlock) firstBlock.insertAdjacentHTML("beforebegin", paragraph);
    else root.insertAdjacentHTML("afterbegin", paragraph);
  }
  return finish(canonical, root, answer);
}

export interface FaqItem {
  question: string;
  answer: string;
}

/**
 * The article with `items` added to its FAQ: appended at the end of an
 * existing FAQ section, or as a new section before Read next (at the end
 * without one). A question the article already asks (same text) is not
 * added twice. Returns the article unchanged with `added: 0` when nothing
 * is new.
 */
export function withFaq(canonical: CanonicalArticle, items: readonly FaqItem[]): { canonical: CanonicalArticle; added: number } {
  const root = parse(canonical.bodyHtml, { comment: false });
  const known = new Set(root.querySelectorAll("h2, h3").map((h) => collapseWhitespace(h.text).toLowerCase()));
  const fresh = items.filter((item) => {
    const key = collapseWhitespace(item.question).toLowerCase();
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  if (fresh.length === 0) return { canonical, added: 0 };
  const html = fresh.map((item) => `<h3>${escapeText(collapseWhitespace(item.question))}</h3><p>${escapeText(collapseWhitespace(item.answer))}</p>`).join("");

  const top = root.childNodes.filter(isElement);
  const faqAt = top.findIndex((node) => tagOf(node) === "H2" && isFaqHeading(node.text));
  if (faqAt !== -1) {
    // The end of the FAQ section: the last block before the next h2.
    let last = top[faqAt];
    for (let i = faqAt + 1; i < top.length && tagOf(top[i]) !== "H2"; i += 1) last = top[i];
    last.insertAdjacentHTML("afterend", html);
  } else {
    const section = `<h2>${escapeText(faqTitle(canonical.language))}</h2>${html}`;
    const readNext = top.find((node) => tagOf(node) === "H2" && isReadNextHeading({ id: node.getAttribute("id"), text: node.text }));
    if (readNext) readNext.insertAdjacentHTML("beforebegin", section);
    else root.insertAdjacentHTML("beforeend", section);
  }
  return { canonical: finish(canonical, root), added: fresh.length };
}
