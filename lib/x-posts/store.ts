import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { xLength } from "@/lib/placements/audit";
import { postStandaloneOnX, type PostReplyOnXResult } from "@/lib/placements/x-post";
import type { XOAuthClient } from "@/lib/providers/x/oauth";
import { parseVoiceSettings } from "@/lib/voice/settings";
import { X_POST_LIMIT, auditXPost, type XPostAudit, type XPostClaim, type XPostSource } from "./gate";
import { X_POST_DRAFTS_TABLE, X_POST_KINDS, X_POST_KIND_LABELS, type XPostKind } from "./kinds";

/**
 * The site's own X post drafts (`x_post_drafts`, docs/X_POSTS.md): read,
 * edited, skipped and posted. Every function here is what both the screen's
 * route and the tool call (AGENTS.md §20), through the caller's client: RLS
 * (or the owner-scoped service role of a key) is the access control,
 * `business_id` the scope. Posting reads the connection's tokens and the
 * platform's X ledger with `admin`, narrowed by user and site, as the reply
 * path does (lib/placements/x-post.ts).
 *
 * GTF never posts a draft on its own: `postXPostDraft` runs on one press of
 * Post on X, or on the person's yes to their agent (`post_on_x` with
 * `postDraftId`, confirm: true). The row is claimed ('posting') before X is
 * called, so a double press or two agents make one post; a post X refuses
 * gives the claim back.
 */

export { X_POST_DRAFTS_TABLE };

export const X_POST_DRAFT_STATUSES = ["ready", "posting", "posted", "skipped", "expired"] as const;
export type XPostDraftStatus = (typeof X_POST_DRAFT_STATUSES)[number];

const COLUMNS =
  "id, for_day, slot, kind, body, link_url, sources, claims, audit, status, note, expires_at, edited_at, skipped_at, posted_at, posted_url, impressions, likes, replies, reposts, metrics_day, created_at";

export const XPostDraftView = z.object({
  id: z.string(),
  kind: z.enum(X_POST_KINDS).describe("article: announces a new article, with its link; fact: one point from the site's articles or Facts for articles; question: answers a question people ask in the niche; lesson: the idea of a reply on X that did well."),
  kindLabel: z.string(),
  body: z.string().describe("The post exactly as it would go out."),
  linkUrl: z.string().nullable().describe("The article's link, on an announcement; null otherwise."),
  sources: z
    .array(z.object({ id: z.string(), type: z.string(), label: z.string(), url: z.string().nullable() }))
    .describe("The material the post was made from: every factual claim rests on one of these."),
  forDay: z.string().describe("The UTC day it was drafted for."),
  status: z.enum(X_POST_DRAFT_STATUSES).describe("ready: waits for Post on X, Edit or Skip; posting: being posted now; posted; skipped; expired (not posted within 48 hours)."),
  expiresAt: z.string().nullable(),
  editedAt: z.string().nullable(),
  postedAt: z.string().nullable(),
  postedUrl: z.string().nullable().describe("The post on X, once posted."),
  metrics: z
    .object({
      day: z.string(),
      views: z.number().nullable(),
      likes: z.number().nullable(),
      replies: z.number().nullable(),
      reposts: z.number().nullable(),
    })
    .nullable()
    .describe("X's public counters on one day (the newest read), for a posted draft; null until read. A number X did not return is null, not 0."),
});
export type XPostDraftView = z.infer<typeof XPostDraftView>;

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function count(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The status a reader sees: a ready draft past its time reads as expired, whether or not the sweep has marked it yet. */
export function effectiveStatus(status: string, expiresAt: string | null, now: Date): XPostDraftStatus {
  const known = (X_POST_DRAFT_STATUSES as readonly string[]).includes(status) ? (status as XPostDraftStatus) : "expired";
  if (known === "ready" && expiresAt && Date.parse(expiresAt) <= now.getTime()) return "expired";
  return known;
}

export function mapXPostDraft(row: Row, now: Date): XPostDraftView {
  const kind = (X_POST_KINDS as readonly string[]).includes(String(row.kind)) ? (row.kind as XPostKind) : "fact";
  const sources = Array.isArray(row.sources) ? (row.sources as Row[]) : [];
  const metricsDay = str(row.metrics_day);
  return {
    id: String(row.id),
    kind,
    kindLabel: X_POST_KIND_LABELS[kind],
    body: str(row.body) ?? "",
    linkUrl: str(row.link_url),
    sources: sources.map((s) => ({ id: String(s.id ?? ""), type: String(s.type ?? ""), label: String(s.label ?? ""), url: str(s.url) })),
    forDay: String(row.for_day ?? "").slice(0, 10),
    status: effectiveStatus(String(row.status ?? ""), str(row.expires_at), now),
    expiresAt: str(row.expires_at),
    editedAt: str(row.edited_at),
    postedAt: str(row.posted_at),
    postedUrl: str(row.posted_url),
    metrics: metricsDay
      ? { day: metricsDay.slice(0, 10), views: count(row.impressions), likes: count(row.likes), replies: count(row.replies), reposts: count(row.reposts) }
      : null,
  };
}

export type XPostDraftFilter = "ready" | "posted" | "all";

/** The site's drafts, newest first; null when the table cannot be read (unknown, not empty). */
export async function listXPostDrafts(
  supabase: SupabaseClient,
  businessId: string,
  options: { status?: XPostDraftFilter; limit?: number; now?: Date } = {}
): Promise<XPostDraftView[] | null> {
  const now = options.now ?? new Date();
  const filter = options.status ?? "all";
  let query = supabase
    .from(X_POST_DRAFTS_TABLE)
    .select(COLUMNS)
    .eq("business_id", businessId)
    .neq("status", "none")
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 20);
  if (filter === "ready") query = query.eq("status", "ready").gt("expires_at", now.toISOString());
  if (filter === "posted") query = query.eq("status", "posted");
  try {
    const { data, error } = await query;
    if (error) return null;
    return ((data ?? []) as Row[]).map((row) => mapXPostDraft(row, now));
  } catch {
    return null;
  }
}

/** "Post of the day" on Today: the drafts waiting, and why there is none when the day's job found no material. */
export const PostOfTheDay = z.object({
  drafts: z.array(XPostDraftView).describe("Drafts waiting for Post on X, Edit or Skip, newest first (at most 3)."),
  note: z.string().nullable().describe("Why there is no post today, when GTF found nothing to make one from; null otherwise."),
});
export type PostOfTheDay = z.infer<typeof PostOfTheDay>;

/** At most this many drafts on Today at once: a day's (3 at most), never a pile. */
const TODAY_MAX = 3;

export async function loadPostOfTheDay(supabase: SupabaseClient, businessId: string, now: Date = new Date()): Promise<PostOfTheDay | null> {
  const drafts = await listXPostDrafts(supabase, businessId, { status: "ready", limit: TODAY_MAX, now });
  if (drafts === null) return null;
  if (drafts.length > 0) return { drafts, note: null };
  const day = now.toISOString().slice(0, 10);
  try {
    const { data } = await supabase
      .from(X_POST_DRAFTS_TABLE)
      .select("note")
      .eq("business_id", businessId)
      .eq("for_day", day)
      .eq("status", "none")
      .order("slot", { ascending: true })
      .limit(1);
    const note = str(((data ?? []) as Row[])[0]?.note);
    return { drafts: [], note };
  } catch {
    return { drafts: [], note: null };
  }
}

async function loadRow(supabase: SupabaseClient, businessId: string, id: string): Promise<Row | null> {
  const { data, error } = await supabase.from(X_POST_DRAFTS_TABLE).select(COLUMNS).eq("id", id).eq("business_id", businessId).neq("status", "none").maybeSingle();
  if (error || !data) return null;
  return data as Row;
}

export type XPostDraftRefusal = { ok: false; code: "not_found" | "invalid_state" | "invalid_input"; status: 400 | 404 | 409; error: string };
export type XPostDraftResult = { ok: true; draft: XPostDraftView } | XPostDraftRefusal;

const NOT_FOUND: XPostDraftRefusal = { ok: false, code: "not_found", status: 404, error: "That post draft is not one of this site's." };

function notReady(status: XPostDraftStatus): XPostDraftRefusal {
  const why =
    status === "posted" ? "it was posted" : status === "skipped" ? "it was skipped" : status === "posting" ? "it is being posted" : "it expired: drafts wait 48 hours";
  return { ok: false, code: "invalid_state", status: 409, error: `This draft can't be changed any more: ${why}.` };
}

/**
 * Edit: the person's own words replace the draft. They are the author of
 * an edit, so it is saved as written; what X would refuse (empty, over
 * 280 characters as X counts them) is refused here. The checks run again
 * and are stored with it, for the card to show.
 */
export async function editXPostDraft(params: {
  supabase: SupabaseClient;
  businessId: string;
  draftId: string;
  text: string;
  now?: Date;
}): Promise<XPostDraftResult> {
  const now = params.now ?? new Date();
  const text = params.text.trim();
  if (!text) return { ok: false, code: "invalid_input", status: 400, error: "The post has no text." };
  if (xLength(text) > X_POST_LIMIT) {
    return { ok: false, code: "invalid_input", status: 400, error: `${xLength(text)} characters, over X's ${X_POST_LIMIT} (a link counts 23).` };
  }
  const row = await loadRow(params.supabase, params.businessId, params.draftId);
  if (!row) return NOT_FOUND;
  const status = effectiveStatus(String(row.status), str(row.expires_at), now);
  if (status !== "ready") return notReady(status);
  const { data: business } = await params.supabase.from("businesses").select("voice_settings").eq("id", params.businessId).maybeSingle();
  const voice = parseVoiceSettings((business as Row | null)?.voice_settings);
  const audit: XPostAudit = auditXPost(text, (Array.isArray(row.claims) ? row.claims : []) as XPostClaim[], {
    kind: (row.kind as XPostKind) ?? "fact",
    sources: (Array.isArray(row.sources) ? row.sources : []) as XPostSource[],
    aboutYou: voice.aboutYou,
    articleFacts: voice.articleFacts,
    linkUrl: str(row.link_url),
  });
  const { data, error } = await params.supabase
    .from(X_POST_DRAFTS_TABLE)
    .update({ body: text, edited_at: now.toISOString(), audit: { ...audit, editedByPerson: true }, updated_at: now.toISOString() })
    .eq("id", params.draftId)
    .eq("business_id", params.businessId)
    .eq("status", "ready")
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, code: "invalid_state", status: 409, error: error.message };
  if (!data) return notReady("posting");
  return { ok: true, draft: mapXPostDraft(data as Row, now) };
}

/** Skip: the draft leaves Today; nothing is posted. */
export async function skipXPostDraft(params: { supabase: SupabaseClient; businessId: string; draftId: string; now?: Date }): Promise<XPostDraftResult> {
  const now = params.now ?? new Date();
  const row = await loadRow(params.supabase, params.businessId, params.draftId);
  if (!row) return NOT_FOUND;
  const status = effectiveStatus(String(row.status), str(row.expires_at), now);
  if (status === "skipped") return { ok: true, draft: mapXPostDraft(row, now) };
  if (status !== "ready") return notReady(status);
  const { data, error } = await params.supabase
    .from(X_POST_DRAFTS_TABLE)
    .update({ status: "skipped", skipped_at: now.toISOString(), updated_at: now.toISOString() })
    .eq("id", params.draftId)
    .eq("business_id", params.businessId)
    .eq("status", "ready")
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, code: "invalid_state", status: 409, error: error.message };
  if (!data) return notReady("posting");
  return { ok: true, draft: mapXPostDraft(data as Row, now) };
}

export type PostXPostDraftResult =
  | { ok: true; draft: XPostDraftView; url: string; username: string }
  | XPostDraftRefusal
  | Extract<PostReplyOnXResult, { ok: false }>;

/**
 * Post on X: one press, one post, from the site's connected account, through
 * the same metered path as every post (`postStandaloneOnX`: the platform's
 * X ledger and monthly cap). The stored text goes out.
 */
export async function postXPostDraft(params: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  userId: string;
  businessId: string;
  draftId: string;
  now?: Date;
  oauthClient?: XOAuthClient | null;
  fetchImpl?: typeof fetch;
}): Promise<PostXPostDraftResult> {
  const now = params.now ?? new Date();
  const row = await loadRow(params.supabase, params.businessId, params.draftId);
  if (!row) return NOT_FOUND;
  const status = effectiveStatus(String(row.status), str(row.expires_at), now);
  if (status !== "ready") return notReady(status);
  const body = str(row.body);
  if (!body || xLength(body) > X_POST_LIMIT) return { ok: false, code: "invalid_state", status: 409, error: "This draft is too long for X: edit it first." };

  // The claim: only while the row is still ready and not expired.
  const { data: claimed, error: claimError } = await params.supabase
    .from(X_POST_DRAFTS_TABLE)
    .update({ status: "posting", updated_at: now.toISOString() })
    .eq("id", params.draftId)
    .eq("business_id", params.businessId)
    .eq("status", "ready")
    .gt("expires_at", now.toISOString())
    .select("id")
    .maybeSingle();
  if (claimError) return { ok: false, code: "invalid_state", status: 409, error: claimError.message };
  if (!claimed) return notReady("posting");

  const result = await postStandaloneOnX({
    admin: params.admin,
    userId: params.userId,
    businessId: params.businessId,
    text: body,
    oauthClient: params.oauthClient,
    fetchImpl: params.fetchImpl,
    now,
  });
  if (!result.ok) {
    await params.supabase
      .from(X_POST_DRAFTS_TABLE)
      .update({ status: "ready", updated_at: new Date().toISOString() })
      .eq("id", params.draftId)
      .eq("business_id", params.businessId)
      .eq("status", "posting");
    return result;
  }
  const { data, error } = await params.supabase
    .from(X_POST_DRAFTS_TABLE)
    .update({
      status: "posted",
      posted_at: now.toISOString(),
      posted_url: result.url,
      x_post_id: result.postId,
      updated_at: now.toISOString(),
    })
    .eq("id", params.draftId)
    .eq("business_id", params.businessId)
    .select(COLUMNS)
    .maybeSingle();
  if (error || !data) {
    // Posted on X all the same: say so with the link, never a failure that invites a second post.
    console.error(JSON.stringify({ level: "error", event: "x_own_post", outcome: "posted_not_recorded", draft_id: params.draftId, error: error?.message ?? "no row" }));
    return {
      ok: true,
      draft: { ...mapXPostDraft(row, now), status: "posted", postedAt: now.toISOString(), postedUrl: result.url },
      url: result.url,
      username: result.username,
    };
  }
  console.log(JSON.stringify({ level: "info", event: "x_own_post", outcome: "posted", business_id: params.businessId }));
  return { ok: true, draft: mapXPostDraft(data as Row, now), url: result.url, username: result.username };
}

/** Marks the ready drafts past their 48 hours as expired. Service role; the daily job calls it. */
export async function expireXPostDrafts(admin: SupabaseClient, now: Date = new Date()): Promise<number> {
  const { data, error } = await admin
    .from(X_POST_DRAFTS_TABLE)
    .update({ status: "expired", updated_at: now.toISOString() })
    .eq("status", "ready")
    .lte("expires_at", now.toISOString())
    .select("id");
  if (error) return 0;
  return (data ?? []).length;
}
