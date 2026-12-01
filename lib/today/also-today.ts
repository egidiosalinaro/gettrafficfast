import { articlePath } from "@/lib/content-paths";
import { linkFinding, stoppedLine, type LinkSearchOutcome } from "@/lib/placements/reply-link";
import type { TodayReply } from "@/lib/placements/today";
import { FACT_PARAM, factAnchor, quoteShort, type StaleFact } from "@/lib/voice/staleness";

/**
 * "Also today" on the Today screen (2026-11-14): what needs a person's
 * gesture today besides the replies, each with the action that resolves it.
 * Pure: the reads are in ./read.ts, the cards in components/today/.
 *
 * No held or failed article is listed (2026-12-01, the owner's rule: a failed check is
 * resolved by the software, so no article waits for a person). An article
 * whose checks fail is repaired or skipped by its production job
 * (docs/CONTENT_PIPELINE.md, "When a check still fails"); a held or failed
 * row from before stays on the Content board, never here.
 *
 * The kinds, and nothing else:
 *
 * - **A fact of About you old enough to ask about** (`staleFacts`,
 *   lib/voice/staleness.ts): "Still true" (`confirm_about_you_fact`), "What
 *   changed?" in the person's words (`update_about_you_fact`, one model
 *   call), or Settings → Voice.
 * - **A posted reply whose link GTF stopped looking for** on X
 *   (`linkFinding` "stopped"): paste its link (`set_reply_link`). Only the
 *   last 7 days, X's own search window: older replies are under Posted,
 *   marked "No link", like every reply GTF never looked for.
 *
 * - **A push to apply** (Push page 3, docs/LIFECYCLE.md): a proposal the
 *   site could not take as an update, links to add and a new title.
 *   Opens the article, where the proposal is spelled out; "I added it" or
 *   "Dismiss" (`resolve_article_push`).
 *
 * When there is none, the list is empty and the screen shows no section.
 */

export type AlsoTodayItem =
  | {
      kind: "fact_stale";
      id: string;
      /** The sentence of About you, exactly: what `confirm_about_you_fact` takes. */
      sentence: string;
      /** The sentence short enough for one line on a phone. */
      quote: string;
      dateLabel: string;
      /** The day it was last confirmed as still true (`confirmedFacts`); null when never. */
      confirmedOn: string | null;
      /** "34 days ago", "last month": since the later of its date and `confirmedOn`. */
      age: string;
      href: string;
      tools: string[];
    }
  | {
      kind: "reply_link";
      id: string;
      targetId: string;
      surface: string;
      /** The post that was answered. */
      url: string;
      author: string | null;
      community: string | null;
      /** The first line of the reply, when one is on record. */
      text: string | null;
      publishedAt: string;
      /** How GTF's last search ended. */
      outcome: LinkSearchOutcome | null;
      /** Why GTF stopped, in a sentence (`stoppedLine`). */
      line: string;
      href: string;
      tools: string[];
    }
  | {
      kind: "article_push";
      id: string;
      pushId: string;
      articleId: string;
      /** The article's headline. */
      title: string;
      mainQuery: string;
      /** Links proposed for the person to add. */
      links: number;
      /** Whether a new meta title or description is proposed. */
      newTitle: boolean;
      href: string;
      tools: string[];
    };

export type AlsoTodayKind = AlsoTodayItem["kind"];

/** A proposal of Push page 3, as read for Today. */
export interface PushProposal {
  id: string;
  articleId: string;
  title: string;
  mainQuery: string;
  proposedLinks: number;
  newTitle: boolean;
}

/**
 * Where an article's actions live: the calendar in Content, with this
 * article's modal open, today's article or any other.
 */
export function articleModalHref(articleId: string): string {
  return articlePath(articleId);
}

export function pushItems(proposals: readonly PushProposal[]): AlsoTodayItem[] {
  return proposals
    .filter((p) => p.proposedLinks > 0 || p.newTitle)
    .map((p) => ({
      kind: "article_push" as const,
      id: `push:${p.id}`,
      pushId: p.id,
      articleId: p.articleId,
      title: p.title.trim() || "Untitled",
      mainQuery: p.mainQuery,
      links: p.proposedLinks,
      newTitle: p.newTitle,
      href: articleModalHref(p.articleId),
      tools: ["resolve_article_push"],
    }));
}

/** Where About you is edited. */
export const VOICE_HREF = "/settings/voice";

/** Where this sentence of About you is edited: Settings → Voice opens with it selected in the box (`factRange`). */
export function factEditHref(sentence: string): string {
  return `${VOICE_HREF}?${FACT_PARAM}=${factAnchor(sentence)}`;
}
/** Where a posted reply's link is pasted. */
export const POSTED_HREF = "/today?view=posted";

export function factItems(stale: readonly StaleFact[]): AlsoTodayItem[] {
  return stale.map((fact) => ({
    kind: "fact_stale" as const,
    id: `fact:${factAnchor(fact.sentence)}`,
    sentence: fact.sentence,
    quote: quoteShort(fact.sentence),
    dateLabel: fact.dateLabel,
    confirmedOn: fact.confirmedOn,
    age: fact.age,
    href: factEditHref(fact.sentence),
    tools: ["confirm_about_you_fact", "update_about_you_fact", "update_voice_settings"],
  }));
}

/**
 * Posted replies whose link GTF looked for on X and stopped: the rows are
 * read with their searches (`loadTodayReplies`), and only "stopped" is
 * kept. A reply GTF is still looking for, or never looks for, is not here.
 */
export function replyLinkItems(replies: readonly TodayReply[], now: number): AlsoTodayItem[] {
  const out: AlsoTodayItem[] = [];
  for (const reply of replies) {
    if ((reply.publishedUrl ?? "").trim() || !("linkSearch" in reply)) continue;
    const finding = linkFinding(
      {
        surface: reply.surface,
        status: "published_manually",
        url: reply.url,
        publishedUrl: reply.publishedUrl,
        publishedAt: reply.publishedAt,
        removedAt: null,
        linkSearch: reply.linkSearch,
      },
      // "stopped" does not depend on the switch: it is read before it.
      { finderOn: false, now }
    );
    if (finding?.state !== "stopped") continue;
    out.push({
      kind: "reply_link",
      id: `reply:${reply.id}`,
      targetId: reply.id,
      surface: reply.surface,
      url: reply.url,
      author: reply.author,
      community: reply.community,
      text: reply.text,
      publishedAt: reply.publishedAt,
      outcome: finding.outcome,
      line: stoppedLine(finding.outcome),
      href: POSTED_HREF,
      tools: ["set_reply_link"],
    });
  }
  return out;
}

/** The section, in the order the screen shows it: pushes to apply, then links to paste, then facts. */
export function alsoTodayItems(input: {
  replies: readonly TodayReply[];
  staleFacts: readonly StaleFact[];
  now: number;
  pushes?: readonly PushProposal[];
}): AlsoTodayItem[] {
  return [
    ...pushItems(input.pushes ?? []),
    ...replyLinkItems(input.replies, input.now),
    ...factItems(input.staleFacts),
  ];
}
