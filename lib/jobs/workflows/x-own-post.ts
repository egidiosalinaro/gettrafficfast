import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createBudget } from "@/lib/agents/contract";
import { runAgent, supabaseRecorder } from "@/lib/agents/runner";
import { xOwnPostAgent } from "@/lib/agents/x-own-post";
import { domainOf } from "@/lib/providers/serp/types";
import { X_POST_LIMIT, auditProblem, auditXPost, prepareXPost } from "@/lib/x-posts/gate";
import { X_POST_DRAFT_TTL_MS, X_POST_KINDS, kindOrder, type XPostKind } from "@/lib/x-posts/kinds";
import { availableKinds, loadXPostMaterial } from "@/lib/x-posts/material";
import { X_POST_DRAFTS_TABLE } from "@/lib/x-posts/store";
import { parseVoiceSettings, voiceForWriter } from "@/lib/voice/settings";
import type { Workflow } from "@/lib/jobs/types";
import { loadBusiness } from "./placement-discovery";

/**
 * The day's posts of the site's own on X, as a durable job (docs/X_POSTS.md).
 *
 *   draft — for each of the day's slots not written yet (the site's
 *           `xPostsPerDay`, 1 by default, read again here so a change made
 *           since the cron counts): the material (lib/x-posts/material.ts),
 *           the kind (`kindOrder`: consecutive days differ, a kind with no
 *           material passes to the next), ONE model call
 *           (lib/agents/x-own-post.ts), the deterministic check
 *           (lib/x-posts/gate.ts), and the row. A draft the check stops is
 *           not rewritten (one call per draft, the cost stated in the docs):
 *           the day's row says why instead, and its material is not used
 *           again for 30 days. A day with no material at all is a row too,
 *           with the reason, so Today says why there is no post.
 *
 * Idempotent: one row per site, day and slot (a unique key). A retried job
 * skips the slots already written; two jobs racing write one row each slot.
 * Nothing is posted: each draft waits on Today for a person's press.
 */

export const X_OWN_POST = "x-own-post";

/** Model dollars per draft, a ceiling: one short quality-tier call fits several times over. The budget throws past it. */
export const X_OWN_POST_BUDGET_USD_PER_DRAFT = 0.05;

/** What Today says when the day has nothing to make a post from. */
export const NO_MATERIAL_NOTE =
  "No post today: nothing new to make one from. No article was published in the last 3 days, and every fact, question and reply that did well was used in the last 30 days. Publish an article, add Facts for articles in Settings → Voice, or post a few replies.";

export function blockedNote(problem: string): string {
  return `No post today: the draft GTF wrote did not pass the check, so it was not kept. ${problem}`.trim();
}

interface Input {
  businessId: string;
  forDay: string;
  slots: number;
}

function readInput(input: Record<string, unknown>): Input {
  const businessId = typeof input.businessId === "string" ? input.businessId : "";
  const forDay = typeof input.forDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.forDay) ? input.forDay : "";
  const slots = typeof input.slots === "number" && Number.isInteger(input.slots) ? Math.max(0, Math.min(3, input.slots)) : 1;
  if (!businessId || !forDay) throw new Error(`${X_OWN_POST} needs businessId and forDay`);
  return { businessId, forDay, slots };
}

type Row = Record<string, unknown>;

async function connectedUsername(supabase: SupabaseClient, userId: string, businessId: string): Promise<string | null> {
  const { data } = await supabase
    .from("x_posting_connections")
    .select("username, status")
    .eq("business_id", businessId)
    .eq("user_id", userId)
    .maybeSingle();
  const row = data as Row | null;
  return row && typeof row.username === "string" && row.status === "connected" ? row.username : null;
}

/** Inserts a row; a slot another run already wrote counts as written. */
async function insertDraft(supabase: SupabaseClient, row: Row): Promise<"written" | "exists"> {
  const { error } = await supabase.from(X_POST_DRAFTS_TABLE).insert(row);
  if (!error) return "written";
  if (error.code === "23505") return "exists";
  throw new Error(`x_post_drafts insert: ${error.message}`);
}

export const xOwnPostWorkflow: Workflow = {
  type: X_OWN_POST,
  steps: [
    {
      name: "draft",
      async run(ctx) {
        const { businessId, forDay, slots: asked } = readInput(ctx.input);
        const now = new Date();
        const business = await loadBusiness(ctx.supabase, businessId);
        if (!business) return { skipped: "business not found" };
        const userId = business.user_id;
        const domain = business.website_url ? domainOf(business.website_url) : null;
        const language = business.content_language ?? "en";
        const voice = parseVoiceSettings(business.voice_settings);
        const slots = Math.min(asked, voice.xPostsPerDay);
        if (slots === 0) return { skipped: "off for this site" };
        if (!(await connectedUsername(ctx.supabase, userId, businessId))) return { skipped: "no connected X account" };

        const { data: existing } = await ctx.supabase
          .from(X_POST_DRAFTS_TABLE)
          .select("slot, kind, source_key")
          .eq("business_id", businessId)
          .eq("for_day", forDay);
        const done = new Set(((existing ?? []) as Row[]).map((r) => Number(r.slot)));
        const usedToday = new Set(((existing ?? []) as Row[]).map((r) => r.kind).filter((k): k is XPostKind => (X_POST_KINDS as readonly string[]).includes(String(k))));
        const open = Array.from({ length: slots }, (_, i) => i).filter((slot) => !done.has(slot));
        if (open.length === 0) return { skipped: "already drafted" };

        const { data: last } = await ctx.supabase
          .from(X_POST_DRAFTS_TABLE)
          .select("kind, body")
          .eq("business_id", businessId)
          .lt("for_day", forDay)
          .not("kind", "is", null)
          .order("created_at", { ascending: false })
          .limit(1);
        const lastRow = ((last ?? []) as Row[])[0];
        const previous = (X_POST_KINDS as readonly string[]).includes(String(lastRow?.kind)) ? (lastRow!.kind as XPostKind) : null;
        let previousText = typeof lastRow?.body === "string" ? lastRow.body : null;

        const material = await loadXPostMaterial(ctx.supabase, { businessId, articleFacts: voice.articleFacts, now, day: forDay });
        const budget = createBudget(X_OWN_POST_BUDGET_USD_PER_DRAFT * open.length);
        const recorder = supabaseRecorder(ctx.supabase);
        const runId = randomUUID();
        const outcome = { written: 0, blocked: 0, none: 0, kinds: [] as string[] };

        for (const slot of open) {
          const available = availableKinds(material.byKind);
          for (const kind of X_POST_KINDS) {
            const m = material.byKind[kind];
            if (m && material.usedKeys.has(m.sourceKey)) available.delete(kind);
          }
          const order = kindOrder({ previous, usedToday, available });
          const base = { user_id: userId, business_id: businessId, for_day: forDay, slot, job_id: ctx.job.id };
          if (order.length === 0) {
            await insertDraft(ctx.supabase, { ...base, status: "none", note: NO_MATERIAL_NOTE });
            outcome.none += 1;
            // Nothing left for a later slot either.
            break;
          }
          const kind = order[0];
          const m = material.byKind[kind]!;
          const maxChars = m.linkUrl ? X_POST_LIMIT - 25 : X_POST_LIMIT;
          const written = await runAgent(
            xOwnPostAgent,
            {
              business: { name: business.name || domain || "this site", domain: domain || null, niche: business.niche },
              kind,
              sources: m.sources,
              voice: voiceForWriter(voice),
              language,
              maxChars,
              previousText,
            },
            { userId, businessId, jobId: ctx.job.id, language, runId, budget, signal: ctx.signal },
            recorder
          );
          const prepared = prepareXPost(written.text, { linkUrl: m.linkUrl });
          const gateCtx = { kind, sources: m.sources, aboutYou: voice.aboutYou, articleFacts: voice.articleFacts, linkUrl: m.linkUrl };
          const audit = auditXPost(prepared.body, written.claims, gateCtx, prepared.removedTells);
          const common = { ...base, kind, source_key: m.sourceKey, sources: m.sources, claims: written.claims, audit };
          if (audit.status !== "passed") {
            await insertDraft(ctx.supabase, { ...common, status: "none", note: blockedNote(auditProblem(audit)) });
            outcome.blocked += 1;
          } else {
            const result = await insertDraft(ctx.supabase, {
              ...common,
              body: prepared.body,
              link_url: m.linkUrl,
              status: "ready",
              expires_at: new Date(now.getTime() + X_POST_DRAFT_TTL_MS).toISOString(),
            });
            if (result === "written") outcome.written += 1;
            previousText = prepared.body;
          }
          usedToday.add(kind);
          material.usedKeys.add(m.sourceKey);
          outcome.kinds.push(kind);
        }
        return outcome;
      },
    },
  ],
};
