import { createHash } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parse } from "node-html-parser";
import { clampText, collapseWhitespace } from "@/lib/content/text";
import { loadQuestionIdeas } from "@/lib/keywords/read";
import type { QuestionIdea } from "@/lib/keywords/questions";
import { loadReplyMetrics } from "@/lib/placements/reply-metrics-read";
import type { XPostSource } from "./gate";
import { X_POST_ARTICLE_WINDOW_DAYS, X_POST_KINDS, X_POST_SOURCE_REUSE_DAYS, type XPostKind } from "./kinds";

/**
 * The material a day's post of the site's own is made from
 * (docs/X_POSTS.md, "What a post is made from"): the site's own rows, read
 * once per job, nothing fetched from outside and no model asked. The
 * builders are pure; `loadXPostMaterial` reads.
 *
 * - article: published (status published, with its link), scheduled in the
 *   last X_POST_ARTICLE_WINDOW_DAYS days, never drafted as a post before.
 * - fact: a sentence of Facts for articles, or one published article's
 *   opening, rotated by day among those not used in 30 days.
 * - question: the site's question ideas (the questions in the threads
 *   discovery found, lib/keywords/questions.ts), the first not used in 30
 *   days, with up to two of the site's articles that share its words.
 * - lesson: a reply posted on X in the last 30 days whose newest numbers
 *   reach LESSON_MIN_LIKES likes or LESSON_MIN_VIEWS views, best first, not
 *   used in 30 days. Only the reply's own words are handed over, @handles
 *   removed: never the post it answered, never its author.
 */

export interface XPostMaterial {
  kind: XPostKind;
  /** What the draft records so the same source is not used again soon. */
  sourceKey: string;
  sources: XPostSource[];
  /** The article's link, for an announcement. */
  linkUrl: string | null;
}

export interface ArticleRow {
  id: string;
  title: string;
  excerpt: string;
  bodyText: string;
  publishedUrl: string;
  scheduledDate: string | null;
}

export interface PostedReplyRow {
  id: string;
  text: string;
  likes: number | null;
  views: number | null;
}

/** A reply did well with at least this many likes… */
export const LESSON_MIN_LIKES = 3;
/** …or this many views, in its newest snapshot. */
export const LESSON_MIN_VIEWS = 300;
/** Characters of an article's text handed to the writer. */
const ARTICLE_TEXT_CHARS = 1_800;
/** Published articles read for material. */
const ARTICLES_READ = 30;

export function shortHash(text: string): string {
  return createHash("sha1").update(text.trim().toLowerCase()).digest("hex").slice(0, 12);
}

export function articleKey(id: string): string {
  return `article:${id}`;
}

/** The visible text of an article's body. */
export function articleText(html: string): string {
  if (!html) return "";
  try {
    return collapseWhitespace(parse(html, { comment: false }).text);
  } catch {
    return collapseWhitespace(html.replace(/<[^>]*>/g, " "));
  }
}

/** The sentences of Facts for articles, one per line or per full stop. */
export function factSentences(articleFacts: string): string[] {
  return articleFacts
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim().replace(/^[-*•]\s*/, ""))
    .filter((s) => s.length >= 12);
}

function articleSource(id: string, article: ArticleRow): XPostSource {
  const text = [article.excerpt, clampText(article.bodyText, ARTICLE_TEXT_CHARS)].filter(Boolean).join("\n\n");
  return { id, type: "article", label: article.title, text: clampText(text, 4000), url: article.publishedUrl };
}

/** Days since the epoch, so the rotation turns once a day. */
function dayNumber(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
}

export function articleMaterial(articles: readonly ArticleRow[], usedKeys: ReadonlySet<string>, day: string): XPostMaterial | null {
  const since = new Date(Date.parse(`${day}T00:00:00Z`) - X_POST_ARTICLE_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const fresh = articles
    .filter((a) => a.scheduledDate && a.scheduledDate >= since && a.scheduledDate <= day && !usedKeys.has(articleKey(a.id)))
    .sort((a, b) => (b.scheduledDate ?? "").localeCompare(a.scheduledDate ?? ""));
  const article = fresh[0];
  if (!article) return null;
  return { kind: "article", sourceKey: articleKey(article.id), sources: [articleSource("s1", article)], linkUrl: article.publishedUrl };
}

export function factMaterial(
  input: { articleFacts: string; articles: readonly ArticleRow[] },
  usedKeys: ReadonlySet<string>,
  day: string
): XPostMaterial | null {
  const candidates: Array<{ key: string; source: XPostSource }> = [
    ...factSentences(input.articleFacts).map((sentence) => ({
      key: `fact:facts:${shortHash(sentence)}`,
      source: { id: "s1", type: "article_facts" as const, label: "Facts for articles", text: sentence, url: null },
    })),
    ...input.articles
      .filter((a) => a.bodyText || a.excerpt)
      .map((a) => ({ key: `fact:article:${a.id}`, source: articleSource("s1", a) })),
  ].filter((c) => !usedKeys.has(c.key));
  if (candidates.length === 0) return null;
  const pick = candidates[dayNumber(day) % candidates.length];
  return { kind: "fact", sourceKey: pick.key, sources: [pick.source], linkUrl: null };
}

const STOP = new Set(["the", "and", "for", "how", "what", "why", "you", "your", "with", "does", "can", "are", "is", "do", "to", "of", "in", "on", "a", "an", "it", "my", "i"]);

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2 && !STOP.has(w))
  );
}

export function questionMaterial(
  input: { questions: readonly QuestionIdea[]; articles: readonly ArticleRow[]; articleFacts: string },
  usedKeys: ReadonlySet<string>
): XPostMaterial | null {
  const idea = input.questions.find((q) => !usedKeys.has(`question:${shortHash(q.question)}`));
  if (!idea) return null;
  const asked = words(idea.question);
  const related = input.articles
    .map((a) => ({ a, overlap: [...words(a.title)].filter((w) => asked.has(w)).length }))
    .filter((r) => r.overlap > 0)
    .sort((x, y) => y.overlap - x.overlap)
    .slice(0, 2)
    .map((r) => r.a);
  const sources: XPostSource[] = [
    { id: "s1", type: "question", label: idea.question, text: `Asked in a public thread${idea.community ? ` (${idea.community})` : ""}: ${idea.question}`, url: idea.sourceUrl },
    ...related.map((a, i) => articleSource(`s${i + 2}`, a)),
  ];
  const facts = input.articleFacts.trim();
  if (facts) sources.push({ id: `s${sources.length + 1}`, type: "article_facts", label: "Facts for articles", text: clampText(facts, 2000), url: null });
  return { kind: "question", sourceKey: `question:${shortHash(idea.question)}`, sources, linkUrl: null };
}

/** The reply's own words: the @handles X puts in front, and any other, removed. */
export function withoutHandles(text: string): string {
  return text.replace(/(^|\s)@[A-Za-z0-9_]{1,15}\b/g, " ").replace(/\s{2,}/g, " ").trim();
}

export function lessonMaterial(replies: readonly PostedReplyRow[], usedKeys: ReadonlySet<string>): XPostMaterial | null {
  const good = replies
    .filter((r) => !usedKeys.has(`lesson:${r.id}`))
    .filter((r) => (r.likes ?? 0) >= LESSON_MIN_LIKES || (r.views ?? 0) >= LESSON_MIN_VIEWS)
    .map((r) => ({ ...r, text: withoutHandles(r.text) }))
    .filter((r) => r.text.length >= 20)
    .sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0) || (b.views ?? 0) - (a.views ?? 0));
  const best = good[0];
  if (!best) return null;
  const numbers = [best.views !== null ? `${best.views} views` : null, best.likes !== null ? `${best.likes} likes` : null].filter(Boolean).join(", ");
  return {
    kind: "lesson",
    sourceKey: `lesson:${best.id}`,
    sources: [{ id: "s1", type: "reply", label: `A reply this account posted on X${numbers ? ` (${numbers})` : ""}`, text: clampText(best.text, 1200), url: null }],
    linkUrl: null,
  };
}

export interface XPostMaterialSet {
  byKind: Partial<Record<XPostKind, XPostMaterial>>;
  /** The source keys used in the last 30 days, the day's own drafts added as they are written. */
  usedKeys: Set<string>;
}

/** Every kind's material from the rows read, each on its own. */
export function buildMaterial(input: {
  day: string;
  articles: readonly ArticleRow[];
  articleFacts: string;
  questions: readonly QuestionIdea[];
  replies: readonly PostedReplyRow[];
  usedKeys: ReadonlySet<string>;
}): Partial<Record<XPostKind, XPostMaterial>> {
  const out: Partial<Record<XPostKind, XPostMaterial>> = {};
  const add = (m: XPostMaterial | null) => {
    if (m) out[m.kind] = m;
  };
  add(articleMaterial(input.articles, input.usedKeys, input.day));
  add(factMaterial({ articleFacts: input.articleFacts, articles: input.articles }, input.usedKeys, input.day));
  add(questionMaterial({ questions: input.questions, articles: input.articles, articleFacts: input.articleFacts }, input.usedKeys));
  add(lessonMaterial(input.replies, input.usedKeys));
  return out;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The site's published articles, newest first. Unreadable reads as none. */
async function loadArticles(supabase: SupabaseClient, businessId: string): Promise<ArticleRow[]> {
  const { data, error } = await supabase
    .from("articles")
    .select("id, scheduled_date, published_url, title:canonical->>title, excerpt:canonical->>excerpt, body:canonical->>bodyHtml")
    .eq("business_id", businessId)
    .eq("status", "published")
    .not("published_url", "is", null)
    .order("scheduled_date", { ascending: false })
    .limit(ARTICLES_READ);
  if (error) return [];
  return ((data ?? []) as Row[])
    .filter((r) => str(r.title) && str(r.published_url))
    .map((r) => ({
      id: String(r.id),
      title: str(r.title),
      excerpt: str(r.excerpt),
      bodyText: articleText(str(r.body)),
      publishedUrl: str(r.published_url),
      scheduledDate: str(r.scheduled_date).slice(0, 10) || null,
    }));
}

/** Replies posted on X in the last 30 days, with their newest numbers. Unreadable reads as none. */
async function loadPostedReplies(supabase: SupabaseClient, businessId: string, now: Date): Promise<PostedReplyRow[]> {
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from("placement_targets")
    .select("id, published_text, selected_placement_id")
    .eq("business_id", businessId)
    .eq("surface", "x")
    .eq("status", "published_manually")
    .gte("published_at", since)
    .order("published_at", { ascending: false })
    .limit(100);
  if (error) return [];
  const rows = (data ?? []) as Row[];
  if (rows.length === 0) return [];
  const metrics = await loadReplyMetrics(supabase, businessId, rows.map((r) => String(r.id)));
  if (!metrics) return [];
  const draftIds = rows.map((r) => str(r.selected_placement_id)).filter(Boolean);
  const bodies = new Map<string, string>();
  if (draftIds.length > 0) {
    const { data: drafts } = await supabase.from("placements").select("id, body").eq("business_id", businessId).in("id", draftIds);
    for (const d of (drafts ?? []) as Row[]) bodies.set(String(d.id), str(d.body));
  }
  return rows.flatMap((r) => {
    const m = metrics.get(String(r.id));
    const text = str(r.published_text) || bodies.get(str(r.selected_placement_id)) || "";
    if (!m || !text) return [];
    return [{ id: String(r.id), text, likes: m.likes, views: m.impressions }];
  });
}

/** The source keys this site's drafts used in the last 30 days. */
export async function loadUsedKeys(supabase: SupabaseClient, businessId: string, now: Date): Promise<Set<string>> {
  const since = new Date(now.getTime() - X_POST_SOURCE_REUSE_DAYS * 86_400_000).toISOString();
  const { data } = await supabase
    .from("x_post_drafts")
    .select("source_key")
    .eq("business_id", businessId)
    .gte("created_at", since)
    .not("source_key", "is", null)
    .limit(500);
  const keys = new Set(((data ?? []) as Row[]).map((r) => str(r.source_key)).filter(Boolean));
  // An article is announced once, ever: its key is looked up without the window.
  const { data: announced } = await supabase.from("x_post_drafts").select("source_key").eq("business_id", businessId).eq("kind", "article").limit(500);
  for (const r of (announced ?? []) as Row[]) if (str(r.source_key)) keys.add(str(r.source_key));
  return keys;
}

/** Reads the site's material for the day. `supabase` is the job's service role, every read narrowed by `businessId`. */
export async function loadXPostMaterial(
  supabase: SupabaseClient,
  params: { businessId: string; articleFacts: string; now: Date; day: string }
): Promise<XPostMaterialSet> {
  const [articles, questions, replies, usedKeys] = await Promise.all([
    loadArticles(supabase, params.businessId),
    loadQuestionIdeas(supabase, params.businessId, { limit: 20 }),
    loadPostedReplies(supabase, params.businessId, params.now),
    loadUsedKeys(supabase, params.businessId, params.now),
  ]);
  const byKind = buildMaterial({
    day: params.day,
    articles,
    articleFacts: params.articleFacts,
    questions: questions.ok ? questions.questions : [],
    replies,
    usedKeys,
  });
  return { byKind, usedKeys };
}

/** The kinds that have material, in the order of X_POST_KINDS. */
export function availableKinds(byKind: Partial<Record<XPostKind, XPostMaterial>>): Set<XPostKind> {
  return new Set(X_POST_KINDS.filter((k) => byKind[k]));
}
