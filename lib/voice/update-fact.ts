import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createBudget } from "@/lib/agents/contract";
import { factUpdateAgent } from "@/lib/agents/fact-update";
import { runAgent, supabaseRecorder } from "@/lib/agents/runner";
import { inRequestBillingRefusal } from "@/lib/llm-billing-refusal";
import { llmFailureKind } from "@/lib/providers/llm/types";
import { NOT_THERE, factDateLabel, sentenceOf, storedVoice, writeVoice } from "./about-you";
import { ABOUT_YOU_MAX } from "./settings";
import { datesIn, factKey, factSentences } from "./staleness";

/**
 * "What changed?" on Today's "Still true?" card (2026-12-01): the person
 * says in their own words what is true now ("now I'm in Lisbon since
 * November"), and About you is rewritten so the new information replaces
 * the stale sentence, or merges with it, coherently with the rest.
 *
 * In order: About you is read strictly through the person's client (RLS
 * and `business_id` prove it is theirs) and the sentence must still be in
 * it; ONE model call rewrites the text (`fact-update`, $0.02 budget,
 * recorded in `agent_runs`); code judges what came back (`checkFactRewrite`):
 * the stale sentence gone, at most a few others touched, the limit kept;
 * About you is read again and the rewrite saved only when nobody changed it
 * in between; the save is the one a Settings edit makes (`writeVoice`), so
 * a dated sentence it wrote counts as confirmed today (`confirmWritten`)
 * and the card goes.
 *
 * Nothing is saved when any step fails: About you stays as it was, and the
 * card keeps what the person typed, with Settings → Voice beside it.
 * The screen's route and `update_about_you_fact` call it. docs/VOICE.md,
 * "What changed".
 */

/** Ceiling on the one call: rewriting 2,000 characters costs well under a cent. */
export const FACT_UPDATE_BUDGET_USD = 0.02;

/** The most sentences of About you, the stale one included, a rewrite may change or remove. */
export const FACT_UPDATE_MAX_TOUCHED = 3;

export const FACT_UPDATE_FAILED_MESSAGE = "The rewrite failed, so About you is unchanged. Try again, or edit it in Settings → Voice.";
export const FACT_UPDATE_UNAVAILABLE_MESSAGE =
  "The AI provider did not answer, so About you is unchanged. Try again in a minute, or edit it in Settings → Voice.";
export const FACT_UPDATE_CHANGED_MESSAGE =
  "About you changed while it was being rewritten, so nothing was saved. Try again, or edit it in Settings → Voice.";

export type FactRewriteCheck =
  | {
      ok: true;
      aboutYou: string;
      /** The sentences the rewrite wrote that About you did not have: what the person is shown. */
      written: string[];
      /** The sentences it changed or removed, the stale one included. */
      removed: string[];
    }
  | { ok: false; error: string };

/**
 * Whether a rewrite of About you is the update it was asked for, judged by
 * code and not by the model: the stale sentence is no longer there word for
 * word, no more than `FACT_UPDATE_MAX_TOUCHED` sentences of the old text
 * were changed or removed, and it fits in `ABOUT_YOU_MAX`. Sentences are
 * compared by `factKey`, as confirmations are.
 */
export function checkFactRewrite(before: string, sentence: string, rewritten: string): FactRewriteCheck {
  const aboutYou = rewritten.trim();
  if (!aboutYou) return { ok: false, error: FACT_UPDATE_FAILED_MESSAGE };
  if (aboutYou.length > ABOUT_YOU_MAX) {
    return {
      ok: false,
      error: `With this change About you would be over ${ABOUT_YOU_MAX.toLocaleString("en-US")} characters, so nothing was saved. Make room in Settings → Voice.`,
    };
  }
  const oldSentences = factSentences(before);
  const newSentences = factSentences(aboutYou);
  const oldKeys = new Set(oldSentences.map(factKey));
  const newKeys = new Set(newSentences.map(factKey));
  if (newKeys.has(factKey(sentence))) {
    return { ok: false, error: "The rewrite kept the old sentence, so nothing was saved. Say what changed in other words, or edit it in Settings → Voice." };
  }
  const removed = oldSentences.filter((s) => !newKeys.has(factKey(s)));
  if (removed.length > FACT_UPDATE_MAX_TOUCHED) {
    return { ok: false, error: "The rewrite changed more of About you than this fact, so nothing was saved. Edit it in Settings → Voice." };
  }
  const written = newSentences.filter((s) => !oldKeys.has(factKey(s)));
  return { ok: true, aboutYou, written, removed };
}

export type UpdateAboutYouFactResult =
  | {
      ok: true;
      aboutYou: string;
      /** The new sentences, as written in About you. */
      written: string[];
      /** The sentences changed or removed, the stale one included. */
      removed: string[];
      /** The day the written sentences count as confirmed; null when none carries a date (then it is never asked about). */
      confirmedOn: string | null;
    }
  | { ok: false; status: 404 | 409 | 500 | 503; error: string };

function log(level: "warn" | "error", fields: Record<string, unknown>) {
  const line = JSON.stringify({ level, event: "voice.update_fact", ...fields });
  if (level === "error") console.error(line);
  else console.warn(line);
}

export async function updateAboutYouFact(input: {
  /** The person's client: both reads and the write go through RLS. */
  supabase: SupabaseClient;
  /** Builds the service role: the agent run record and a billing refusal. */
  admin: () => SupabaseClient;
  userId: string;
  businessId: string;
  /** The stale sentence, as the card quotes it. */
  sentence: string;
  /** What changed, in the person's words. */
  update: string;
  /** Who asked, for the billing record. */
  source: string;
  signal?: AbortSignal;
  now?: Date;
}): Promise<UpdateAboutYouFactResult> {
  const { supabase, userId, businessId } = input;
  const now = input.now ?? new Date();
  const stored = await storedVoice(supabase, userId, businessId);
  if (!stored.ok) return stored;
  const before = stored.settings.aboutYou;
  const sentence = sentenceOf(before, input.sentence);
  if (sentence === null) return { ok: false, status: 409, error: NOT_THERE };

  let rewritten: string;
  try {
    const result = await runAgent(
      factUpdateAgent,
      { aboutYou: before, sentence, update: input.update, today: factDateLabel(now), notes: stored.settings.instructions },
      { userId, businessId, language: "en", runId: randomUUID(), budget: createBudget(FACT_UPDATE_BUDGET_USD), signal: input.signal },
      // agent_runs has no insert policy for users: the run is recorded by
      // the service role, with the user and the site on the row.
      supabaseRecorder(input.admin())
    );
    rewritten = result.aboutYou;
  } catch (error) {
    const refused = await inRequestBillingRefusal(input.admin, error, input.source);
    if (refused) return refused;
    const message = error instanceof Error ? error.message : String(error);
    log("error", { outcome: "rewrite_failed", business_id: businessId, error: message.slice(0, 500) });
    if (llmFailureKind(message) === "unavailable") return { ok: false, status: 503, error: FACT_UPDATE_UNAVAILABLE_MESSAGE };
    return { ok: false, status: 500, error: FACT_UPDATE_FAILED_MESSAGE };
  }

  const checked = checkFactRewrite(before, sentence, rewritten);
  if (!checked.ok) {
    log("warn", { outcome: "rewrite_refused", business_id: businessId, reason: checked.error });
    return { ok: false, status: 409, error: checked.error };
  }

  // The call took seconds: a Settings save in between is not overwritten.
  const fresh = await storedVoice(supabase, userId, businessId);
  if (!fresh.ok) return fresh;
  if (fresh.settings.aboutYou !== before) return { ok: false, status: 409, error: FACT_UPDATE_CHANGED_MESSAGE };

  const written = await writeVoice(supabase, userId, businessId, fresh.settings, { aboutYou: checked.aboutYou }, now);
  if (!written.ok) return written;
  const dated = checked.written.some((s) => datesIn(s, now).length > 0);
  return {
    ok: true,
    aboutYou: checked.aboutYou,
    written: checked.written,
    removed: checked.removed,
    confirmedOn: dated ? now.toISOString().slice(0, 10) : null,
  };
}
