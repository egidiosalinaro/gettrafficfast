"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { xLength } from "@/lib/placements/audit";
import type { PostOfTheDay as PostOfTheDayData, XPostDraftView } from "@/lib/x-posts/store";
import { BusyLabel, Problem } from "@/components/placements/ui";

/**
 * "Post of the day" on Today (2026-12-05, docs/X_POSTS.md): the post GTF
 * drafted for the site's own X account, first in Also today. Three actions,
 * each the route its tool shares: Post on X (one press, one post, from the
 * connected account: `post_on_x` with postDraftId), Edit (the person's
 * words, `edit_x_post_draft`) and Skip (`skip_x_post_draft`). GTF never posts
 * it on its own; a draft not posted expires 48 hours after it was written.
 * With no draft and a reason for it (nothing to make one from, or the
 * check stopped it), one muted line says why; with neither, nothing.
 */

const PRIMARY =
  "relative inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50";
const SECONDARY =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground hover:bg-muted/60 disabled:opacity-50";

/** X's limit when the account's plan is unknown. */
const LIMIT = 280;

/** "Expires in 31 h": how long the draft still waits. */
export function expiresLine(expiresAt: string | null, now: number): string | null {
  if (!expiresAt) return null;
  const hours = Math.ceil((Date.parse(expiresAt) - now) / 3_600_000);
  if (!Number.isFinite(hours) || hours <= 0) return null;
  return hours <= 1 ? "Expires within the hour" : `Expires in ${hours} h`;
}

/** What one action answered: the draft as it is now, or the sentence to show. */
type Outcome = { ok: true; draft: XPostDraftView; url?: string } | { ok: false; error: string };

async function call(url: string, init: RequestInit): Promise<Outcome> {
  try {
    const response = await fetch(url, init);
    const payload = (await response.json().catch(() => ({}))) as { draft?: XPostDraftView; url?: string; error?: string };
    if (!response.ok || !payload.draft) return { ok: false, error: payload.error ?? "That did not work. Try again." };
    return { ok: true, draft: payload.draft, url: payload.url };
  } catch {
    return { ok: false, error: "Network error. Try again." };
  }
}

export function PostOfTheDay({ data, now }: { data: PostOfTheDayData; now: number }) {
  if (data.drafts.length === 0) {
    if (!data.note) return null;
    return (
      <article data-also="x_post_none" className="flex flex-col gap-1 rounded-xl border border-dashed border-border bg-card p-4">
        <span className="text-xs font-semibold text-muted-foreground">Post of the day</span>
        <p className="text-sm text-muted-foreground">{data.note}</p>
      </article>
    );
  }
  return (
    <>
      {data.drafts.map((draft) => (
        <PostDraftCard key={draft.id} initial={draft} now={now} />
      ))}
    </>
  );
}

export function PostDraftCard({ initial, now }: { initial: XPostDraftView; now: number }) {
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(initial.body);
  const [busy, setBusy] = useState<"post" | "save" | "skip" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (kind: "post" | "save" | "skip") => {
    setBusy(kind);
    setError(null);
    const outcome =
      kind === "post"
        ? await call(`/api/x-post-drafts/${draft.id}/post`, { method: "POST" })
        : kind === "skip"
          ? await call(`/api/x-post-drafts/${draft.id}/skip`, { method: "POST" })
          : await call(`/api/x-post-drafts/${draft.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ text }),
            });
    setBusy(null);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    setDraft(outcome.draft);
    setText(outcome.draft.body);
    if (kind === "save") setEditing(false);
  };

  if (draft.status === "skipped") return null;

  const source = draft.sources[0];
  const count = xLength(text);
  const over = count > LIMIT;
  const expires = expiresLine(draft.expiresAt, now);

  if (draft.status === "posted") {
    return (
      <article data-also="x_post" data-state="posted" className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
        <span className="text-xs font-semibold text-muted-foreground">Post of the day · posted on X</span>
        <p className="whitespace-pre-line text-[15px] leading-snug">{draft.body}</p>
        {draft.postedUrl && (
          <a href={draft.postedUrl} target="_blank" rel="noopener noreferrer" className={SECONDARY}>
            Open on X <ExternalLink className="ml-1.5 h-4 w-4" aria-hidden="true" />
          </a>
        )}
      </article>
    );
  }

  return (
    <article data-also="x_post" data-state={draft.status} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-muted-foreground">Post of the day · {draft.kindLabel}</span>
        {expires && <span className="text-xs text-muted-foreground">{expires}</span>}
      </div>
      {editing ? (
        <label className="flex flex-col gap-1">
          <span className="sr-only">Your post</span>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={5}
            className="w-full rounded-lg border border-border bg-background p-2 text-[15px] leading-snug"
          />
          <span className={over ? "text-xs text-red-700 dark:text-red-400" : "text-xs text-muted-foreground"}>
            {count} of {LIMIT} characters, as X counts them
          </span>
        </label>
      ) : (
        <p className="whitespace-pre-line text-[15px] leading-snug">{draft.body}</p>
      )}
      {source && (
        <p className="text-xs text-muted-foreground">
          Made from:{" "}
          {source.url ? (
            <a href={source.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
              {source.label}
            </a>
          ) : (
            source.label
          )}
          . GTF posts it only when you press Post on X.
        </p>
      )}
      <div className="mt-0.5 flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            <button type="button" disabled={busy !== null || over || !text.trim()} onClick={() => void run("save")} className={PRIMARY}>
              <BusyLabel busy={busy === "save"}>Save</BusyLabel>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setEditing(false);
                setText(draft.body);
              }}
              className={SECONDARY}
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={busy !== null || draft.status !== "ready"} onClick={() => void run("post")} className={PRIMARY}>
              <BusyLabel busy={busy === "post"}>Post on X</BusyLabel>
            </button>
            <button type="button" disabled={busy !== null || draft.status !== "ready"} onClick={() => setEditing(true)} className={SECONDARY}>
              Edit
            </button>
            <button type="button" disabled={busy !== null || draft.status !== "ready"} onClick={() => void run("skip")} className={SECONDARY}>
              <BusyLabel busy={busy === "skip"}>Skip</BusyLabel>
            </button>
          </>
        )}
      </div>
      {error && <Problem>{error}</Problem>}
    </article>
  );
}
