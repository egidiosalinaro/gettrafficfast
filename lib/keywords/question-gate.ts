import type { SupabaseClient } from "@supabase/supabase-js";
import { createBudget } from "@/lib/agents/contract";
import { MAX_QUESTIONS_JUDGED, questionRelevanceAgent } from "@/lib/agents/question-relevance";
import { runAgent, supabaseRecorder } from "@/lib/agents/runner";
import { readAllRows } from "@/lib/supabase/read-all";
import { QUESTION_SOURCE } from "./questions";

/**
 * The gate between a question asked in a public thread and the site's
 * calendar (docs/AUTOPILOT.md, "Only questions this site's buyer would
 * search"). Discovery judges a thread for whether it is worth a REPLY; that
 * says nothing about whether its title is worth an ARTICLE, and Autopilot
 * was scheduling titles nobody could understand without the thread, or that
 * only shared a word with the niche.
 *
 * Autopilot adds a question to the pool, and puts one from the pool on the
 * calendar, only with a stored `relevant` verdict. It fails closed: a
 * question not judged (no verdict yet, the model refused, the table cannot
 * be read) waits. A person's own scheduling does not pass here: it is their
 * decision.
 *
 * Cost: a question is judged once per site, the verdict kept in
 * `question_verdicts`; one fast-tier call judges up to
 * MAX_QUESTIONS_JUDGED, and the sweep makes at most two a site a day.
 */

/** The ceiling of one judging call; it costs a fraction of a cent. */
export const JUDGE_BUDGET_USD = 0.02;

const VERDICTS_TABLE = "question_verdicts";

/** Whether each judged question is relevant to the site, by `questionKey`. */
export type QuestionVerdicts = Map<string, boolean>;

/** One question, however it was typed: lower case, spaces collapsed. */
export function questionKey(question: string): string {
  return question.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Whether Autopilot may schedule a pool topic: anything that is not a question, and a question judged relevant. Pure. */
export function passesQuestionGate(topic: { keyword: string; source: unknown }, verdicts: ReadonlyMap<string, boolean>): boolean {
  return topic.source !== QUESTION_SOURCE || verdicts.get(questionKey(topic.keyword)) === true;
}

/** The site's stored verdicts. Throws when they cannot be read: the caller lets no question through. */
export async function loadQuestionVerdicts(supabase: SupabaseClient, businessId: string): Promise<QuestionVerdicts> {
  const rows = await readAllRows(
    (from, to) =>
      supabase
        .from(VERDICTS_TABLE)
        .select("question, relevant")
        .eq("business_id", businessId)
        .order("question", { ascending: true })
        .range(from, to),
    { label: "question verdicts" }
  );
  return new Map(rows.map((row) => [String(row.question), row.relevant === true]));
}

export interface JudgedSite {
  id: string;
  userId: string;
  name: string | null;
  niche: string | null;
  description: string | null;
}

/** Judges questions, stores the verdicts, and returns the ones now known. */
export type QuestionJudge = (questions: readonly string[]) => Promise<QuestionVerdicts>;

/**
 * The judge of one site: one fast-tier call for the first
 * MAX_QUESTIONS_JUDGED questions given, the rest left for another day. A
 * site that says neither its niche nor what it does gives nothing to judge
 * against: no call, no verdict. A verdict that cannot be stored throws and
 * is not used, or the same question would be paid for every day.
 *
 * The caller checks first that the owner pays and is under the spend
 * ceiling, and that AI work is not paused.
 */
export function questionJudge(supabase: SupabaseClient, site: JudgedSite, now: Date = new Date()): QuestionJudge {
  return async (questions) => {
    const asked = [...new Map(questions.map((q) => [questionKey(q), q.trim()])).values()].filter(Boolean).slice(0, MAX_QUESTIONS_JUDGED);
    if (asked.length === 0 || !(site.niche?.trim() || site.description?.trim())) return new Map();
    const { verdicts } = await runAgent(
      questionRelevanceAgent,
      { business: { name: site.name, niche: site.niche, description: site.description }, questions: asked },
      {
        userId: site.userId,
        businessId: site.id,
        language: "en",
        runId: `question-gate:${site.id}:${now.toISOString().slice(0, 10)}`,
        budget: createBudget(JUDGE_BUDGET_USD),
      },
      supabaseRecorder(supabase)
    );
    if (verdicts.length === 0) return new Map();
    const rows = verdicts.map((v) => ({
      business_id: site.id,
      user_id: site.userId,
      question: questionKey(v.question),
      relevant: v.selfContained && v.buyerWouldSearch,
      self_contained: v.selfContained,
      buyer_would_search: v.buyerWouldSearch,
      reason: v.reason || null,
      judged_at: now.toISOString(),
    }));
    const { error } = await supabase.from(VERDICTS_TABLE).upsert(rows, { onConflict: "business_id,question" });
    if (error) throw new Error(`question verdicts: ${error.message}`);
    return new Map(rows.map((row) => [row.question, row.relevant]));
  };
}
