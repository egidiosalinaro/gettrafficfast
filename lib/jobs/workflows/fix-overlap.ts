import type { SupabaseClient } from "@supabase/supabase-js";
import { createBudget, type AgentContext } from "@/lib/agents/contract";
import { retargetPageAgent, type RetargetPageOutput } from "@/lib/agents/retarget-page";
import { runAgent, supabaseRecorder } from "@/lib/agents/runner";
import { canUpdate, LIVE_ARTICLE_COLUMNS, siteDestination, updateLiveArticle, type LiveArticleRow } from "@/lib/articles/live-update";
import { siteGateContext } from "@/lib/articles/fact-gate";
import type { CanonicalArticle } from "@/lib/content/types";
import { addConsolidationLink } from "@/lib/knowledge/consolidation-link";
import { linkableBodyText } from "@/lib/knowledge/linking";
import { duplicateReason } from "@/lib/keywords/duplicates";
import { AUTOPILOT_SOURCE } from "@/lib/keywords/source";
import { classifyTopicIntent } from "@/lib/keywords/intent";
import { MERGED_KEYWORD_STATUS } from "@/lib/keywords/overlap";
import { FIX_OVERLAP } from "@/lib/keywords/overlap-fixes";
import { checkHeadline, checkMetaDescription, checkMetaTitle } from "@/lib/lifecycle/push";
import { canonicalMetaDescription, canonicalMetaTitle, withDateModified } from "@/lib/publishing/seo";
import { hasActiveJob } from "../queue";
import type { StepContext, Workflow } from "../types";
import { REFRESH_ARTICLE } from "./refresh-article";

/**
 * One overlap fix on a live page, as a job (docs/LIFECYCLE.md, "Overlapping
 * articles"). The daily sweep decided it (lib/keywords/overlap-fixes.ts) and
 * recorded it in `overlap_fixes` (status "queued"):
 *
 * ```
 * prepare  the fix, the page, the article kept: both still live, the page's
 *          topic not folded already, nothing rewriting it
 * write    retarget only: ONE retarget-page agent call (fast tier) for a
 *          headline, a search title and a description around the search
 * apply    retarget: the lines checked (the search in them, length, no
 *            clickbait, no invented figure; the headline must not cover the
 *            kept article's topic), the document updated through the one
 *            update path (lib/articles/live-update.ts), the page's topic
 *            becomes the search, the old topic folded
 *          consolidate: one link to the article kept near the top, the same
 *            update path, the page's topic folded into the kept one
 * ```
 *
 * The page is never unpublished, deleted or redirected. A destination that
 * cannot take the update keeps the change stored ("stored"); the next
 * delivery carries it.
 *
 * What it costs: a retarget is one fast-tier call, about 3,000 input and
 * 200 output tokens, well under a cent; at most two live fixes a site a
 * day. `FIX_BUDGET_USD` caps one job, retries included (rebuilt from
 * `agent_runs`). Paid and LLM-bound in the registry: the worker runs it only
 * for an owner who pays, under the account's spend ceiling, and the call
 * counts against it like every agent run.
 */

export { FIX_OVERLAP };

export const FIX_BUDGET_USD = 0.03;

interface FixRow {
  id: string;
  user_id: string;
  business_id: string;
  article_id: string | null;
  keyword_id: string | null;
  keeper_article_id: string | null;
  keeper_keyword: string | null;
  action: string;
  status: string;
  query: string | null;
}

interface Prepared {
  skipped?: string;
  fixId?: string;
  language?: string;
}

async function loadFix(supabase: SupabaseClient, fixId: string): Promise<FixRow | null> {
  const { data } = await supabase
    .from("overlap_fixes")
    .select("id, user_id, business_id, article_id, keyword_id, keeper_article_id, keeper_keyword, action, status, query")
    .eq("id", fixId)
    .maybeSingle();
  return (data as FixRow | null) ?? null;
}

async function finish(supabase: SupabaseClient, fix: FixRow, update: Record<string, unknown>) {
  await supabase
    .from("overlap_fixes")
    .update({ ...update, updated_at: new Date().toISOString() })
    .eq("id", fix.id)
    .eq("business_id", fix.business_id);
}

async function loadArticle(supabase: SupabaseClient, businessId: string, id: string | null): Promise<LiveArticleRow | null> {
  if (!id) return null;
  const { data } = await supabase.from("articles").select(LIVE_ARTICLE_COLUMNS).eq("id", id).eq("business_id", businessId).maybeSingle();
  return (data as LiveArticleRow | null) ?? null;
}

const isLive = (row: LiveArticleRow | null): row is LiveArticleRow & { canonical: CanonicalArticle; published_url: string } =>
  Boolean(row?.canonical && row.status === "published" && row.published_url);

async function remainingBudget(supabase: SupabaseClient, jobId: string) {
  const { data } = await supabase.from("agent_runs").select("cost_usd").eq("job_id", jobId);
  const spent = (data ?? []).reduce((sum, row) => sum + Number(row.cost_usd ?? 0), 0);
  return createBudget(Math.max(0, FIX_BUDGET_USD - spent));
}

export const fixOverlapWorkflow: Workflow = {
  type: FIX_OVERLAP,

  steps: [
    {
      name: "prepare",
      async run(ctx: StepContext): Promise<Prepared> {
        const fix = await loadFix(ctx.supabase, String(ctx.input.fixId));
        if (!fix) return { skipped: "the fix no longer exists" };
        if (fix.status !== "queued") return { skipped: `the fix is ${fix.status}` };
        const skip = async (reason: string): Promise<Prepared> => {
          await finish(ctx.supabase, fix, { status: "skipped", detail: reason });
          return { skipped: reason };
        };
        const [page, keeper] = await Promise.all([
          loadArticle(ctx.supabase, fix.business_id, fix.article_id),
          loadArticle(ctx.supabase, fix.business_id, fix.keeper_article_id),
        ]);
        if (!isLive(page)) return skip("The page is no longer live.");
        if (!isLive(keeper)) return skip("The article kept is no longer live.");
        if (page.keyword_id !== fix.keyword_id) return skip("The page's topic changed since the fix was decided.");
        const { data: keyword } = await ctx.supabase.from("keywords").select("status").eq("id", fix.keyword_id ?? "").maybeSingle();
        if (keyword?.status === MERGED_KEYWORD_STATUS) return skip("The page's topic is already folded into another.");
        if (await hasActiveJob(ctx.supabase, page.id, REFRESH_ARTICLE)) return skip("The page is being refreshed.");
        if (fix.action === "retarget" && !fix.query) return skip("No search to retarget on.");
        return { fixId: fix.id, language: page.canonical.language || "en" };
      },
    },

    {
      name: "write",
      async run(ctx: StepContext) {
        const prepared = ctx.outputs.prepare as Prepared;
        if (prepared?.skipped || !prepared?.fixId) return { skipped: prepared?.skipped ?? "nothing prepared" };
        const fix = await loadFix(ctx.supabase, prepared.fixId);
        if (!fix || fix.action !== "retarget" || !fix.query) return { suggestion: null };
        const [page, keeper] = await Promise.all([
          loadArticle(ctx.supabase, fix.business_id, fix.article_id),
          loadArticle(ctx.supabase, fix.business_id, fix.keeper_article_id),
        ]);
        if (!page?.canonical) return { skipped: "no canonical document" };
        const agentCtx: AgentContext = {
          userId: fix.user_id,
          businessId: fix.business_id,
          articleId: page.id,
          jobId: ctx.job.id,
          language: prepared.language ?? "en",
          runId: ctx.job.id,
          budget: await remainingBudget(ctx.supabase, ctx.job.id),
          signal: ctx.signal,
        };
        const suggestion = await runAgent(
          retargetPageAgent,
          {
            language: prepared.language ?? "en",
            query: fix.query,
            title: page.canonical.title,
            metaTitle: canonicalMetaTitle(page.canonical),
            metaDescription: canonicalMetaDescription(page.canonical),
            bodyText: linkableBodyText(page.canonical.bodyHtml),
            avoidTitle: keeper?.canonical?.title ?? null,
          },
          agentCtx,
          supabaseRecorder(ctx.supabase)
        );
        return { suggestion };
      },
    },

    {
      name: "apply",
      async run(ctx: StepContext) {
        const prepared = ctx.outputs.prepare as Prepared;
        const written = ctx.outputs.write as { skipped?: string; suggestion?: RetargetPageOutput | null };
        if (prepared?.skipped || !prepared?.fixId) return { skipped: prepared?.skipped ?? "nothing prepared" };
        const fix = await loadFix(ctx.supabase, prepared.fixId);
        if (!fix || fix.status !== "queued") return { skipped: "the fix is not waiting" };
        if (written?.skipped) {
          await finish(ctx.supabase, fix, { status: "skipped", detail: written.skipped });
          return { skipped: written.skipped };
        }
        return fix.action === "retarget" ? applyRetarget(ctx, fix, written?.suggestion ?? null) : applyConsolidate(ctx, fix);
      },
    },
  ],

  onFailure: async ({ supabase, job, error }) => {
    const fixId = typeof job.input.fixId === "string" ? job.input.fixId : null;
    if (!fixId) return;
    await supabase
      .from("overlap_fixes")
      .update({ status: "failed", detail: error.slice(0, 500), updated_at: new Date().toISOString() })
      .eq("id", fixId)
      .eq("status", "queued");
  },
};

type Outcome = { status: "applied" | "stored" | "failed" | "skipped" };

/** applied when the site took it, stored when it is saved here only. */
function landed(delivered: boolean, error: string | undefined, integration: unknown, row: LiveArticleRow): { status: "applied" | "stored"; detail: string | null } {
  if (delivered) return { status: "applied", detail: null };
  if (error) return { status: "stored", detail: `Saved; the site refused the update (${error.slice(0, 300)}). The next delivery carries it.` };
  if (!integration) return { status: "stored", detail: "Saved; no destination is connected, so the live page was not changed." };
  if (!canUpdate(integration as never, row.external_post_id)) {
    return { status: "stored", detail: "Saved; this WordPress post was published without the post id needed to update it." };
  }
  return { status: "stored", detail: null };
}

async function applyRetarget(ctx: StepContext, fix: FixRow, suggestion: RetargetPageOutput | null): Promise<Outcome> {
  const page = await loadArticle(ctx.supabase, fix.business_id, fix.article_id);
  const query = fix.query ?? "";
  if (!isLive(page) || !suggestion) {
    await finish(ctx.supabase, fix, { status: "skipped", detail: "Nothing to apply." });
    return { status: "skipped" };
  }
  const canonical = page.canonical;
  const articleText = `${canonical.title} ${linkableBodyText(canonical.bodyHtml)}`;
  const headline = checkHeadline(suggestion.title, { mainQuery: query, articleText, current: canonical.title });
  const metaTitle = checkMetaTitle(suggestion.metaTitle, { mainQuery: query, articleText, current: canonicalMetaTitle(canonical) ?? canonical.title });
  const description = checkMetaDescription(suggestion.metaDescription, { mainQuery: query, articleText, current: canonicalMetaDescription(canonical) });
  // The new headline must not claim the kept article's topic all over again.
  const recovers =
    headline.ok && fix.keeper_keyword ? duplicateReason({ id: "h", text: headline.text, kind: "title" }, { id: "k", text: fix.keeper_keyword }) : null;
  if (!headline.ok || recovers) {
    // A failed retarget is consolidated by the next run (overlap-fixes.ts).
    await finish(ctx.supabase, fix, {
      status: "failed",
      detail: !headline.ok ? `The new headline did not pass: ${headline.reason}.` : "The new headline still covers the kept article's topic.",
    });
    return { status: "failed" };
  }

  const next = withDateModified(
    {
      ...canonical,
      title: headline.text,
      keyword: query,
      ...(metaTitle.ok ? { metaTitle: metaTitle.text } : {}),
      ...(description.ok ? { metaDescription: description.text } : {}),
    },
    new Date()
  );
  const integration = await siteDestination(ctx.supabase, fix.business_id, fix.user_id);

  // The page's topic becomes the search before the delivery, so the
  // delivery's keyword is the new one and the old one is folded.
  const oldTitle = canonical.title;
  const oldMetaTitle = canonicalMetaTitle(canonical);
  const oldDescription = canonicalMetaDescription(canonical);
  const newKeywordId = await adoptQuery(ctx.supabase, fix, { ...page }, query);
  const row: LiveArticleRow = { ...page, keyword_id: newKeywordId ?? page.keyword_id };
  const outcome = await updateLiveArticle(ctx.supabase, {
    row,
    next,
    integration,
    reason: `overlap: retargeted on "${query}" (was competing with "${fix.keeper_keyword ?? "the article kept"}")`,
    jobId: ctx.job.id,
    gate: await siteGateContext(ctx.supabase, fix.business_id, query),
  });
  if (!outcome.stored) {
    await finish(ctx.supabase, fix, { status: "failed", detail: outcome.error ?? "not stored" });
    return { status: "failed" };
  }
  const result = landed(outcome.delivered, outcome.error, integration, page);
  await finish(ctx.supabase, fix, {
    status: result.status,
    detail: result.detail,
    destination: integration?.type ?? null,
    old_title: oldTitle,
    new_title: next.title,
    old_meta_title: oldMetaTitle,
    new_meta_title: canonicalMetaTitle(next),
    old_meta_description: oldDescription,
    new_meta_description: canonicalMetaDescription(next),
  });
  return { status: result.status };
}

/**
 * The search becomes the page's topic: the site's keyword for it when it has
 * one with no article, else a new one, published and linked to the page; the
 * page's old topic is folded into the article kept. The id of the topic now
 * linked; null when it could not be written (the page keeps its old topic).
 */
async function adoptQuery(supabase: SupabaseClient, fix: FixRow, page: LiveArticleRow, query: string): Promise<string | null> {
  const oldKeywordId = page.keyword_id;
  const { data: existing } = await supabase
    .from("keywords")
    .select("id, article_id")
    .eq("business_id", fix.business_id)
    .eq("keyword", query)
    .maybeSingle();
  let keywordId: string | null = null;
  if (existing && !existing.article_id) {
    const { error } = await supabase
      .from("keywords")
      .update({ status: "published", article_id: page.id })
      .eq("id", existing.id)
      .eq("business_id", fix.business_id);
    if (!error) keywordId = existing.id as string;
  } else if (!existing) {
    const { data: inserted } = await supabase
      .from("keywords")
      .insert({
        user_id: fix.user_id,
        business_id: fix.business_id,
        keyword: query,
        status: "published",
        article_id: page.id,
        is_starred: false,
        source: AUTOPILOT_SOURCE,
        intent: classifyTopicIntent(query),
      })
      .select("id")
      .single();
    keywordId = (inserted?.id as string | undefined) ?? null;
  }
  if (!keywordId) return null;
  const { error: linkError } = await supabase.from("articles").update({ keyword_id: keywordId }).eq("id", page.id).eq("business_id", fix.business_id);
  if (linkError) return null;
  if (oldKeywordId && oldKeywordId !== keywordId) {
    await supabase
      .from("keywords")
      .update({ status: MERGED_KEYWORD_STATUS, article_id: null })
      .eq("id", oldKeywordId)
      .eq("business_id", fix.business_id);
  }
  return keywordId;
}

async function applyConsolidate(ctx: StepContext, fix: FixRow): Promise<Outcome> {
  const [page, keeper] = await Promise.all([
    loadArticle(ctx.supabase, fix.business_id, fix.article_id),
    loadArticle(ctx.supabase, fix.business_id, fix.keeper_article_id),
  ]);
  if (!isLive(page) || !isLive(keeper)) {
    await finish(ctx.supabase, fix, { status: "skipped", detail: "The page or the article kept is no longer live." });
    return { status: "skipped" };
  }
  // Folded first: from now on the page is never promoted again, whatever the
  // delivery does.
  await ctx.supabase
    .from("keywords")
    .update({ status: MERGED_KEYWORD_STATUS })
    .eq("id", page.keyword_id ?? "")
    .eq("business_id", fix.business_id);

  const linked = addConsolidationLink(page.canonical, { url: keeper.published_url, title: keeper.canonical.title });
  if (!linked.linked) {
    await finish(ctx.supabase, fix, { status: "applied", detail: `Folded into the article kept; no link added: ${linked.reason}.` });
    return { status: "applied" };
  }
  const next = withDateModified({ ...page.canonical, bodyHtml: linked.bodyHtml }, new Date());
  const integration = await siteDestination(ctx.supabase, fix.business_id, fix.user_id);
  const outcome = await updateLiveArticle(ctx.supabase, {
    row: page,
    next,
    integration,
    reason: `overlap: merged into ${keeper.id} ("${fix.keeper_keyword ?? keeper.canonical.title}")`,
    jobId: ctx.job.id,
    gate: await siteGateContext(ctx.supabase, fix.business_id),
  });
  if (!outcome.stored) {
    await finish(ctx.supabase, fix, { status: "failed", detail: outcome.error ?? "not stored" });
    return { status: "failed" };
  }
  const result = landed(outcome.delivered, outcome.error, integration, page);
  await finish(ctx.supabase, fix, { status: result.status, detail: result.detail, destination: integration?.type ?? null });
  return { status: result.status };
}
