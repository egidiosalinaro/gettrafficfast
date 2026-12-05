"use client";

import { useEffect, useState } from "react";
import type { ArticleLiveUrl } from "@/lib/analytics/article-urls";

/**
 * One quiet line under a published article, only when there is something to
 * say about its address: the page answered 404 or 410, redirects
 * temporarily or to another site, or the article had earlier addresses that
 * Search Console data is also counted from. Nothing when the page simply
 * answers. The wording is `liveUrlNote` (lib/analytics/article-urls.ts), the
 * same `note` `get_article` answers.
 */
export function ArticleUrlLineView({ liveUrl }: { liveUrl: ArticleLiveUrl | null }) {
  if (!liveUrl?.note) return null;
  const missing = liveUrl.check?.result === "not_found" || liveUrl.check?.result === "gone";
  return (
    <p
      className={`text-xs ${missing ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"} break-words`}
      data-testid="article-url-line"
    >
      {liveUrl.note}
    </p>
  );
}

export function ArticleUrlLine({ articleId }: { articleId: string }) {
  const [liveUrl, setLiveUrl] = useState<ArticleLiveUrl | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/articles/${encodeURIComponent(articleId)}/url`)
      .then(async (response) => (response.ok ? ((await response.json()) as { liveUrl: ArticleLiveUrl | null }) : null))
      .then((payload) => {
        if (!cancelled && payload) setLiveUrl(payload.liveUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [articleId]);
  return <ArticleUrlLineView liveUrl={liveUrl} />;
}
