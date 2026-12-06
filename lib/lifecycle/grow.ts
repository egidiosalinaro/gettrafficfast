import { formatDay, roundPosition } from "@/lib/format";
import { keywordTokens, wordSimilarity } from "@/lib/keywords/duplicates";
import { checkHeadline, checkMetaDescription, checkMetaTitle, dayOf, type MetaCheck } from "./push";

/**
 * Grow what Google already shows (docs/LIFECYCLE.md, "Grow what Google
 * already shows"), the pure half.
 *
 * Google already shows a site's articles for searches people make; most of
 * them sit at positions 4 to 20 and get few clicks or none, often because
 * the title does not say the search. Writing one more article a day does
 * not fix that. This file decides, from stored Search Console rows only:
 *
 * - how far an article's clicks are from what its position should earn
 *   (`expectedCtr`, `growOpportunity`): the opportunity;
 * - which articles are grown today (`selectGrowCandidates`), and how many
 *   are waiting (the Autopilot cadence reads it);
 * - what each needs, in order (`planGrowActions`): a title that says the
 *   search, an answer under the headline, links from the site's pages, a
 *   short FAQ from the other searches that show it;
 * - whether what the model proposed may go live (`checkSearchTitle`,
 *   `checkGrowHeadline`, `checkGrowDescription`, `checkAnswer`,
 *   `checkFaqItem`): the search in it, the lengths, no clickbait, no figure
 *   or year the article does not state, words taken from the article;
 * - the outcome 21 days after (`growOutcome`, `growLine`).
 *
 * No I/O, no model, no clock but the one passed in.
 */

// ── Expected click-through rate ────────────────────────────────────────────

/**
 * What share of the people who see a result at a position click it,
 * roughly: a simple table rounded from the public click-through studies of
 * Google's organic results (2023 to 2025), not a measurement of this site.
 * It is the yardstick the opportunity is measured against, nothing more;
 * the same table for every site and every search, so the ranking between
 * articles is fair even where the absolute values are off for a niche.
 */
export const EXPECTED_CTR_TABLE: ReadonlyArray<{ from: number; to: number; ctr: number }> = [
  { from: 1, to: 1, ctr: 0.3 },
  { from: 2, to: 2, ctr: 0.16 },
  { from: 3, to: 3, ctr: 0.1 },
  { from: 4, to: 4, ctr: 0.07 },
  { from: 5, to: 5, ctr: 0.05 },
  { from: 6, to: 6, ctr: 0.04 },
  { from: 7, to: 7, ctr: 0.03 },
  { from: 8, to: 8, ctr: 0.025 },
  { from: 9, to: 10, ctr: 0.02 },
  { from: 11, to: 15, ctr: 0.01 },
  { from: 16, to: 20, ctr: 0.007 },
  { from: 21, to: 30, ctr: 0.004 },
  { from: 31, to: 40, ctr: 0.002 },
];
/** Below position 40. */
const DEEP_CTR = 0.001;

/** The expected click-through rate at an average position (rounded to the nearest place); null without a position. */
export function expectedCtr(position: number | null): number | null {
  if (position === null || !Number.isFinite(position)) return null;
  const place = Math.max(1, Math.round(position));
  return EXPECTED_CTR_TABLE.find((row) => place >= row.from && place <= row.to)?.ctr ?? DEEP_CTR;
}

// ── The opportunity ────────────────────────────────────────────────────────

/** The top 3 is defended, never touched by growth. */
export const GROW_MIN_POSITION = 4;
/** Deeper than this, the article is absent rather than shown. */
export const GROW_MAX_POSITION = 40;
/** Positions 4 to 20 count in full; 21 to 40 at half weight (pages 3 and 4: still worth a link, rarely a title). */
export const GROW_FAVOURED_MAX_POSITION = 20;
export const GROW_DEEP_WEIGHT = 0.5;
/** Under this many impressions in 28 days for its main search, a click-through rate is a handful of searches. */
export const GROW_MIN_QUERY_IMPRESSIONS = 20;
/** An article grown (or pushed, or skipped) less than this long ago is left alone, so the change can be measured. */
export const GROW_COOLDOWN_DAYS = 21;
/** At most this many articles grown per site per day. */
export const GROWS_PER_SITE_PER_DAY = 2;
/** The outcome is read this many days after the change went live. */
export const GROW_OUTCOME_DAYS = 21;
/** Another search of the same page becomes a FAQ question from this many impressions in 28 days. */
export const GROW_FAQ_MIN_IMPRESSIONS = 5;
/** Questions added at most per article. */
export const GROW_FAQ_MAX = 4;
/** With this many opportunities waiting on a site, Autopilot writes one new article every 2 days instead of every day. */
export const GROW_CADENCE_THRESHOLD = 5;
export const GROW_SLOW_CADENCE_DAYS = 2;

export interface PageQuery {
  query: string;
  impressions: number;
  clicks: number;
  /** Impression-weighted; null with no impression. */
  position: number | null;
}

export type GrowExclusion =
  | "not_measured"
  | "too_few_impressions"
  | "top_three"
  | "too_deep"
  | "earns_expected"
  | "not_live"
  | "folded"
  | "busy"
  | "grown_recently"
  | "edited_recently"
  | "over_daily_cap";

export const GROW_EXCLUSION_TEXT: Record<GrowExclusion, string> = {
  not_measured: "Search Console lists no search for this page yet: not measured",
  too_few_impressions: `its main search has fewer than ${GROW_MIN_QUERY_IMPRESSIONS} impressions in 28 days`,
  top_three: "already in Google's top 3 for its main search: defended, not changed",
  too_deep: `deeper than position ${GROW_MAX_POSITION} for its main search`,
  earns_expected: "already gets the clicks its position should earn",
  not_live: "not live on the site",
  folded: "folded into another article of the site on the same topic",
  busy: "a refresh, a growth or an overlap fix is already running",
  grown_recently: `changed by growth less than ${GROW_COOLDOWN_DAYS} days ago: its result is being measured`,
  edited_recently: "changed less than 14 days ago: no clean baseline yet",
  over_daily_cap: `the site's ${GROWS_PER_SITE_PER_DAY} articles for today are taken: it waits for the next day`,
};

export interface GrowOpportunity {
  /** The search the page already gets most impressions for. */
  query: string;
  impressions: number;
  clicks: number;
  /** clicks / impressions; never null here (impressions ≥ the minimum). */
  ctr: number;
  position: number;
  expectedCtr: number;
  /** impressions × (expected − actual): the clicks it is missing over 28 days, one decimal. */
  missedClicks: number;
  /** missedClicks, at half weight for positions 21 to 40: what ranks the site's articles. */
  score: number;
  /** The page's other searches with impressions, for the FAQ (largest first, at most 10). */
  otherQueries: PageQuery[];
}

/** The page's main search: the most impressions, then the most clicks, then alphabetical (stable). */
export function targetQuery(queries: readonly PageQuery[]): PageQuery | null {
  const usable = queries.filter((q) => q.query.trim().length >= 2 && q.impressions > 0);
  if (usable.length === 0) return null;
  return [...usable].sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks || a.query.localeCompare(b.query))[0];
}

/**
 * One article's opportunity from its Search Console searches over 28 days
 * (search_queries, summed across its addresses). Honest: an article with no
 * search is "not measured", never a score of 0; one that already earns what
 * its position should is not an opportunity.
 */
export function growOpportunity(
  queries: readonly PageQuery[],
  options: { ignoreBand?: boolean } = {}
): { ok: true; opportunity: GrowOpportunity } | { ok: false; reason: GrowExclusion; query?: PageQuery } {
  const top = targetQuery(queries);
  if (!top || top.position === null) return { ok: false, reason: "not_measured" };
  const position = roundPosition(top.position);
  if (!options.ignoreBand) {
    if (top.impressions < GROW_MIN_QUERY_IMPRESSIONS) return { ok: false, reason: "too_few_impressions", query: top };
    if (position < GROW_MIN_POSITION) return { ok: false, reason: "top_three", query: top };
    if (position > GROW_MAX_POSITION) return { ok: false, reason: "too_deep", query: top };
  }
  const expected = expectedCtr(position) as number;
  const ctr = top.clicks / top.impressions;
  const gap = expected - ctr;
  if (gap <= 0 && !options.ignoreBand) return { ok: false, reason: "earns_expected", query: top };
  const missedClicks = Math.max(0, Math.round(top.impressions * gap * 10) / 10);
  const weight = position > GROW_FAVOURED_MAX_POSITION ? GROW_DEEP_WEIGHT : 1;
  const otherQueries = queries
    .filter((q) => q.query !== top.query && q.impressions > 0)
    .sort((a, b) => b.impressions - a.impressions || a.query.localeCompare(b.query))
    .slice(0, 10);
  return {
    ok: true,
    opportunity: {
      query: top.query.trim(),
      impressions: top.impressions,
      clicks: top.clicks,
      ctr,
      position,
      expectedCtr: expected,
      missedClicks,
      score: Math.round(missedClicks * weight * 10) / 10,
      otherQueries,
    },
  };
}

export interface GrowArticleInput {
  articleId: string;
  publishedUrl: string | null;
  /** Folded into another article by the overlap fixes: never promoted again. */
  folded?: boolean;
  /** A refresh, growth or overlap fix job is queued or running for it. */
  busy?: boolean;
  /** Its last growth or push row (any status), or null. */
  lastGrowAt: string | null;
  /** Its document's last change (an archived version, going live, a refresh). */
  lastEditedAt: string | null;
  queries: readonly PageQuery[];
}

export interface GrowCandidate {
  articleId: string;
  opportunity: GrowOpportunity;
}

const DAY_MS = 86_400_000;
const QUIET_DAYS = 14;

/** Whether one article is an opportunity now, and how large. `ignoreBand`: a person asked for this article. */
export function growEligibility(
  input: GrowArticleInput,
  context: { now: Date; ignoreBand?: boolean }
): { ok: true; opportunity: GrowOpportunity } | { ok: false; reason: GrowExclusion } {
  if (!input.publishedUrl) return { ok: false, reason: "not_live" };
  if (input.folded) return { ok: false, reason: "folded" };
  if (input.busy) return { ok: false, reason: "busy" };
  const nowMs = context.now.getTime();
  if (input.lastGrowAt && nowMs - new Date(input.lastGrowAt).getTime() < GROW_COOLDOWN_DAYS * DAY_MS) {
    return { ok: false, reason: "grown_recently" };
  }
  if (input.lastEditedAt && nowMs - new Date(input.lastEditedAt).getTime() < QUIET_DAYS * DAY_MS) {
    return { ok: false, reason: "edited_recently" };
  }
  const found = growOpportunity(input.queries, { ignoreBand: context.ignoreBand });
  return found.ok ? found : { ok: false, reason: found.reason };
}

/**
 * Today's articles for one site: the opportunities, the largest score first
 * (then impressions, then the better position), at most what is left of
 * the day's cap. `waiting` counts every opportunity that passed the rules,
 * the ones over the cap included: what the Autopilot cadence reads.
 */
export function selectGrowCandidates(params: {
  articles: readonly GrowArticleInput[];
  now: Date;
  /** Articles already grown today on this site (a second run the same day adds nothing). */
  grownToday?: number;
  cap?: number;
}): { candidates: GrowCandidate[]; waiting: number; excluded: Array<{ articleId: string; reason: GrowExclusion }> } {
  const cap = Math.max(0, Math.min(params.cap ?? GROWS_PER_SITE_PER_DAY, GROWS_PER_SITE_PER_DAY) - (params.grownToday ?? 0));
  const eligible: GrowCandidate[] = [];
  const excluded: Array<{ articleId: string; reason: GrowExclusion }> = [];
  for (const article of params.articles) {
    const verdict = growEligibility(article, { now: params.now });
    if (verdict.ok) eligible.push({ articleId: article.articleId, opportunity: verdict.opportunity });
    else excluded.push({ articleId: article.articleId, reason: verdict.reason });
  }
  eligible.sort(
    (a, b) =>
      b.opportunity.score - a.opportunity.score ||
      b.opportunity.impressions - a.opportunity.impressions ||
      a.opportunity.position - b.opportunity.position ||
      a.articleId.localeCompare(b.articleId)
  );
  for (const late of eligible.slice(cap)) excluded.push({ articleId: late.articleId, reason: "over_daily_cap" });
  return { candidates: eligible.slice(0, cap), waiting: eligible.length, excluded };
}

/** One new article every this many days: 2 while `waiting` reaches the threshold, else 1 (daily). */
export function autopilotCadenceDays(waiting: number | null): number {
  return waiting !== null && waiting >= GROW_CADENCE_THRESHOLD ? GROW_SLOW_CADENCE_DAYS : 1;
}

// ── What an article needs ──────────────────────────────────────────────────

export type GrowAction = "title" | "answer" | "links" | "faq";
/** The order the actions are tried and recorded in. */
export const GROW_ACTIONS: readonly GrowAction[] = ["title", "answer", "links", "faq"];

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();
const fold = (text: string) => collapse(text).toLowerCase();

/** Whether a text says the search: verbatim (any case), or every content word of it (stemmed). */
export function saysQuery(text: string | null | undefined, query: string): boolean {
  if (!text) return false;
  if (fold(text).includes(fold(query))) return true;
  const wanted = keywordTokens(query);
  if (wanted.length === 0) return false;
  const have = new Set(keywordTokens(text));
  return wanted.every((token) => have.has(token));
}

/** Whether a text covers at least half of the search's content words (stemmed). */
export function coversQuery(text: string | null | undefined, query: string): boolean {
  if (!text) return false;
  const wanted = keywordTokens(query);
  if (wanted.length === 0) return false;
  const have = new Set(keywordTokens(text));
  return wanted.filter((token) => have.has(token)).length * 2 >= wanted.length;
}

export interface GrowPlanInput {
  query: string;
  ctr: number;
  expectedCtr: number;
  /** The headline (H1). */
  title: string;
  /** The search title; null when the headline is used. */
  metaTitle: string | null;
  /** The answer under the headline (the short version's text), null when the article has none. */
  opening: string | null;
  /** The article's section headings, to leave out a search a section already answers. */
  headings: readonly string[];
  otherQueries: readonly PageQuery[];
}

export interface GrowPlan {
  actions: GrowAction[];
  /** Why each action is or is not needed, in words. */
  why: Partial<Record<GrowAction, string>>;
  /** The searches a FAQ question is asked from. */
  faqQueries: string[];
}

/**
 * What the article needs, only what is needed, in order:
 *
 * - **title** when the headline or the search title does not say the
 *   search, or the click-through rate is under half what its position
 *   should earn;
 * - **answer** when the opening (the short version) does not answer the
 *   search: it does not cover half of its words, or there is none;
 * - **links** always: pages of the site that do not link to it yet (none is
 *   a normal outcome);
 * - **faq** when the page's other searches (at least
 *   `GROW_FAQ_MIN_IMPRESSIONS` impressions, not the main one, not one a
 *   heading already covers) give at least one question; at most
 *   `GROW_FAQ_MAX`.
 */
export function planGrowActions(input: GrowPlanInput): GrowPlan {
  const why: GrowPlan["why"] = {};
  const actions: GrowAction[] = [];
  const titleSays = saysQuery(input.title, input.query) && saysQuery(input.metaTitle ?? input.title, input.query);
  const lowCtr = input.ctr * 2 < input.expectedCtr;
  if (!titleSays || lowCtr) {
    actions.push("title");
    why.title = !titleSays ? "the title does not say the search" : "the click-through rate is under half what its position should earn";
  }
  if (!coversQuery(input.opening, input.query)) {
    actions.push("answer");
    why.answer = input.opening ? "the opening does not answer the search" : "the article has no short answer under its headline";
  }
  actions.push("links");
  const headingTokens = input.headings.map((h) => keywordTokens(h));
  const mainTokens = keywordTokens(input.query);
  const faqQueries: string[] = [];
  for (const q of input.otherQueries) {
    if (faqQueries.length >= GROW_FAQ_MAX) break;
    if (q.impressions < GROW_FAQ_MIN_IMPRESSIONS) continue;
    const tokens = keywordTokens(q.query);
    if (tokens.length < 2) continue;
    if (wordSimilarity(tokens, mainTokens).same) continue;
    if (headingTokens.some((h) => wordSimilarity(tokens, h).jaccard >= 0.6)) continue;
    if (faqQueries.some((taken) => wordSimilarity(tokens, keywordTokens(taken)).jaccard >= 0.6)) continue;
    faqQueries.push(q.query);
  }
  if (faqQueries.length > 0) {
    actions.push("faq");
    why.faq = `${faqQueries.length} other ${faqQueries.length === 1 ? "search shows" : "searches show"} this page`;
  }
  return { actions, why, faqQueries };
}

// ── Checks on what the model proposed ──────────────────────────────────────

/** Figures a text states (digits only). */
function figures(text: string): string[] {
  return [...text.matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => m[0]);
}

/** A year (19xx, 20xx) the text states that the article does not: a dated promise the content cannot keep. */
function newYear(text: string, articleText: string): string | null {
  const known = new Set(figures(articleText));
  return figures(text).find((f) => /^(?:19|20)\d\d$/.test(f) && !known.has(f)) ?? null;
}

const withYearRule = (check: MetaCheck, kind: string, articleText: string): MetaCheck => {
  if (!check.ok) return check;
  const year = newYear(check.text, articleText);
  return year ? { ok: false, reason: `the ${kind} names a year the article does not (${year})` } : check;
};

/** The search title: 20 to 60 characters, the search first, the push rules (no clickbait, no figure the article lacks), and no year the article does not state. */
export function checkSearchTitle(proposed: string | null | undefined, context: { mainQuery: string; articleText: string; current: string | null }): MetaCheck {
  const check = checkMetaTitle(proposed, context);
  if (!check.ok) return check;
  if (!fold(check.text).startsWith(fold(context.mainQuery))) return { ok: false, reason: "the search title does not open with the search" };
  return withYearRule(check, "search title", context.articleText);
}

/** The headline (H1): the overlap retarget's rules, and no year the article does not state. */
export function checkGrowHeadline(proposed: string | null | undefined, context: { mainQuery: string; articleText: string; current: string | null }): MetaCheck {
  return withYearRule(checkHeadline(proposed, context), "headline", context.articleText);
}

/** The description: 70 to 155 characters, the search in it, and no year the article does not state. */
export function checkGrowDescription(proposed: string | null | undefined, context: { mainQuery: string; articleText: string; current: string | null }): MetaCheck {
  return withYearRule(checkMetaDescription(proposed, context), "description", context.articleText);
}

const CLICKBAIT = /\b(?:shocking|you won'?t believe|secret|insane|mind[- ]blowing|jaw[- ]dropping|guaranteed|miracle)\b/i;

function sentenceCount(text: string): number {
  return text.split(/(?<=[.?!])\s+/).filter((s) => s.trim().length > 0).length;
}

/**
 * Share of a text's content words (stemmed) the article also writes: what
 * "taken from the article" means in code. A sentence that brings words the
 * article never uses is bringing something else.
 */
export function groundedShare(text: string, articleText: string): number {
  const tokens = keywordTokens(text);
  if (tokens.length === 0) return 0;
  const known = new Set(keywordTokens(articleText));
  return tokens.filter((t) => known.has(t)).length / tokens.length;
}

/** Under this share of its words found in the article, an added text is not "from the article". */
export const MIN_GROUNDED_SHARE = 0.75;
export const ANSWER_MAX_WORDS = 70;
export const FAQ_ANSWER_MAX_WORDS = 60;

function plainTextIssue(text: string): string | null {
  if (/[<>]/.test(text)) return "holds markup";
  if (/https?:\/\/|www\./i.test(text)) return "holds an address";
  if (CLICKBAIT.test(text) || text.includes("!")) return "reads as clickbait";
  return null;
}

function factsIssue(text: string, articleText: string): string | null {
  const known = new Set(figures(articleText));
  const invented = figures(text).find((f) => !known.has(f));
  if (invented) return `states a figure the article does not (${invented})`;
  if (groundedShare(text, articleText) < MIN_GROUNDED_SHARE) return "uses words the article does not: not taken from it";
  return null;
}

/**
 * The answer under the headline: 2 or 3 plain sentences, at most
 * `ANSWER_MAX_WORDS` words, half the search's words in it, every figure the
 * article's, and its words the article's (`MIN_GROUNDED_SHARE`).
 */
export function checkAnswer(proposed: string | null | undefined, context: { mainQuery: string; articleText: string; current: string | null }): MetaCheck {
  const text = collapse(proposed ?? "");
  if (!text) return { ok: false, reason: "no answer proposed: the article does not answer the search in its own words" };
  const plain = plainTextIssue(text);
  if (plain) return { ok: false, reason: `the answer ${plain}` };
  if (!/[.?!]$/.test(text)) return { ok: false, reason: "the answer is not whole sentences" };
  const sentences = sentenceCount(text);
  if (sentences < 2 || sentences > 3) return { ok: false, reason: "the answer is not 2 or 3 sentences" };
  if (text.split(" ").length > ANSWER_MAX_WORDS) return { ok: false, reason: `the answer is longer than ${ANSWER_MAX_WORDS} words` };
  if (!coversQuery(text, context.mainQuery)) return { ok: false, reason: "the answer does not answer the search" };
  const facts = factsIssue(text, context.articleText);
  if (facts) return { ok: false, reason: `the answer ${facts}` };
  if (context.current && fold(context.current) === fold(text)) return { ok: false, reason: "the answer is unchanged" };
  return { ok: true, text };
}

/** One FAQ entry: a question that is the search asked plainly, and 1 to 3 sentences answered from the article. */
export function checkFaqItem(
  proposed: { question: string | null | undefined; answer: string | null | undefined },
  context: { query: string; articleText: string }
): { ok: true; question: string; answer: string } | { ok: false; reason: string } {
  const question = collapse(proposed.question ?? "");
  const answer = collapse(proposed.answer ?? "");
  if (!question) return { ok: false, reason: "no question" };
  if (!answer) return { ok: false, reason: "the article does not answer it" };
  const qIssue = plainTextIssue(question);
  if (qIssue) return { ok: false, reason: `the question ${qIssue}` };
  if (!question.endsWith("?")) return { ok: false, reason: "the question is not a question" };
  const words = question.split(" ").length;
  if (words < 3 || words > 20) return { ok: false, reason: "the question is not 3 to 20 words" };
  if (!coversQuery(question, context.query)) return { ok: false, reason: "the question is not the search" };
  const aIssue = plainTextIssue(answer);
  if (aIssue) return { ok: false, reason: `the answer ${aIssue}` };
  if (!/[.?!]$/.test(answer)) return { ok: false, reason: "the answer is not whole sentences" };
  if (sentenceCount(answer) > 3) return { ok: false, reason: "the answer is longer than 3 sentences" };
  if (answer.split(" ").length > FAQ_ANSWER_MAX_WORDS) return { ok: false, reason: `the answer is longer than ${FAQ_ANSWER_MAX_WORDS} words` };
  const facts = factsIssue(answer, context.articleText);
  if (facts) return { ok: false, reason: `the answer ${facts}` };
  return { ok: true, question, answer };
}

// ── The outcome ────────────────────────────────────────────────────────────

export interface OutcomeWindow {
  start: string;
  end: string;
  days: number;
  /** Impression-weighted; null with no impression. */
  position: number | null;
  impressions: number;
  clicks: number;
}

export interface GrowOutcome {
  /** The page over the 21 days after the change went live (content_metrics). */
  page: OutcomeWindow & { ctr: number | null };
  /** The main search over Search Console's newest 7 days, when they all fall after the change; null otherwise (not measured, never guessed). */
  query: { start: string; end: string; impressions: number; clicks: number; ctr: number | null; position: number | null } | null;
  measuredAt: string;
}

/** clicks / impressions, null with no impression (never 0). */
export const ctrOf = (clicks: number, impressions: number): number | null => (impressions > 0 ? clicks / impressions : null);

/** "1.2%", "0%": a click-through rate as a person reads it; null stays "not measured". */
export function formatCtr(ctr: number | null): string {
  if (ctr === null) return "not measured";
  const percent = ctr * 100;
  if (percent === 0) return "0%";
  return `${percent >= 10 ? Math.round(percent) : Math.round(percent * 10) / 10}%`;
}

export interface GrowSummaryInput {
  status: string;
  createdAt: string;
  appliedAt: string | null;
  /** The main search's numbers when it was chosen. */
  before: { ctr: number | null; position: number | null };
  outcome: GrowOutcome | null;
}

/**
 * The line Growth prints for a grown article:
 * "Improved Dec 6: outcome on Dec 27", "Improved Dec 6: CTR 0% → 2.1%,
 * position 7 → 6", "Improved Dec 6: no impressions since",
 * "Proposed Dec 6: not applied yet". Whole places; never an invented number.
 * Null for a growth that changed nothing (skipped, failed, dismissed).
 */
export function growLine(grow: GrowSummaryInput, now: Date = new Date()): string | null {
  if (grow.status === "proposed") return `Proposed ${formatDay(dayOf(grow.createdAt), { now })}: not applied yet`;
  if (grow.status !== "applied" || !grow.appliedAt) return null;
  const applied = dayOf(grow.appliedAt);
  const head = `Improved ${formatDay(applied, { now })}`;
  if (!grow.outcome) {
    const due = new Date(new Date(`${applied}T00:00:00Z`).getTime() + GROW_OUTCOME_DAYS * DAY_MS).toISOString().slice(0, 10);
    return `${head}: outcome on ${formatDay(due, { now })}`;
  }
  const after = grow.outcome.query ?? { ctr: grow.outcome.page.ctr, position: grow.outcome.page.position, impressions: grow.outcome.page.impressions };
  if (after.impressions === 0 || after.ctr === null) return `${head}: no impressions since`;
  const parts = [`CTR ${formatCtr(grow.before.ctr)} → ${formatCtr(after.ctr)}`];
  if (grow.before.position !== null && after.position !== null) {
    const before = Math.round(grow.before.position);
    const current = Math.round(after.position);
    parts.push(before === current ? `position ${current}, unchanged` : `position ${before} → ${current}`);
  }
  return `${head}: ${parts.join(", ")}`;
}
