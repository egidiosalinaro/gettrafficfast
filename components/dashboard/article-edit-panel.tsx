"use client";

import { useState } from "react";
import { Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InlineConfirm } from "@/components/ui/inline-confirm";
import { htmlToMarkdown } from "@/lib/markdown";
import {
  BODY_MAX,
  META_DESCRIPTION_MAX,
  META_DESCRIPTION_MIN,
  META_TITLE_MAX,
  META_TITLE_MIN,
  TITLE_MAX,
  TITLE_MIN,
} from "@/lib/articles/edit-limits";
import type { CanonicalArticle } from "@/lib/content/types";
import { canonicalMetaDescription, canonicalMetaTitle } from "@/lib/publishing/seo";

/**
 * The article modal's Edit (docs/LIFECYCLE.md, "Changing a live article"):
 * the title (the headline, H1), the search title, the description and the
 * body (Markdown, prefilled from the stored text) of a written or
 * published article. A changed body is applied as written; what the checks
 * found in it comes back as warnings, shown under the answer. Saving posts to /api/articles/:id/edit, the
 * `update_article` tool's function (lib/articles/edit.ts); on a published
 * article it asks first, inline, because it changes the post on the site.
 * The answer says where the change went, in the platform's words. The
 * address (slug) is not editable: it is the page's identity.
 */

const TOUCH = "h-11 md:h-8";
const CONFIRM_BUTTON =
  "inline-flex h-11 md:h-8 items-center rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-accent";

export function ArticleEditPanel({
  articleId,
  canonical,
  live,
  onSaved,
}: {
  articleId: string;
  canonical: CanonicalArticle;
  live: boolean;
  onSaved?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(canonical.title);
  const [metaTitle, setMetaTitle] = useState(canonicalMetaTitle(canonical) ?? canonical.title);
  const [metaDescription, setMetaDescription] = useState(canonicalMetaDescription(canonical) ?? "");
  const [initialBody] = useState(() => htmlToMarkdown(canonical.bodyHtml ?? ""));
  const [bodyText, setBodyText] = useState(initialBody);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; warnings?: string[] } | null>(null);

  async function save() {
    setSaving(true);
    setResult(null);
    const body: Record<string, string> = {};
    if (title.trim() !== canonical.title) body.title = title;
    if (metaTitle.trim() !== (canonicalMetaTitle(canonical) ?? canonical.title)) body.metaTitle = metaTitle;
    if (metaDescription.trim() !== (canonicalMetaDescription(canonical) ?? "")) body.metaDescription = metaDescription;
    if (bodyText.trim() !== initialBody.trim()) body.bodyMarkdown = bodyText;
    try {
      const response = await fetch(`/api/articles/${encodeURIComponent(articleId)}/edit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; article?: { message?: string; warnings?: string[] } };
      if (!response.ok) {
        setResult({ ok: false, message: payload.error ?? "The edit could not be saved." });
        return;
      }
      setResult({ ok: true, message: payload.article?.message ?? "Saved.", warnings: payload.article?.warnings ?? [] });
      setOpen(false);
      onSaved?.();
    } catch {
      setResult({ ok: false, message: "The edit could not be saved. Check your connection and try again." });
    } finally {
      setSaving(false);
    }
  }

  const saveButton = (ask?: () => void) => (
    <Button size="sm" className={TOUCH} onClick={ask ?? save} disabled={saving}>
      {saving ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : null}
      Save
    </Button>
  );

  return (
    <div className="space-y-2" data-testid="article-edit">
      {!open && (
        <Button variant="outline" size="sm" className={TOUCH} onClick={() => setOpen(true)}>
          <Pencil className="h-4 w-4 mr-1.5" />
          Edit
        </Button>
      )}
      {open && (
        <div className="space-y-3 rounded-lg border border-border p-3 text-sm">
          <label className="block space-y-1">
            <span className="font-medium">Title (headline)</span>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} minLength={TITLE_MIN} maxLength={TITLE_MAX} />
          </label>
          <label className="block space-y-1">
            <span className="font-medium">Search title</span>
            <span className="block text-xs text-muted-foreground">What search results show, up to {META_TITLE_MAX} characters.</span>
            <Input value={metaTitle} onChange={(e) => setMetaTitle(e.target.value)} minLength={META_TITLE_MIN} maxLength={META_TITLE_MAX} />
          </label>
          <label className="block space-y-1">
            <span className="font-medium">Description</span>
            <span className="block text-xs text-muted-foreground">
              {META_DESCRIPTION_MIN} to {META_DESCRIPTION_MAX} characters.
            </span>
            <textarea
              value={metaDescription}
              onChange={(e) => setMetaDescription(e.target.value)}
              maxLength={META_DESCRIPTION_MAX}
              rows={3}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium">Text</span>
            <span className="block text-xs text-muted-foreground">
              The article body in Markdown (## for a section, - for a list). Paste your own corrected text here: it is published as you wrote it, and anything the checks notice is shown after saving.
            </span>
            <textarea
              value={bodyText}
              onChange={(e) => setBodyText(e.target.value)}
              maxLength={BODY_MAX}
              rows={12}
              data-testid="article-edit-body"
              className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
            />
          </label>
          <p className="text-xs text-muted-foreground">The address of the page does not change. The current version is kept in Versions.</p>
          <div className="flex flex-wrap gap-2">
            {live ? (
              <InlineConfirm
                key={`edit-${articleId}`}
                question="This changes the article on your site. Continue?"
                confirmLabel="Save and update"
                onConfirm={save}
                buttonClassName={CONFIRM_BUTTON}
                trigger={(ask) => saveButton(ask)}
              />
            ) : (
              saveButton()
            )}
            <Button variant="outline" size="sm" className={TOUCH} onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {result && (
        <p role="status" className={result.ok ? "text-sm font-medium text-green-700 dark:text-green-300" : "text-sm font-medium text-destructive"}>
          {result.message}
        </p>
      )}
      {result?.ok && result.warnings && result.warnings.length > 0 && (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          <p className="font-medium">Saved as you wrote it. The checks noticed:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {result.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
