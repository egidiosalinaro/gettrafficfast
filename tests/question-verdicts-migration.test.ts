import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The question verdicts' migration, read as text: one table, one verdict a question a site, RLS on, nothing dropped. */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const code = readFileSync(path.join(root, "supabase/migrations/20261229100000_question_verdicts.sql"), "utf8")
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n")
  .replace(/\s+/g, " ");

describe("20261229100000_question_verdicts.sql", () => {
  it("keeps one verdict a question a site", () => {
    expect(code).toContain("create table if not exists public.question_verdicts (");
    expect(code).toContain("primary key (business_id, question)");
    expect(code).toContain("relevant boolean not null");
  });

  it("turns RLS on: the owner selects, the service role writes", () => {
    expect(code).toContain("alter table public.question_verdicts enable row level security;");
    expect(code).toContain("for select to authenticated using ((select auth.uid()) = user_id);");
    expect(code).toContain("for all to service_role using (true) with check (true);");
  });

  it("is additive", () => {
    expect(code).not.toMatch(/\bdrop\b|\btruncate\b|\bdelete from\b|\balter policy\b/i);
  });
});
