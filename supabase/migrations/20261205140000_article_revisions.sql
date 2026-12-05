-- A regenerated published article is a version to review, not a change to
-- the live page (docs/LIFECYCLE.md, "Regenerating a live article"),
-- 2026-12-05.
--
-- One additive table, no drop.
--
-- article_revisions: one row per rewrite of a published article.
--   writing    the production job is writing it; live_* hold the document
--              the site shows, put back on the article when the job ends;
--   pending    written and waiting for the person: Publish this version
--              (apply_article_revision) or Discard. hold_reasons, when not
--              empty, are the checks it failed: publishing it then needs
--              the person to acknowledge them;
--   failed     the rewrite produced nothing usable (error says why);
--   published  applied to the live article through the shared update path
--              (lib/articles/live-update.ts), the old version archived;
--   discarded  thrown away by the person, or replaced by a newer rewrite.
-- At most one open revision (writing or pending) per article.
--
-- RLS: the owner selects, the service role writes.

create table if not exists public.article_revisions (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  business_id uuid references public.businesses(id) on delete cascade,
  job_id uuid references public.jobs(id) on delete set null,
  status text not null default 'writing'
    check (status in ('writing', 'pending', 'failed', 'published', 'discarded')),
  -- What the person asked of the rewrite (guidance, never facts).
  instructions text,
  -- The live document when the rewrite started, restored on the article.
  live_canonical jsonb,
  live_content text,
  live_quality_report jsonb,
  -- The rewritten document and its quality report.
  canonical jsonb,
  content text,
  quality_report jsonb,
  hold_reasons text[] not null default '{}',
  error text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  decided_at timestamptz
);

create index if not exists article_revisions_article_idx
  on public.article_revisions (article_id, created_at desc);

create unique index if not exists article_revisions_one_open_idx
  on public.article_revisions (article_id)
  where status in ('writing', 'pending');

create index if not exists article_revisions_user_idx
  on public.article_revisions (user_id);

create index if not exists article_revisions_business_idx
  on public.article_revisions (business_id);

create index if not exists article_revisions_job_idx
  on public.article_revisions (job_id);

alter table public.article_revisions enable row level security;

create policy "Users can view their own article revisions"
  on public.article_revisions for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Service role manages article revisions"
  on public.article_revisions for all to service_role using (true) with check (true);
