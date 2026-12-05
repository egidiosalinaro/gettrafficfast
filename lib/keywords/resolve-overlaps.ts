import type { SupabaseClient } from "@supabase/supabase-js";
import { duplicateIndex, type DuplicateEntry } from "./duplicates";
import { MERGED_KEYWORD_STATUS, type SiteTopics, type TopicArticle, type TopicKeyword } from "./overlap";

/**
 * Overlapping topics, resolved by the product rather than handed to the
 * person (2026-12-01). Until then the Content screen said "N groups of
 * topics overlap" and the topics view listed each group with "what to do
 * with the others is your call". Nobody should have to make that call:
 * which of two near-duplicates to write is decided by the same rule
 * everywhere, so Autopilot applies it on every run.
 *
 * One topic of each group is kept, the most advanced one: a published
 * article, then one being written or written, then the earliest on the
 * calendar, then the best-scored topic in the pool. Every other member is
 * folded into it when that touches no written work:
 *
 *  - a topic with no article leaves the pool: its status becomes "merged".
 *    The row stays, so the top-up and the questions never bring the phrase
 *    back (they check every keyword the site has);
 *  - a topic scheduled after today and not written yet is taken off the
 *    calendar and merged the same way. Nothing was written or spent for it,
 *    and the day it held is filled by the next topic.
 *
 * Never touched: an article published, being written, written, held or
 * failed. Unpublishing or redirecting a live page changes the customer's
 * site, and a written draft is work already paid for; those stay as they
 * are, and are only kept from gaining another near-duplicate (scheduling
 * refuses one, lib/keywords/overlap.ts). Today's article is not touched
 * either: the generation cron may already hold it.
 *
 * The plan is pure (`planOverlapResolution`); `applyOverlapResolution`
 * writes it, scoped to the site. Free: no model, no provider. Idempotent: a
 * second run finds the merged topics out of the pool and nothing to do.
 */

/** At most this many queued articles are taken off the calendar in one run. */
export const MAX_UNSCHEDULED_PER_RUN = 7;
/** At most this many pool topics are merged in one run. */
export const MAX_MERGED_PER_RUN = 200;

export interface UnscheduleItem {
  articleId: string;
  keywordId: string;
  scheduledDate: string;
}

export interface OverlapResolutionPlan {
  /** Pool topics (no article) to merge into the topic kept. */
  merge: string[];
  /** Queued articles after today to take off the calendar, their topic merged. */
  unschedule: UnscheduleItem[];
}

const PUBLISHED = 0;
const IN_PROGRESS = 1;
const QUEUED = 2;
const POOL = 3;

function articleOf(keyword: TopicKeyword, byId: Map<string, TopicArticle>, byKeyword: Map<string, TopicArticle>): TopicArticle | null {
  if (keyword.articleId) return byId.get(keyword.articleId) ?? null;
  return byKeyword.get(keyword.id) ?? null;
}

function stage(keyword: TopicKeyword, article: TopicArticle | null): number {
  if (!article) return keyword.articleId ? IN_PROGRESS : POOL;
  if (article.status === "published" || article.publishedUrl) return PUBLISHED;
  if (article.status === "queued") return QUEUED;
  return IN_PROGRESS;
}

/**
 * What to merge and what to take off the calendar, from the site's topics.
 * `scores` ranks pool topics (higher is better; Autopilot's `keywordScore`);
 * a topic without one ranks after those with one, in the order given.
 * `today` is the UTC day (YYYY-MM-DD): only days after it are freed.
 */
export function planOverlapResolution(input: {
  topics: SiteTopics;
  scores?: ReadonlyMap<string, number>;
  today: string;
}): OverlapResolutionPlan {
  const { topics, today } = input;
  const scores = input.scores ?? new Map<string, number>();
  const byId = new Map(topics.articles.map((a) => [a.id, a]));
  const byKeyword = new Map(topics.articles.filter((a) => a.keywordId).map((a) => [a.keywordId as string, a]));

  const ranked = topics.keywords
    .filter((k) => k.status !== MERGED_KEYWORD_STATUS)
    .map((keyword, order) => {
      const article = articleOf(keyword, byId, byKeyword);
      return { keyword, article, stage: stage(keyword, article), order };
    })
    .sort((a, b) => {
      if (a.stage !== b.stage) return a.stage - b.stage;
      if (a.stage === QUEUED) {
        const byDate = (a.article?.scheduledDate ?? "").localeCompare(b.article?.scheduledDate ?? "");
        if (byDate !== 0) return byDate;
      }
      if (a.stage === POOL) {
        const sa = scores.get(a.keyword.id);
        const sb = scores.get(b.keyword.id);
        if (sa === undefined && sb !== undefined) return 1;
        if (sb === undefined && sa !== undefined) return -1;
        if (sa !== undefined && sb !== undefined && sa !== sb) return sb - sa;
      }
      return a.order - b.order;
    });

  // Published titles cover a topic too, as they do when scheduling.
  const index = duplicateIndex(
    topics.articles
      .filter((a) => a.status === "published" && a.title)
      .map((a): DuplicateEntry => ({ id: `article:${a.id}`, text: a.title as string, kind: "title" }))
  );
  const merge: string[] = [];
  const unschedule: UnscheduleItem[] = [];

  for (const { keyword, article, stage: at } of ranked) {
    const entry: DuplicateEntry = { id: `keyword:${keyword.id}`, text: keyword.keyword, serpUrls: keyword.serpUrls };
    const match = index.find(entry);
    // Its own article's title is not another topic.
    const overlaps = match !== null && !(article && match.entry.id === `article:${article.id}`);
    if (!overlaps) {
      index.add(entry);
      continue;
    }
    if (at === POOL && merge.length < MAX_MERGED_PER_RUN) {
      merge.push(keyword.id);
      continue;
    }
    const day = article?.scheduledDate?.slice(0, 10) ?? null;
    if (at === QUEUED && article && day && day > today && unschedule.length < MAX_UNSCHEDULED_PER_RUN) {
      unschedule.push({ articleId: article.id, keywordId: keyword.id, scheduledDate: day });
      continue;
    }
    // Written work, today's article, or past a cap: it stays, and stays known.
    index.add(entry);
  }
  return { merge, unschedule };
}

/** The site's topics as they are once `applied` is written, without reading them again. Pure. */
export function topicsAfterResolution(topics: SiteTopics, applied: Pick<OverlapResolutionApplied, "merged" | "unscheduled">): SiteTopics {
  const merged = new Set([...applied.merged, ...applied.unscheduled.map((u) => u.keywordId)]);
  const removed = new Set(applied.unscheduled.map((u) => u.articleId));
  if (merged.size === 0 && removed.size === 0) return topics;
  return {
    keywords: topics.keywords.map((k) =>
      merged.has(k.id) ? { ...k, status: MERGED_KEYWORD_STATUS, articleId: removed.has(k.articleId ?? "") ? null : k.articleId } : k
    ),
    articles: topics.articles.filter((a) => !removed.has(a.id)),
  };
}

export interface OverlapResolutionApplied {
  merged: string[];
  unscheduled: UnscheduleItem[];
  /** Writes that failed, in words, for the caller's log. */
  errors: string[];
}

/**
 * Writes the plan for one site. Every write is scoped to `businessId` and
 * re-checks the state it plans on (no article; still queued, still after
 * today), so a row that moved since the read is left alone.
 */
export async function applyOverlapResolution(input: {
  supabase: SupabaseClient;
  businessId: string;
  plan: OverlapResolutionPlan;
  today: string;
}): Promise<OverlapResolutionApplied> {
  const { supabase, businessId, plan, today } = input;
  const applied: OverlapResolutionApplied = { merged: [], unscheduled: [], errors: [] };

  if (plan.merge.length > 0) {
    const { data, error } = await supabase
      .from("keywords")
      .update({ status: MERGED_KEYWORD_STATUS })
      .eq("business_id", businessId)
      .is("article_id", null)
      .in("id", plan.merge)
      .select("id");
    if (error) applied.errors.push(`overlapping topics not merged (${error.message})`);
    else applied.merged.push(...((data ?? []) as Array<{ id: unknown }>).map((row) => String(row.id)));
  }

  for (const item of plan.unschedule) {
    const { count, error } = await supabase
      .from("articles")
      .delete({ count: "exact" })
      .eq("id", item.articleId)
      .eq("business_id", businessId)
      .eq("status", "queued")
      .gt("scheduled_date", today);
    if (error) {
      applied.errors.push(`overlapping article not taken off the calendar (${error.message})`);
      continue;
    }
    if (!count) continue;
    const { error: keywordError } = await supabase
      .from("keywords")
      .update({ status: MERGED_KEYWORD_STATUS, article_id: null })
      .eq("id", item.keywordId)
      .eq("business_id", businessId);
    if (keywordError) applied.errors.push(`overlapping topic not merged (${keywordError.message})`);
    applied.unscheduled.push(item);
  }
  return applied;
}

/**
 * Takes one queued article off the calendar because its topic overlaps one
 * the site published, is writing or wrote first (`articleTopicRefusal`), and
 * folds its keyword into the topic kept. The generation run asks this for a
 * due article before it pays to write it. True when the article was removed.
 */
export async function unscheduleOverlapping(input: {
  supabase: SupabaseClient;
  businessId: string;
  articleId: string;
  keywordId: string;
}): Promise<boolean> {
  const { supabase, businessId, articleId, keywordId } = input;
  const { count, error } = await supabase
    .from("articles")
    .delete({ count: "exact" })
    .eq("id", articleId)
    .eq("business_id", businessId)
    .eq("status", "queued");
  if (error || !count) return false;
  await supabase
    .from("keywords")
    .update({ status: MERGED_KEYWORD_STATUS, article_id: null })
    .eq("id", keywordId)
    .eq("business_id", businessId);
  return true;
}
