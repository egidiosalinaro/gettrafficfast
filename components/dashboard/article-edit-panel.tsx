"use client";

import { useState } from "react";
import { Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InlineConfirm } from "@/components/ui/inline-confirm";
import {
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
 * the title (the headline, H1), the search title and the description of a
 * written or published article. Saving posts to /api/articles/:id/edit, the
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
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  async function save() {
    setSaving(true);
    setResult(null);
    const body: Record<string, string> = {};
    if (title.trim() !== canonical.title) body.title = title;
    if (metaTitle.trim() !== (canonicalMetaTitle(canonical) ?? canonical.title)) body.metaTitle = metaTitle;
    if (metaDescription.trim() !== (canonicalMetaDescription(canonical) ?? "")) body.metaDescription = metaDescription;
    try {
      const response = await fetch(`/api/articles/${encodeURIComponent(articleId)}/edit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; article?: { message?: string } };
      if (!response.ok) {
        setResult({ ok: false, message: payload.error ?? "The edit could not be saved." });
        return;
      }
      setResult({ ok: true, message: payload.article?.message ?? "Saved." });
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
          Edit title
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
          <p className="text-xs text-muted-foreground">The address of the page does not change. The current version is kept.</p>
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
    </div>
  );
}
