/**
 * The site's own X posts (docs/X_POSTS.md): the four kinds and the order a
 * day takes them in. Pure: no I/O.
 *
 * - `article`: an article published in the last few days and not announced
 *   yet; the post gives its main answer in a sentence or two, plus its link.
 * - `fact`: one concrete, true point from the site's published articles or
 *   Facts for articles; no link.
 * - `question`: a question people ask in the niche (the site's question
 *   ideas, from the threads discovery found), answered in the site's voice;
 *   no link.
 * - `lesson`: the idea of one of the site's replies on X that did well (its
 *   views and likes), as a post of its own; never quoting or naming the
 *   person it answered.
 *
 * The kinds rotate so consecutive days differ: a day starts from the kind
 * after the one before. A new article goes first whenever there is one and
 * the day before was not an announcement, because it is only news for a few
 * days. A kind with no material passes to the next. The kind of the day
 * before is the last resort, so a site with one kind of material still gets
 * its post; two drafts of the same day never share a kind.
 */

/** The table of the drafts (migration 20261205100000). */
export const X_POST_DRAFTS_TABLE = "x_post_drafts";

export const X_POST_KINDS = ["article", "fact", "question", "lesson"] as const;
export type XPostKind = (typeof X_POST_KINDS)[number];

/** The kinds as the card and the docs name them. */
export const X_POST_KIND_LABELS: Record<XPostKind, string> = {
  article: "New article",
  fact: "A point from your articles",
  question: "A question people ask",
  lesson: "From a reply that did well",
};

/** How long a draft waits for Post on X, Edit or Skip before it expires. */
export const X_POST_DRAFT_TTL_MS = 48 * 60 * 60 * 1000;

/** An article is news, and announced, for this many days after its publication day. */
export const X_POST_ARTICLE_WINDOW_DAYS = 3;

/** A source (an article, a fact, a question, a reply) used by a draft is not used again for this many days. */
export const X_POST_SOURCE_REUSE_DAYS = 30;

/**
 * The kinds a draft may take, best first. `previous` is the kind of the
 * site's last draft before today; `usedToday` the kinds of today's drafts
 * so far; `available` the kinds that have material today.
 */
export function kindOrder(input: {
  previous: XPostKind | null;
  usedToday: ReadonlySet<XPostKind>;
  available: ReadonlySet<XPostKind>;
}): XPostKind[] {
  const { previous, usedToday, available } = input;
  const start = previous ? (X_POST_KINDS.indexOf(previous) + 1) % X_POST_KINDS.length : 0;
  const cycle = X_POST_KINDS.map((_, i) => X_POST_KINDS[(start + i) % X_POST_KINDS.length]);
  const open = (kind: XPostKind) => available.has(kind) && !usedToday.has(kind);
  const order: XPostKind[] = [];
  if (open("article") && previous !== "article") order.push("article");
  for (const kind of cycle) {
    if (kind === previous || order.includes(kind) || !open(kind)) continue;
    order.push(kind);
  }
  // The kind of the day before, last: a post like yesterday's beats no post.
  if (previous && open(previous) && !order.includes(previous)) order.push(previous);
  return order;
}

/** The UTC day of a moment, "2026-12-05". */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}
