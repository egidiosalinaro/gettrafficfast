import { DUPLICATE_REASON_TEXT, duplicateIndex, keywordTokens, type DuplicateEntry, type DuplicateReason } from "./duplicates";
import { MERGED_KEYWORD_STATUS, type SiteTopics, type TopicArticle, type TopicKeyword } from "./overlap";

/**
 * Overlapping articles, fixed by the product (2026-12-05, the owner: "overlap
 * must not happen, at all"). Prevention keeps a new overlap from being added,
 * scheduled, written or published (one rule, lib/keywords/duplicates.ts);
 * this is the other half: the overlaps a site already has, between articles
 * already written or live, which lib/keywords/resolve-overlaps.ts never
 * touched.
 *
 * Pure: the site's topics, what Search Console measured, and the earlier
 * fixes in; the plan out. The daily sweep (lib/keywords/overlap-fix-store.ts,
 * /api/cron/fix-overlaps) writes it, and the `fix-overlap` job
 * (lib/jobs/workflows/fix-overlap.ts) applies each change to a live page.
 *
 * The rule, pairwise, never by chain: the articles are walked strongest
 * first, and each one is kept unless it overlaps one already kept, directly
 * (A~B and B~C with A and C distinct keeps A and C, and fixes B only).
 *
 *  1. Order. Published articles first, by clicks, then impressions, then the
 *     better average position (Search Console's own counts; an unmeasured
 *     article ranks after a measured one, never as 0), then the oldest.
 *     Then articles being written, then written ones (generated, held), then
 *     failed ones. Queued articles are lib/keywords/resolve-overlaps.ts's and
 *     the generation run's (lib/keywords/article-overlap.ts).
 *  2. A published article that overlaps one kept is the weaker of the two:
 *     - `retarget`: when the page already gets impressions (at least
 *       `MIN_RETARGET_IMPRESSIONS` over 28 days) for a search of at least
 *       two words that overlaps nothing else the site has, its headline,
 *       search title and description are rewritten around that search, and
 *       its topic becomes that search. One fast model call;
 *     - `consolidate`: otherwise, or when a retarget of it failed or was
 *       done in the last `RETARGET_COOLDOWN_DAYS` days: one prominent link
 *       to the article kept is added near the top, its topic is folded into
 *       the kept one ("merged into"), and it is never pushed, refreshed or
 *       regenerated again. Never unpublished, deleted or redirected: the
 *       page stays live.
 *     At most `MAX_LIVE_FIXES_PER_DAY` per site a day; the rest wait for the
 *     next day's run (`deferred`).
 *  3. A written article not published yet (generated, held) that overlaps
 *     one kept is `hold`: held in needs_review with the reason, never
 *     published while it overlaps, its topic folded into the kept one. Free.
 *  4. A failed article (nothing written) that overlaps one kept is `remove`:
 *     taken off the calendar, its topic folded. Free.
 */

export const FIX_OVERLAP = "fix-overlap";

/** Changes to live pages (retarget or consolidate) per site per UTC day. */
export const MAX_LIVE_FIXES_PER_DAY = 2;
/** Drafts held and failed articles removed per site per run. */
export const MAX_FREE_FIXES_PER_RUN = 10;
/** A search must have brought the page at least this many impressions in 28 days to become its new topic. */
export const MIN_RETARGET_IMPRESSIONS = 10;
/** A page retargeted this recently that overlaps again is consolidated, not retargeted again. */
export const RETARGET_COOLDOWN_DAYS = 28;

export type OverlapFixAction = "retarget" | "consolidate" | "hold" | "remove";
/** queued: the job is waiting or running. applied: done (live where the site takes updates). stored: saved here, the site did not take it. */
export type OverlapFixStatus = "queued" | "applied" | "stored" | "failed" | "skipped";

/** What Search Console measured for an article, all stored days. Nulls mean not measured, never zero. */
export interface ArticleStrength {
  clicks: number | null;
  impressions: number | null;
  position: number | null;
}

/** A search Google showed the page for, over the newest 28 days (search_queries). */
export interface PageQuery {
  query: string;
  impressions: number;
  clicks: number;
  position: number | null;
}

export interface PriorFix {
  articleId: string;
  action: OverlapFixAction;
  status: OverlapFixStatus;
  createdAt: string;
}

export interface PlannedFix {
  action: OverlapFixAction;
  articleId: string;
  keywordId: string;
  keyword: string;
  /** The article kept, the one this one overlapped. */
  keeperArticleId: string;
  keeperKeyword: string | null;
  /** `retarget` only: the search that becomes the page's topic. */
  query: string | null;
  reason: DuplicateReason;
  /** Why, in words. */
  why: string;
}

export interface OverlapFixPlan {
  fixes: PlannedFix[];
  /** Live pages that overlap one kept and wait for a later day (the daily cap). */
  deferred: number;
}

const PUBLISHED = 0;
const WRITING = 1;
const WRITTEN = 2;
const FAILED = 3;

interface Member {
  keyword: TopicKeyword;
  article: TopicArticle;
  stage: number;
  strength: ArticleStrength;
}

function stageOf(article: TopicArticle): number | null {
  if (article.status === "published" && article.publishedUrl) return PUBLISHED;
  if (article.status === "generating") return WRITING;
  if (article.status === "generated" || article.status === "needs_review") return WRITTEN;
  if (article.status === "failed") return FAILED;
  return null;
}

/** Stronger first: clicks, impressions, better position, older. Pure; exported for the tests and the screens. */
export function compareStrength(
  a: { strength: ArticleStrength; createdAt?: string | null; id: string },
  b: { strength: ArticleStrength; createdAt?: string | null; id: string }
): number {
  const clicks = (b.strength.clicks ?? -1) - (a.strength.clicks ?? -1);
  if (clicks !== 0) return clicks;
  const impressions = (b.strength.impressions ?? -1) - (a.strength.impressions ?? -1);
  if (impressions !== 0) return impressions;
  const pa = a.strength.position ?? Number.POSITIVE_INFINITY;
  const pb = b.strength.position ?? Number.POSITIVE_INFINITY;
  if (pa !== pb) return pa - pb;
  const age = (a.createdAt ?? "9999").localeCompare(b.createdAt ?? "9999");
  if (age !== 0) return age;
  return a.id.localeCompare(b.id);
}

const NOT_MEASURED: ArticleStrength = { clicks: null, impressions: null, position: null };

function daysBetween(fromIso: string, toDay: string): number {
  const from = Date.parse(fromIso.slice(0, 10));
  const to = Date.parse(toDay);
  return Number.isFinite(from) && Number.isFinite(to) ? Math.round((to - from) / 86_400_000) : Number.POSITIVE_INFINITY;
}

/** The search a weaker page can own instead, or null when none overlaps nothing. Pure. */
export function distinctQuery(queries: readonly PageQuery[], isTaken: (query: string) => boolean): string | null {
  const ranked = [...queries].sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks);
  for (const row of ranked) {
    const query = row.query.trim();
    if (row.impressions < MIN_RETARGET_IMPRESSIONS) break;
    if (keywordTokens(query).length < 2) continue;
    if (isTaken(query)) continue;
    return query;
  }
  return null;
}

export function planOverlapFixes(input: {
  topics: SiteTopics;
  strength: ReadonlyMap<string, ArticleStrength>;
  queries: ReadonlyMap<string, readonly PageQuery[]>;
  prior: readonly PriorFix[];
  /** Live fixes already recorded for this site today (UTC). */
  liveFixesToday: number;
  /** The UTC day, YYYY-MM-DD. */
  today: string;
}): OverlapFixPlan {
  const { topics, today } = input;
  const articleById = new Map(topics.articles.map((a) => [a.id, a]));
  const articleByKeyword = new Map(topics.articles.filter((a) => a.keywordId).map((a) => [a.keywordId as string, a]));
  const inFlight = new Set(input.prior.filter((p) => p.status === "queued").map((p) => p.articleId));
  const noRetarget = new Set(
    input.prior
      .filter((p) => p.action === "retarget" && (p.status === "failed" || daysBetween(p.createdAt, today) < RETARGET_COOLDOWN_DAYS))
      .map((p) => p.articleId)
  );

  const members: Member[] = [];
  for (const keyword of topics.keywords) {
    if (keyword.status === MERGED_KEYWORD_STATUS) continue;
    const article = (keyword.articleId ? articleById.get(keyword.articleId) : undefined) ?? articleByKeyword.get(keyword.id);
    if (!article || inFlight.has(article.id)) continue;
    const stage = stageOf(article);
    if (stage === null) continue;
    members.push({ keyword, article, stage, strength: input.strength.get(article.id) ?? NOT_MEASURED });
  }
  members.sort(
    (a, b) =>
      a.stage - b.stage ||
      (a.stage === PUBLISHED
        ? compareStrength(
            { strength: a.strength, createdAt: a.article.createdAt, id: a.article.id },
            { strength: b.strength, createdAt: b.article.createdAt, id: b.article.id }
          )
        : (a.article.createdAt ?? "").localeCompare(b.article.createdAt ?? "") || a.article.id.localeCompare(b.article.id))
  );

  // What is kept so far: each kept article's topic, and a live one's title.
  const kept = duplicateIndex();
  const keptBy = new Map<string, Member>();
  const keep = (member: Member) => {
    const id = `keyword:${member.keyword.id}`;
    kept.add({ id, text: member.keyword.keyword, serpUrls: member.keyword.serpUrls });
    keptBy.set(id, member);
    if (member.stage === PUBLISHED && member.article.title) {
      const titleId = `title:${member.article.id}`;
      kept.add({ id: titleId, text: member.article.title, kind: "title" });
      keptBy.set(titleId, member);
    }
  };

  // Everything else the site has committed to, for the new topic of a
  // retargeted page: it must overlap none of it, not only what is kept.
  const committed = duplicateIndex([
    ...members.map((m): DuplicateEntry => ({ id: `keyword:${m.keyword.id}`, text: m.keyword.keyword, serpUrls: m.keyword.serpUrls })),
    ...topics.articles
      .filter((a) => a.status === "published" && a.title)
      .map((a): DuplicateEntry => ({ id: `title:${a.id}`, text: a.title as string, kind: "title" })),
  ]);
  const newTopics = duplicateIndex();

  const fixes: PlannedFix[] = [];
  let liveRoom = Math.max(0, MAX_LIVE_FIXES_PER_DAY - input.liveFixesToday);
  let freeRoom = MAX_FREE_FIXES_PER_RUN;
  let deferred = 0;

  for (const member of members) {
    const own = new Set([`keyword:${member.keyword.id}`, `title:${member.article.id}`]);
    const byKeyword = kept.find({ id: `keyword:${member.keyword.id}`, text: member.keyword.keyword, serpUrls: member.keyword.serpUrls });
    const byTitle =
      member.stage === PUBLISHED && member.article.title ? kept.find({ id: `title:${member.article.id}`, text: member.article.title, kind: "title" }) : null;
    const match = [byKeyword, byTitle].find((m) => m && !own.has(m.entry.id)) ?? null;
    if (!match) {
      keep(member);
      continue;
    }
    const keeper = keptBy.get(match.entry.id) as Member;
    const base = {
      articleId: member.article.id,
      keywordId: member.keyword.id,
      keyword: member.keyword.keyword,
      keeperArticleId: keeper.article.id,
      keeperKeyword: keeper.keyword.keyword,
      reason: match.reason,
      why: DUPLICATE_REASON_TEXT[match.reason],
    };

    if (member.stage === PUBLISHED) {
      if (liveRoom === 0) {
        deferred += 1;
        continue;
      }
      liveRoom -= 1;
      const query = noRetarget.has(member.article.id)
        ? null
        : distinctQuery(input.queries.get(member.article.id) ?? [], (q) => {
            const probe: DuplicateEntry = { id: "probe", text: q };
            const hit = committed.find(probe);
            const taken = hit !== null && !own.has(hit.entry.id);
            return taken || newTopics.find(probe) !== null;
          });
      if (query) {
        newTopics.add({ id: `new:${member.article.id}`, text: query });
        fixes.push({ ...base, action: "retarget", query });
      } else {
        fixes.push({ ...base, action: "consolidate", query: null });
      }
      continue;
    }
    if (member.stage === WRITING) continue;
    if (freeRoom === 0) continue;
    freeRoom -= 1;
    fixes.push({ ...base, action: member.stage === FAILED ? "remove" : "hold", query: null });
  }
  return { fixes, deferred };
}

/** What a fix did, in words, for the Content screen and the tools. Pure. */
export function fixSentence(fix: { action: OverlapFixAction; status: OverlapFixStatus; keyword: string; keeperKeyword: string | null; query: string | null }): string {
  const kept = fix.keeperKeyword ? `"${fix.keeperKeyword}"` : "the article kept";
  const pending = fix.status === "queued";
  switch (fix.action) {
    case "retarget":
      return pending
        ? `Retargeting "${fix.keyword}" on "${fix.query}", a search it already gets, so it stops competing with ${kept}.`
        : `"${fix.keyword}" was retargeted on "${fix.query}", a search it already gets, so it no longer competes with ${kept}.`;
    case "consolidate":
      return pending
        ? `Folding "${fix.keyword}" into ${kept}: a link to it near the top, and it is no longer promoted.`
        : `"${fix.keyword}" was folded into ${kept}: it links to it near the top and is no longer promoted. The page stays live.`;
    case "hold":
      return `The draft "${fix.keyword}" is held: publishing it would compete with ${kept}.`;
    case "remove":
      return `"${fix.keyword}" was taken off the calendar: it failed to write and overlaps ${kept}.`;
  }
}
