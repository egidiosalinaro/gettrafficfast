"use client";

import { useCallback, useEffect, useState } from "react";
import { History, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineConfirm } from "@/components/ui/inline-confirm";
import { articleDocuments } from "@/lib/content/export";
import type { CanonicalArticle } from "@/lib/content/types";
import { UI_LOCALE } from "@/lib/format";

/**
 * A published article's versions in its modal (docs/LIFECYCLE.md,
 * "Regenerating a live article"):
 *
 *  - New version ready: what a Regenerate wrote, never live by itself. The
 *    live text and the new one side by side, the checks the new one failed,
 *    and two actions: Publish this version (apply_article_revision's
 *    function) or Discard (discard_article_revision's).
 *  - Versions: every archived version, with Restore (restore_article_version's).
 *
 * Reads GET /api/articles/:id/versions; reloads the article after a change.
 */

const TOUCH = "h-11 md:h-8";
const CONFIRM_BUTTON =
  "inline-flex h-11 md:h-8 items-center rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-accent";

interface PendingRevision {
  id: string;
  status: "writing" | "pending" | "failed" | "published" | "discarded";
  createdAt: string;
  title: string | null;
  holdReasons: string[];
  instructions: string | null;
  error: string | null;
  canonical: CanonicalArticle | null;
  content: string | null;
}

interface VersionItem {
  id: string;
  version: number;
  createdAt: string;
  kind: string;
  reason: string | null;
  title: string | null;
}

const KIND_LABEL: Record<string, string> = {
  regenerate: "before a new version was published",
  edit: "before an edit",
  push: "before Push page 3",
  grow: "before GTF improved it for its Google search",
  overlap_fix: "before an overlap fix",
  refresh: "before a refresh",
  restore: "before a restore",
  back_link: "before a link was added",
  other: "earlier",
};

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(UI_LOCALE, { dateStyle: "medium", timeStyle: "short" });
}

export function ArticleVersionsPanel({
  articleId,
  live,
  onChanged,
}: {
  articleId: string;
  /** The document the site shows now, for the side-by-side preview. */
  live: CanonicalArticle | null;
  onChanged?: () => void;
}) {
  const [pending, setPending] = useState<PendingRevision | null>(null);
  const [versions, setVersions] = useState<VersionItem[]>([]);
  const [showVersions, setShowVersions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/articles/${encodeURIComponent(articleId)}/versions`);
      if (!response.ok) return;
      const payload = (await response.json()) as { pendingRevision: PendingRevision | null; versions: VersionItem[] };
      setPending(payload.pendingRevision);
      setVersions(payload.versions ?? []);
    } catch {
      // The panel stays empty: the article itself is unaffected.
    }
  }, [articleId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load-on-open, like Push page 3's panel
    void load();
  }, [load]);

  async function post(path: string, body: Record<string, unknown>, fallback: string) {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/articles/${encodeURIComponent(articleId)}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; article?: { message?: string } };
      if (!response.ok) {
        setMessage({ ok: false, text: payload.error ?? fallback });
        return;
      }
      setMessage({ ok: true, text: payload.article?.message ?? "Done." });
      await load();
      onChanged?.();
    } catch {
      setMessage({ ok: false, text: `${fallback} Check your connection and try again.` });
    } finally {
      setBusy(false);
    }
  }

  const held = (pending?.holdReasons ?? []).length > 0;
  const newPreview = pending?.canonical ? articleDocuments({ canonical: pending.canonical, content: pending.content }).previewHtml : "";
  const livePreview = live ? articleDocuments({ canonical: live }).previewHtml : "";

  return (
    <div className="space-y-3" data-testid="article-versions">
      {pending?.status === "writing" && (
        <p role="status" className="flex items-center gap-2 rounded-lg border border-border p-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          A new version is being written. Your live page does not change until you publish it.
        </p>
      )}

      {pending?.status === "pending" && (
        <div className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/50 p-3 text-sm dark:border-blue-800 dark:bg-blue-950/30" data-testid="article-new-version">
          <p className="flex items-center gap-2 font-medium">
            <Sparkles className="h-4 w-4" />
            New version ready
          </p>
          <p className="text-xs text-muted-foreground">
            Written {when(pending.createdAt)}. Your live page still shows the current version.
            {pending.instructions ? ` Instructions given: "${pending.instructions.slice(0, 200)}"` : ""}
          </p>
          {held ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
              <p className="font-medium">The checks found:</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {pending.holdReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-xs text-green-700 dark:text-green-300">It passed every quality check.</p>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="min-w-0">
              <p className="mb-1 text-xs font-medium text-muted-foreground">Live now: {live?.title ?? ""}</p>
              <div
                className="prose prose-sm dark:prose-invert max-h-80 max-w-none overflow-y-auto rounded-md border border-border bg-background p-2"
                dangerouslySetInnerHTML={{ __html: livePreview }}
              />
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-xs font-medium text-muted-foreground">New version: {pending.title ?? ""}</p>
              <div
                className="prose prose-sm dark:prose-invert max-h-80 max-w-none overflow-y-auto rounded-md border border-border bg-background p-2"
                dangerouslySetInnerHTML={{ __html: newPreview }}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <InlineConfirm
              key={`apply-${pending.id}`}
              question={
                held
                  ? "This version failed the checks above. Put it on your site anyway?"
                  : "This replaces the article on your site with the new version. Continue?"
              }
              confirmLabel={held ? "Publish anyway" : "Publish"}
              onConfirm={() => post("revision/publish", { acknowledgeQualityIssues: held }, "The new version could not be published.")}
              buttonClassName={CONFIRM_BUTTON}
              trigger={(ask) => (
                <Button size="sm" className={TOUCH} onClick={ask} disabled={busy}>
                  {busy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : null}
                  Publish this version
                </Button>
              )}
            />
            <Button
              variant="outline"
              size="sm"
              className={TOUCH}
              disabled={busy}
              onClick={() => post("revision/discard", {}, "The new version could not be discarded.")}
            >
              Discard
            </Button>
          </div>
        </div>
      )}

      {versions.length > 0 && (
        <div className="space-y-2">
          <Button variant="outline" size="sm" className={TOUCH} onClick={() => setShowVersions((open) => !open)}>
            <History className="h-4 w-4 mr-1.5" />
            Versions ({versions.length})
          </Button>
          {showVersions && (
            <ul className="space-y-2 text-sm" data-testid="article-version-list">
              {versions.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{v.title ?? "Untitled"}</p>
                    <p className="text-xs text-muted-foreground">
                      Version {v.version}, kept {KIND_LABEL[v.kind] ?? KIND_LABEL.other}, {when(v.createdAt)}
                    </p>
                  </div>
                  <InlineConfirm
                    key={`restore-${v.id}`}
                    question="Put this version back on your site? The current one is kept in Versions."
                    confirmLabel="Restore"
                    onConfirm={() => post("versions/restore", { version: v.version }, "The version could not be restored.")}
                    buttonClassName={CONFIRM_BUTTON}
                    trigger={(ask) => (
                      <Button variant="outline" size="sm" className={TOUCH} onClick={ask} disabled={busy}>
                        Restore
                      </Button>
                    )}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {message && (
        <p role="status" className={message.ok ? "text-sm font-medium text-green-700 dark:text-green-300" : "text-sm font-medium text-destructive"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
