import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ArticleUrlLineView } from "@/components/dashboard/article-url-line";

/**
 * The article's address line: shown only when there is something to say,
 * and the migration behind it: additive, RLS on, a trigger that keeps every
 * published_url.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("ArticleUrlLineView", () => {
  it("shows a missing page, and nothing for a page that answers", () => {
    const html = renderToStaticMarkup(
      <ArticleUrlLineView
        liveUrl={{
          check: { checkedAt: "2026-12-05T06:50:00Z", result: "not_found", httpStatus: 404, redirectTo: null },
          previousUrls: [],
          note: "This page answered 404 Not Found (checked Dec 5). The article is kept here; check the post on your site.",
        }}
      />
    );
    expect(html).toContain("404 Not Found");
    expect(html).not.toContain("—");
    expect(renderToStaticMarkup(<ArticleUrlLineView liveUrl={{ check: null, previousUrls: [], note: null }} />)).toBe("");
    expect(renderToStaticMarkup(<ArticleUrlLineView liveUrl={null} />)).toBe("");
  });
});

describe("migration 20261205130000_article_urls.sql", () => {
  const sql = readFileSync(path.join(root, "supabase/migrations/20261205130000_article_urls.sql"), "utf8");

  it("is additive, with RLS on and the owner reading", () => {
    expect(sql).not.toMatch(/\bdrop\s+(table|policy|trigger|function|index|column|constraint)\b/i);
    expect(sql).toContain("alter table public.article_urls enable row level security;");
    expect(sql).toMatch(/for select to authenticated\s+using \(\(select auth\.uid\(\)\) = user_id\)/);
    expect(sql).toMatch(/for all to service_role/);
  });

  it("keeps the old and the new published_url on every change, and backfills the current ones", () => {
    expect(sql).toMatch(/after update of published_url on public\.articles/);
    expect(sql).toMatch(/when \(old\.published_url is distinct from new\.published_url\)/);
    expect(sql).toMatch(/insert into public\.article_urls[\s\S]*from public\.articles a/);
  });
});
