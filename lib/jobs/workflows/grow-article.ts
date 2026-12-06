import type { SupabaseClient } from "@supabase/supabase-js";
import { createBudget, type AgentContext } from "@/lib/agents/contract";
import { growAnswerAgent, type GrowAnswerOutput } from "@/lib/agents/grow-answer";
import { growPageAgent, type GrowPageOutput } from "@/lib/agents/grow-page";
import { runAgent, supabaseRecorder } from "@/lib/agents/runner";
import { parseAutomationSettings } from "@/lib/automation/settings";
import { canUpdate, canUpdateMeta, siteDestination, updateLiveArticle } from "@/lib/articles/live-update";
import { siteGateContext } from "@/lib/articles/fact-gate";
import type { CanonicalArticle } from "@/lib/content/types";
import type { IntegrationRow } from "@/lib/integrations/types";
import { linkableBodyText, linkedHrefs } from "@/lib/knowledge/linking";
import { linkableParagraphs, placePushLink, type PushLinkSuggestion } from "@/lib/knowledge/push-links";
import { findRelatedArticles, recordAppliedLinks } from "@/lib/knowledge/repository";
import {
  checkAnswer,
  checkFaqItem,
  checkGrowDescription,
  checkGrowHeadline,
  checkSearchTitle,
  planGrowActions,
  type GrowAction,
  type GrowPlan,
} from "@/lib/lifecycle/grow";
import { openingAnswer, withAnswerBlock, withFaq, type FaqItem } from "@/lib/lifecycle/grow-blocks";
import { anchorFitsQuery, baselineWindow, checkMetaDescription, checkMetaTitle, chooseSourcePages, windowStats } from "@/lib/lifecycle/push";
import { GROW_ARTICLE, loadSiteMetrics, PUSH_ARTICLE, type GrowActionRecord, type GrowOpportunityRecord, type PushLink } from "@/lib/lifecycle/push-store";
import { canonicalMetaDescription, canonicalMetaTitle, withDateModified } from "@/lib/publishing/seo";
import { hasActiveJob } from "../queue";
import type { StepContext, Workflow } from "../types";
import { REFRESH_ARTICLE } from "./refresh-article";

/**
 * Grow what Google already shows, as a job (docs/LIFECYCLE.md). It is also
 * Push page 3's job since 2026-12-06: a row recorded by Push page 3
 * (`program` 'push', a job of type `push-article` queued before) runs the
 * push's two moves only (links and the search title and description).
 *
 * ```
 * prepare  the row (selected), the article, the plan (planGrowActions: only
 *          what is needed, in order: title, answer, links, faq), the
 *          site's best close pages (chooseSourcePages), at most 3
 * write    at most TWO fast-tier calls: grow-page (headline, search title,
 *          description, where links fit) when there is a title to write or
 *          a page to link from; grow-answer (the answer under the headline,
 *          the FAQ) when the plan asks for either
 * apply    links verified on each page's tree (placePushLink), delivered
 *          page by page; the article's changes checked (grow.ts checks),
 *          then ONE update of the article through the shared path, the
 *          fact gate applying (a held body change is retried with the
 *          titles alone); where the site takes no update, nothing changes
 *          and everything is stored as a proposal for the person
 * ```
 *
 * The slug never changes. Every action is recorded on the row with its
 * status and the text before and after; the archived document is in
 * `article_versions` with a reason starting "grow:" (kind `grow`).
 *
 * What it costs: two fast-tier calls at most per article, about 6,000 +
 * 8,000 input and 800 + 600 output tokens: about 2 cents on the dearest fast
 * model in the price tables, a fraction of a cent on the cheapest; at most
 * 2 articles per site per day. `GROW_BUDGET_USD` caps one job, retries
 * included (rebuilt from `agent_runs`). Paid and LLM-bound in the registry:
 * the worker runs it only for an owner who pays, under the spend ceiling.
 */

export { GROW_ARTICLE, PUSH_ARTICLE };

/** Ceiling for one growth, across its two calls and every retry. */
export const GROW_BUDGET_USD = 0.06;
/** Push page 3's name for it, kept for imports. */
export const PUSH_BUDGET_USD = GROW_BUDGET_USD;

const ARTICLE_COLUMNS = "id, user_id, business_id, keyword_id, status, published_url, external_post_id, canonical";
const RELATED_READ = 15;
const LIVE_READ = 60;

interface ArticleRow {
  id: string;
  user_id: string;
  business_id: string | null;
  keyword_id: string | null;
  status: string;
  published_url: string | null;
  external_post_id: string | null;
  canonical: CanonicalArticle | null;
}

interface GrowRow {
  id: string;
  user_id: string;
  business_id: string;
  article_id: string;
  program: string | null;
  origin: string;
  status: string;
  main_query: string | null;
  opportunity: GrowOpportunityRecord | null;
}

async function loadRow(supabase: SupabaseClient, pushId: string): Promise<GrowRow | null> {
  const { data } = await supabase
    .from("article_pushes")
    .select("id, user_id, business_id, article_id, program, origin, status, main_query, opportunity")
    .eq("id", pushId)
    .maybeSingle();
  return (data as GrowRow | null) ?? null;
}

async function finish(supabase: SupabaseClient, row: GrowRow, update: Record<string, unknown>): Promise<void> {
  await supabase
    .from("article_pushes")
    .update({ ...update, updated_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("business_id", row.business_id);
}

async function remainingBudget(supabase: SupabaseClient, jobId: string) {
  const { data } = await supabase.from("agent_runs").select("cost_usd").eq("job_id", jobId);
  const spent = (data ?? []).reduce((sum, r) => sum + Number(r.cost_usd ?? 0), 0);
  return createBudget(Math.max(0, GROW_BUDGET_USD - spent));
}

export { canUpdate, canUpdateMeta };

const isGrow = (row: { program: string | null }) => row.program === "grow";

interface Prepared {
  skipped?: string;
  pushId?: string;
  mainQuery?: string;
  targetUrl?: string;
  sourceIds?: string[];
  language?: string;
  plan?: GrowPlan;
}

/** Push page 3's two moves, for its own rows. */
const PUSH_PLAN: GrowPlan = { actions: ["title", "links"], why: {}, faqQueries: [] };

export const growArticleWorkflow: Workflow = {
  type: GROW_ARTICLE,

  steps: [
    {
      name: "prepare",
      async run(ctx: StepContext): Promise<Prepared> {
        const row = await loadRow(ctx.supabase, String(ctx.input.pushId));
        if (!row) return { skipped: "the growth no longer exists" };
        if (row.status !== "selected") return { skipped: `the growth is ${row.status}` };
        const skip = async (reason: string): Promise<Prepared> => {
          await finish(ctx.supabase, row, { status: "skipped", skip_reason: reason });
          return { skipped: reason };
        };
        if (!row.main_query) return skip("No main search.");

        const { data: business } = await ctx.supabase
          .from("businesses")
          .select("automation_settings, content_language")
          .eq("id", row.business_id)
          .maybeSingle();
        // The daily sweep runs only while the site's switch is on; read it
        // again here, so turning it off stops what was already queued.
        if (row.origin === "sweep" && !parseAutomationSettings(business?.automation_settings).pushPage3) {
          return skip("Growing articles is off for this site.");
        }

        const { data } = await ctx.supabase
          .from("articles")
          .select(ARTICLE_COLUMNS)
          .eq("id", row.article_id)
          .eq("business_id", row.business_id)
          .maybeSingle();
        const article = data as ArticleRow | null;
        if (!article?.canonical || article.status !== "published" || !article.published_url) return skip("The article is no longer live.");
        if (await hasActiveJob(ctx.supabase, article.id, REFRESH_ARTICLE)) return skip("The article is being refreshed.");

        const o = row.opportunity;
        const plan = isGrow(row)
          ? planGrowActions({
              query: row.main_query,
              ctr: o?.ctr ?? 0,
              expectedCtr: o?.expectedCtr ?? 0,
              title: article.canonical.title,
              metaTitle: canonicalMetaTitle(article.canonical),
              opening: openingAnswer(article.canonical.bodyHtml),
              headings: (article.canonical.headings ?? []).map((h) => h.text),
              otherQueries: o?.otherQueries ?? [],
            })
          : PUSH_PLAN;

        // The site's pages over the same 28 days, related by graph or by words.
        const { data: conn } = await ctx.supabase
          .from("analytics_connections")
          .select("last_synced_on")
          .eq("business_id", row.business_id)
          .eq("provider", "search_console")
          .maybeSingle();
        const watermark = (conn?.last_synced_on as string | null) ?? null;
        const window = watermark ? baselineWindow(watermark) : null;
        const [metrics, related, live] = await Promise.all([
          window ? loadSiteMetrics(ctx.supabase, row.business_id, window.start) : Promise.resolve(new Map()),
          findRelatedArticles({ supabase: ctx.supabase, userId: row.user_id, businessId: row.business_id, articleId: article.id, limit: RELATED_READ }),
          ctx.supabase
            .from("articles")
            .select(ARTICLE_COLUMNS)
            .eq("business_id", row.business_id)
            .eq("status", "published")
            .neq("id", article.id)
            .not("published_url", "is", null)
            .limit(LIVE_READ),
        ]);
        const graph = new Map(related.map((r) => [r.articleId, r.score]));
        const target = article.published_url;
        const pages = ((live.data ?? []) as ArticleRow[])
          .filter((r) => r.canonical && r.published_url)
          .map((r) => {
            const stats = window ? windowStats(metrics.get(r.id) ?? [], window.start, window.end) : null;
            return {
              articleId: r.id,
              title: r.canonical!.title,
              keyword: r.canonical!.keyword,
              publishedUrl: r.published_url!,
              clicks: stats?.clicks ?? 0,
              impressions: stats?.impressions ?? 0,
              graphScore: graph.get(r.id) ?? 0,
              linksToTarget: linkedHrefs(r.canonical!.bodyHtml).has(target),
            };
          });
        const chosen = chooseSourcePages({
          target: { articleId: article.id, title: article.canonical.title, keyword: article.canonical.keyword, mainQuery: row.main_query },
          pages,
        });
        return {
          pushId: row.id,
          mainQuery: row.main_query,
          targetUrl: target,
          sourceIds: chosen.map((c) => c.articleId),
          language: (business?.content_language as string | null) || article.canonical.language || "en",
          plan,
        };
      },
    },

    {
      name: "write",
      async run(ctx: StepContext) {
        const prepared = ctx.outputs.prepare as Prepared;
        if (prepared?.skipped || !prepared?.pushId || !prepared.mainQuery || !prepared.plan) return { skipped: prepared?.skipped ?? "nothing prepared" };
        const row = await loadRow(ctx.supabase, prepared.pushId);
        if (!row) return { skipped: "the growth no longer exists" };
        const [{ data: target }, { data: sources }] = await Promise.all([
          ctx.supabase.from("articles").select(ARTICLE_COLUMNS).eq("id", row.article_id).eq("business_id", row.business_id).maybeSingle(),
          (prepared.sourceIds ?? []).length > 0
            ? ctx.supabase.from("articles").select(ARTICLE_COLUMNS).eq("business_id", row.business_id).in("id", prepared.sourceIds ?? [])
            : Promise.resolve({ data: [] as ArticleRow[] }),
        ]);
        const canonical = (target as ArticleRow | null)?.canonical;
        if (!canonical) return { skipped: "no canonical document" };
        const byId = new Map(((sources ?? []) as ArticleRow[]).map((r) => [r.id, r]));
        const agentCtx: AgentContext = {
          userId: row.user_id,
          businessId: row.business_id,
          articleId: row.article_id,
          jobId: ctx.job.id,
          language: prepared.language ?? "en",
          runId: ctx.job.id,
          budget: await remainingBudget(ctx.supabase, ctx.job.id),
          signal: ctx.signal,
        };
        const plan = prepared.plan;
        const bodyText = linkableBodyText(canonical.bodyHtml);
        const sourceInputs = (prepared.sourceIds ?? []).flatMap((id) => {
          const r = byId.get(id);
          return r?.canonical ? [{ articleId: id, title: r.canonical.title, paragraphs: linkableParagraphs(r.canonical.bodyHtml) }] : [];
        });
        const wantTitle = plan.actions.includes("title");
        const page: GrowPageOutput | null =
          wantTitle || sourceInputs.length > 0
            ? await runAgent(
                growPageAgent,
                {
                  language: prepared.language ?? "en",
                  mainQuery: prepared.mainQuery,
                  wantTitle,
                  target: { title: canonical.title, metaTitle: canonicalMetaTitle(canonical), metaDescription: canonicalMetaDescription(canonical), bodyText },
                  sources: sourceInputs,
                },
                agentCtx,
                supabaseRecorder(ctx.supabase)
              )
            : null;
        const wantAnswer = plan.actions.includes("answer");
        const answers: GrowAnswerOutput | null =
          wantAnswer || plan.faqQueries.length > 0
            ? await runAgent(
                growAnswerAgent,
                { language: prepared.language ?? "en", mainQuery: prepared.mainQuery, wantAnswer, questions: plan.faqQueries, bodyText },
                { ...agentCtx, budget: await remainingBudget(ctx.supabase, ctx.job.id) },
                supabaseRecorder(ctx.supabase)
              )
            : null;
        return { page, answers };
      },
    },

    {
      name: "apply",
      async run(ctx: StepContext) {
        const prepared = ctx.outputs.prepare as Prepared;
        const written = ctx.outputs.write as { skipped?: string; page?: GrowPageOutput | null; answers?: GrowAnswerOutput | null };
        if (prepared?.skipped || !prepared?.pushId) return { skipped: prepared?.skipped ?? "nothing prepared" };
        const row = await loadRow(ctx.supabase, prepared.pushId);
        if (!row || row.status !== "selected") return { skipped: "the growth is not waiting" };
        if (written?.skipped) {
          await finish(ctx.supabase, row, { status: "skipped", skip_reason: written.skipped });
          return { skipped: written.skipped };
        }
        return applyGrowth(ctx, row, prepared, written?.page ?? null, written?.answers ?? null);
      },
    },
  ],

  onFailure: async ({ supabase, job, error }) => {
    const pushId = typeof job.input.pushId === "string" ? job.input.pushId : null;
    if (!pushId) return;
    await supabase
      .from("article_pushes")
      .update({ status: "failed", skip_reason: error.slice(0, 500), updated_at: new Date().toISOString() })
      .eq("id", pushId)
      .eq("status", "selected");
  },
};

/** Push page 3's queued jobs (type `push-article`) run the same workflow. */
export const pushArticleWorkflow: Workflow = { ...growArticleWorkflow, type: PUSH_ARTICLE };

/** Archives the live document, stores the new one, delivers it as an update (lib/articles/live-update.ts), the fact gate applying. */
async function storeAndDeliver(
  ctx: StepContext,
  params: { row: ArticleRow; next: CanonicalArticle; integration: IntegrationRow; reason: string }
): Promise<{ delivered: boolean; held: boolean; error?: string }> {
  const gate = await siteGateContext(ctx.supabase, params.row.business_id);
  const outcome = await updateLiveArticle(ctx.supabase, { ...params, jobId: ctx.job.id, gate });
  return { delivered: outcome.delivered, held: Boolean(outcome.heldByFactGate), ...(outcome.error ? { error: outcome.error } : {}) };
}

type Status = GrowActionRecord["status"];

async function applyGrowth(ctx: StepContext, row: GrowRow, prepared: Prepared, page: GrowPageOutput | null, answers: GrowAnswerOutput | null) {
  const grow = isGrow(row);
  const label = grow ? "grow" : "push";
  const mainQuery = prepared.mainQuery ?? "";
  const plan = prepared.plan ?? PUSH_PLAN;
  const [{ data: targetData }, { data: sourceData }] = await Promise.all([
    ctx.supabase.from("articles").select(ARTICLE_COLUMNS).eq("id", row.article_id).eq("business_id", row.business_id).maybeSingle(),
    (prepared.sourceIds ?? []).length > 0
      ? ctx.supabase.from("articles").select(ARTICLE_COLUMNS).eq("business_id", row.business_id).eq("user_id", row.user_id).in("id", prepared.sourceIds ?? [])
      : Promise.resolve({ data: [] as ArticleRow[] }),
  ]);
  const target = targetData as ArticleRow | null;
  if (!target?.canonical || target.status !== "published" || !target.published_url) {
    await finish(ctx.supabase, row, { status: "skipped", skip_reason: "The article is no longer live." });
    return { skipped: "not live" };
  }
  const integration = await siteDestination(ctx.supabase, row.business_id, row.user_id);
  const byId = new Map(((sourceData ?? []) as ArticleRow[]).map((r) => [r.id, r]));
  const now = new Date();

  // ── Links ────────────────────────────────────────────────────────────────
  const links: PushLink[] = [];
  for (const sourceId of prepared.sourceIds ?? []) {
    const source = byId.get(sourceId);
    if (!source?.canonical || source.status !== "published" || !source.published_url) continue;
    const base = { fromArticleId: source.id, fromUrl: source.published_url, fromTitle: source.canonical.title };
    const raw = page?.links.find((l) => l.sourceArticleId === source.id) ?? null;
    const asked: PushLinkSuggestion | null = raw
      ? raw.mode === "sentence"
        ? { mode: "sentence", paragraph: raw.paragraph ?? 0, sentence: raw.sentence ?? "", anchor: raw.anchor }
        : { mode: "existing", anchor: raw.anchor }
      : null;
    if (await hasActiveJob(ctx.supabase, source.id, REFRESH_ARTICLE)) {
      links.push({ ...base, anchor: null, mode: null, sentence: null, status: "skipped", reason: "the page is being refreshed" });
      continue;
    }
    const placed = placePushLink({
      source: source.canonical,
      target: { articleId: target.id, url: target.published_url, mainQuery },
      suggestion: asked,
      anchorOk: (anchor) => anchorFitsQuery(anchor, mainQuery),
      now,
    });
    if (!placed.linked) {
      links.push({ ...base, anchor: null, mode: null, sentence: null, status: "skipped", reason: placed.reason });
      continue;
    }
    const record = { ...base, anchor: placed.anchor, mode: placed.mode, sentence: placed.sentence };
    if (!canUpdate(integration, source.external_post_id)) {
      links.push({ ...record, status: "proposed", reason: null });
      continue;
    }
    const delivered = await storeAndDeliver(ctx, { row: source, next: placed.canonical, integration: integration!, reason: `${label}: link to ${target.id}` });
    if (delivered.held) {
      links.push({ ...record, status: "skipped", reason: delivered.error ?? "held by the fact gate" });
      continue;
    }
    await recordAppliedLinks({
      supabase: ctx.supabase,
      userId: row.user_id,
      businessId: row.business_id,
      fromArticleId: source.id,
      links: [{ targetArticleId: target.id, anchor: placed.anchor }],
      status: delivered.delivered ? "applied" : "suggested",
    }).catch(() => undefined);
    links.push({ ...record, status: delivered.delivered ? "applied" : "not_delivered", reason: delivered.error ?? null });
  }

  // ── The article's own changes, checked ──────────────────────────────────
  const canonical = target.canonical;
  const articleText = `${canonical.title} ${linkableBodyText(canonical.bodyHtml)}`;
  const oldMetaTitle = canonicalMetaTitle(canonical) ?? canonical.title;
  const oldDescription = canonicalMetaDescription(canonical);
  const context = { mainQuery, articleText };
  const wantTitle = plan.actions.includes("title");
  const headline = grow && wantTitle ? checkGrowHeadline(page?.headline, { ...context, current: canonical.title }) : null;
  const metaTitle = wantTitle
    ? grow
      ? checkSearchTitle(page?.metaTitle, { ...context, current: oldMetaTitle })
      : checkMetaTitle(page?.metaTitle, { ...context, current: oldMetaTitle })
    : null;
  const description = wantTitle
    ? grow
      ? checkGrowDescription(page?.metaDescription, { ...context, current: oldDescription })
      : checkMetaDescription(page?.metaDescription, { ...context, current: oldDescription })
    : null;
  const oldAnswer = openingAnswer(canonical.bodyHtml);
  const answer = plan.actions.includes("answer") ? checkAnswer(answers?.answer, { ...context, current: oldAnswer }) : null;
  const faqItems: FaqItem[] = [];
  const faqSkipped: string[] = [];
  for (const query of plan.faqQueries) {
    const proposed = answers?.faq.find((f) => f.query === query);
    const checked = checkFaqItem({ question: proposed?.question, answer: proposed?.answer }, { query, articleText });
    if (checked.ok) faqItems.push({ question: checked.question, answer: checked.answer });
    else faqSkipped.push(`"${query}": ${checked.reason}`);
  }

  const newHeadline = headline?.ok ? headline.text : null;
  const newMetaTitle = metaTitle?.ok ? metaTitle.text : null;
  const newDescription = description?.ok ? description.text : null;
  const newAnswer = answer?.ok ? answer.text : null;

  const takesUpdate = canUpdate(integration, target.external_post_id);
  const takesMeta = takesUpdate && canUpdateMeta(integration);
  const build = (withBody: boolean) => {
    let next: CanonicalArticle = canonical;
    let faqAdded = 0;
    if (withBody && newAnswer) next = withAnswerBlock(next, newAnswer);
    if (withBody && faqItems.length > 0) {
      const added = withFaq(next, faqItems);
      next = added.canonical;
      faqAdded = added.added;
    }
    if (newHeadline) next = { ...next, title: newHeadline };
    if (takesMeta && newMetaTitle) next = { ...next, metaTitle: newMetaTitle };
    if (takesMeta && newDescription) next = { ...next, metaDescription: newDescription };
    return { next: withDateModified(next, now), faqAdded, changed: next !== canonical };
  };

  let bodyStatus: Status = "proposed";
  let titleStatus: Status = "proposed";
  let deliveryError: string | null = null;
  let faqAdded = faqItems.length;
  if (takesUpdate) {
    const full = build(true);
    faqAdded = full.faqAdded;
    if (full.changed) {
      const reason = grow ? `grow: "${mainQuery}"` : `push: title for "${mainQuery}"`;
      let outcome = await storeAndDeliver(ctx, { row: target, next: full.next, integration: integration!, reason });
      if (outcome.held && (newAnswer || faqAdded > 0)) {
        // The fact gate held the body: the titles alone may still go.
        bodyStatus = "held";
        deliveryError = outcome.error ?? null;
        const titles = build(false);
        outcome = titles.changed
          ? await storeAndDeliver(ctx, { row: target, next: titles.next, integration: integration!, reason })
          : { delivered: false, held: false };
        titleStatus = outcome.held ? "held" : outcome.delivered ? "applied" : titles.changed ? "not_delivered" : "skipped";
      } else {
        const status: Status = outcome.held ? "held" : outcome.delivered ? "applied" : "not_delivered";
        bodyStatus = status;
        titleStatus = status;
        deliveryError = outcome.error ?? null;
      }
    }
  }

  // ── The record, action by action ────────────────────────────────────────
  const actions: GrowActionRecord[] = [];
  const action = (name: GrowAction, record: Omit<GrowActionRecord, "action">) => actions.push({ action: name, ...record });

  if (wantTitle) {
    const reasons = [headline && !headline.ok ? headline.reason : null, metaTitle && !metaTitle.ok ? metaTitle.reason : null, description && !description.ok ? description.reason : null].filter(Boolean);
    const any = newHeadline || newMetaTitle || newDescription;
    // On WordPress the search title and description wait for the person's SEO plugin.
    const metaWaits = takesUpdate && !takesMeta && (newMetaTitle || newDescription);
    const status: Status = !any ? "skipped" : !takesUpdate ? "proposed" : titleStatus === "applied" && metaWaits && !newHeadline ? "proposed" : titleStatus;
    action("title", {
      status,
      reason: !any ? reasons.join("; ") || "no acceptable title was proposed" : metaWaits ? "the search title and description wait for the site's SEO plugin" : status === "held" || status === "not_delivered" ? deliveryError : null,
      before: canonical.title === oldMetaTitle ? canonical.title : `${canonical.title} | ${oldMetaTitle}`,
      after: any ? [newHeadline ?? canonical.title, newMetaTitle ?? oldMetaTitle].filter((v, i, a) => a.indexOf(v) === i).join(" | ") : null,
    });
  } else if (grow) {
    action("title", { status: "not_needed", reason: "the title already says the search", before: null, after: null });
  }
  if (grow) {
    if (plan.actions.includes("answer")) {
      action("answer", {
        status: newAnswer ? (takesUpdate ? bodyStatus : "proposed") : "skipped",
        reason: newAnswer ? (bodyStatus === "held" || bodyStatus === "not_delivered" ? deliveryError : null) : answer && !answer.ok ? answer.reason : null,
        before: oldAnswer,
        after: newAnswer,
      });
    } else {
      action("answer", { status: "not_needed", reason: "the opening already answers the search", before: null, after: null });
    }
  }
  const linkStatus: Status = links.some((l) => l.status === "applied")
    ? "applied"
    : links.some((l) => l.status === "proposed")
      ? "proposed"
      : links.some((l) => l.status === "not_delivered")
        ? "not_delivered"
        : "skipped";
  if (grow) {
    action("links", {
      status: linkStatus,
      reason: links.length === 0 ? "no related page of the site to link from" : linkStatus === "skipped" ? "no link fitted the site's pages" : null,
      before: null,
      after: links.filter((l) => l.anchor).map((l) => `${l.fromTitle}: "${l.anchor}"`).join("; ") || null,
    });
    if (plan.actions.includes("faq")) {
      action("faq", {
        status: faqItems.length > 0 && faqAdded > 0 ? (takesUpdate ? bodyStatus : "proposed") : "skipped",
        reason: faqItems.length === 0 ? faqSkipped.join("; ") || "the article answers none of the other searches" : bodyStatus === "held" ? deliveryError : faqSkipped.length > 0 ? `skipped ${faqSkipped.join("; ")}` : null,
        before: null,
        after: faqItems.map((f) => `${f.question} ${f.answer}`).join("\n") || null,
      });
    } else {
      action("faq", { status: "not_needed", reason: "no other search with enough impressions", before: null, after: null });
    }
  }

  const statuses = grow ? actions.map((a) => a.status) : [...links.map((l) => l.status), actions[0]?.status ?? "skipped"];
  const changed = statuses.filter((s) => s === "applied" || s === "proposed" || s === "not_delivered");
  const titleLanded = titleStatus === "applied" || !takesUpdate;
  const common = {
    links,
    actions,
    old_title: oldMetaTitle,
    new_title: newMetaTitle,
    old_meta_description: oldDescription,
    new_meta_description: newDescription,
    old_headline: canonical.title,
    new_headline: newHeadline && titleLanded ? newHeadline : null,
    detail: {
      plan: plan.why,
      title: metaTitle && !metaTitle.ok ? metaTitle.reason : null,
      metaDescription: description && !description.ok ? description.reason : null,
      destination: integration ? integration.type : null,
    },
  };
  if (changed.length === 0) {
    const held = statuses.includes("held");
    await finish(ctx.supabase, row, {
      ...common,
      status: "skipped",
      skip_reason: held ? `Held by the fact gate: ${deliveryError ?? "a change added a claim"}.` : "Nothing acceptable to change: no link fitted and no title, answer or question passed the checks.",
    });
    return { status: "skipped" };
  }
  if (statuses.includes("proposed")) {
    await finish(ctx.supabase, row, { ...common, status: "proposed" });
    return { status: "proposed" };
  }
  if (statuses.includes("applied")) {
    await finish(ctx.supabase, row, { ...common, status: "applied", applied_by: "platform", applied_at: now.toISOString() });
    return { status: "applied" };
  }
  await finish(ctx.supabase, row, { ...common, status: "failed", skip_reason: "The site refused every update." });
  return { status: "failed" };
}
