import { fitXLength, tellsIn, withoutTells, xLength } from "@/lib/placements/audit";
import { claimSentences, declaredByAboutYou } from "@/lib/placements/numeric-claims";
import type { XPostKind } from "./kinds";

/**
 * The check every post of the site's own passes before it is saved
 * (docs/X_POSTS.md, "The check"). Pure: no I/O.
 *
 * The reply gate's truth rules, applied to the account's own post:
 *
 * - **Nothing invented.** Every figure in the post (any number, and the
 *   "doubled", "3x" kind) is in the material recorded on the draft, About
 *   you or Facts for articles; every claim the writer declares names the
 *   material it rests on. A claim with no source, or a source that is not
 *   on the draft, stops it.
 * - **No hype.** The account may name its own product (it is the site's own
 *   account, unlike a reply), but never with a superlative it cannot back:
 *   "#1", "revolutionary", "game-changer", "guaranteed", "world-class".
 * - **Nobody named.** No @handle: a lesson from a reply never names or
 *   quotes the person it answered, and no post tags anyone.
 * - **Links.** An article's post carries exactly its article's link; every
 *   other post carries none.
 * - **X's length.** 280 characters as X counts them (a link counts 23), the
 *   limit of an account without a paid subscription: GTF does not know the
 *   account's plan, so it assumes the lower limit.
 * - **A person's voice.** The sentences the reply gate refuses as a model's
 *   (`withoutTells`) are taken out before the judgement; a post left with
 *   nothing is stopped.
 */

export const X_POST_CHECK_IDS = ["empty", "length", "links", "handles", "hype", "numbers", "claims_sourced"] as const;
export type XPostCheckId = (typeof X_POST_CHECK_IDS)[number];

export interface XPostCheck {
  id: XPostCheckId;
  status: "pass" | "fail";
  detail: string;
}

export interface XPostAudit {
  status: "passed" | "blocked";
  checks: XPostCheck[];
  /** The sentences taken out as a model's tells before the judgement, as the checklist names them. */
  removedTells: string[];
}

/** One piece of material handed to the writer and recorded on the draft. */
export interface XPostSource {
  /** "s1", "s2": how the writer's claims point at it. */
  id: string;
  type: "article" | "article_facts" | "question" | "thread" | "reply";
  /** What it is, in a few words: the article's title, "Facts for articles", the question. */
  label: string;
  text: string;
  url: string | null;
}

export interface XPostClaim {
  claim: string;
  /** The id of the source it rests on. */
  source: string;
}

export interface XPostGateContext {
  kind: XPostKind;
  sources: readonly XPostSource[];
  /** About you and Facts for articles: what the writer may state about themselves. */
  aboutYou: string;
  articleFacts: string;
  /** The article's link, for an article's post; null otherwise. */
  linkUrl: string | null;
  /** X's limit for the account; 280 when its plan is unknown. */
  maxChars?: number;
}

/** X's limit for a post when the account's plan is unknown (no paid subscription assumed). */
export const X_POST_LIMIT = 280;

const URL_IN_TEXT = /\bhttps?:\/\/[^\s)]+|\bwww\.[^\s)]+/gi;
const HANDLE = /(^|[^\w@])@([A-Za-z0-9_]{1,15})\b/;

/**
 * Superlatives a post cannot back. Short on purpose: "the best way to start
 * is" is advice, not hype, so a bare "best" is not here.
 */
const HYPE =
  /(#1\b|\bnumber one\b|\brevolution(ary|ize|ise)\b|\bgame[- ]?chang(er|ing)\b|\bguarantee[ds]?\b|\bworld[- ]class\b|\bbest[- ]in[- ]class\b|\bindustry[- ]leading\b|\bunbeatable\b|\bunmatched\b|\bskyrocket|\blike never before\b|\bcutting[- ]edge\b|\b10x your\b)/i;

/** The figures a text states, as digits: "12", "4.5", "2,000" read as "2000". */
function figures(text: string): string[] {
  return [...text.replace(URL_IN_TEXT, " ").matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => m[0].replace(/,(?=\d{3}\b)/g, ""));
}

function normalizedFigures(text: string): Set<string> {
  return new Set(figures(text));
}

/**
 * The post with the writer's tells taken out and fitted to X's count, the
 * article's link put back at the end when the post is an announcement.
 * What `auditXPost` then judges, and what is saved.
 */
export function prepareXPost(text: string, ctx: Pick<XPostGateContext, "linkUrl" | "maxChars">): { body: string; removedTells: string[] } {
  const limit = ctx.maxChars ?? X_POST_LIMIT;
  // The writer is asked for the text alone; the link is added here, once.
  let words = text.replace(URL_IN_TEXT, " ").replace(/[ \t]{2,}/g, " ").trim();
  const removedTells = tellsIn(words, "short_comment");
  if (removedTells.length > 0) words = withoutTells(words, "short_comment");
  if (!ctx.linkUrl) return { body: fitXLength(words, limit), removedTells };
  const room = limit - xLength(` ${ctx.linkUrl}`) - 1;
  const fitted = fitXLength(words, Math.max(0, room));
  return { body: fitted ? `${fitted}\n\n${ctx.linkUrl}` : "", removedTells };
}

/** Judges a post of the site's own. Every check that does not pass stops it. */
export function auditXPost(body: string, claims: readonly XPostClaim[], ctx: XPostGateContext, removedTells: string[] = []): XPostAudit {
  const limit = ctx.maxChars ?? X_POST_LIMIT;
  const checks: XPostCheck[] = [];
  const text = body.trim();
  const push = (id: XPostCheckId, ok: boolean, pass: string, fail: string) => checks.push({ id, status: ok ? "pass" : "fail", detail: ok ? pass : fail });

  push("empty", text.length > 0, "Has text.", removedTells.length > 0 ? `Nothing was left once the sentences a model writes were taken out: ${removedTells.join(", ")}.` : "The post is empty.");

  const length = xLength(text);
  push("length", length <= limit, `${length} of ${limit} characters, as X counts them.`, `${length} characters, over X's ${limit}.`);

  const urls = [...text.matchAll(URL_IN_TEXT)].map((m) => m[0].replace(/[.,;:!?]+$/, ""));
  if (ctx.kind === "article" && ctx.linkUrl) {
    const ok = urls.length === 1 && urls[0] === ctx.linkUrl;
    push("links", ok, "Carries the article's link, and no other.", urls.length === 0 ? "The article's link is missing." : "Carries a link that is not the article's.");
  } else {
    push("links", urls.length === 0, "No link.", "Carries a link: only a post that announces an article carries one, its own.");
  }

  const handle = HANDLE.exec(text);
  push("handles", !handle, "Names no account.", `Names @${handle?.[2] ?? ""}: a post never tags or names anyone, and a lesson from a reply never names the person it answered.`);

  const hype = HYPE.exec(text);
  push("hype", !hype, "No claim it cannot back.", `"${hype?.[0] ?? ""}" is a claim nobody can check: say what the product does instead.`);

  // Every figure in the post must be in what the writer was given.
  const material = [...ctx.sources.map((s) => `${s.label}\n${s.text}`), ctx.aboutYou, ctx.articleFacts].join("\n");
  const known = normalizedFigures(material);
  const unknown = [...new Set(figures(text).filter((figure) => !known.has(figure)))];
  const words = claimSentences(text.replace(URL_IN_TEXT, " ")).filter((sentence) => !declaredByAboutYou(sentence, material));
  const numbersOk = unknown.length === 0 && words.length === 0;
  push(
    "numbers",
    numbersOk,
    "Every figure is in the material recorded on the draft.",
    unknown.length > 0
      ? `States ${unknown.join(", ")}, which nothing on the draft says.`
      : `Claims a figure nothing on the draft says: "${(words[0] ?? "").slice(0, 120)}".`
  );

  const ids = new Set(ctx.sources.map((s) => s.id));
  const unsourced = claims.filter((c) => !ids.has(c.source));
  push(
    "claims_sourced",
    unsourced.length === 0,
    claims.length === 0 ? "Declares no factual claim." : `Each of its ${claims.length} claim${claims.length === 1 ? "" : "s"} names its source.`,
    `A claim rests on nothing recorded on the draft: "${(unsourced[0]?.claim ?? "").slice(0, 120)}".`
  );

  return { status: checks.every((c) => c.status === "pass") ? "passed" : "blocked", checks, removedTells };
}

/** What the card and the tool say when a check stopped a draft: the first failing checks, in a sentence. */
export function auditProblem(audit: XPostAudit): string {
  const failing = audit.checks.filter((c) => c.status === "fail").slice(0, 2);
  return failing.map((c) => c.detail).join(" ");
}
