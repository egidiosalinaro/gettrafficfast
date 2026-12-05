import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The overlap fixes' migration, read as text: one new table, RLS on, the
 * owner selects and the service role writes, every reference sets null when
 * an article or a keyword goes (the record of what was done outlives them),
 * and nothing dropped or rewritten.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sql = readFileSync(path.join(root, "supabase/migrations/20261205120000_overlap_fixes.sql"), "utf8");
const code = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n")
  .replace(/\s+/g, " ");

describe("20261205120000_overlap_fixes.sql", () => {
  it("creates overlap_fixes with its actions, statuses and the article kept", () => {
    expect(code).toContain("create table if not exists public.overlap_fixes (");
    expect(code).toContain("check (action in ('retarget', 'consolidate', 'hold', 'remove'))");
    expect(code).toContain("check (status in ('queued', 'applied', 'stored', 'failed', 'skipped'))");
    expect(code).toContain("keeper_article_id uuid references public.articles(id) on delete set null");
    expect(code).toContain("article_id uuid references public.articles(id) on delete set null");
    expect(code).toContain("business_id uuid not null references public.businesses(id) on delete cascade");
  });

  it("turns RLS on: the owner selects, the service role writes", () => {
    expect(code).toContain("alter table public.overlap_fixes enable row level security;");
    expect(code).toContain('create policy "Users can view their own overlap fixes" on public.overlap_fixes for select to authenticated using ((select auth.uid()) = user_id);');
    expect(code).toContain('create policy "Service role manages overlap fixes" on public.overlap_fixes for all to service_role using (true) with check (true);');
  });

  it("is additive: nothing dropped, nothing rewritten", () => {
    expect(code).not.toMatch(/\bdrop\b|\btruncate\b|\bdelete from\b|\balter policy\b/i);
  });
});
