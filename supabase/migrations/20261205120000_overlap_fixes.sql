-- Overlapping articles, fixed by the product (docs/LIFECYCLE.md
-- "Overlapping articles"), 2026-12-05.
--
-- One additive table, no drop.
--
-- overlap_fixes: what the daily sweep (/api/cron/fix-overlaps,
-- lib/keywords/overlap-fix-store.ts) did about each article that overlapped
-- one the site keeps, and what it will do next:
--   retarget     the page's headline, search title and description rewritten
--                around a search it already gets impressions for;
--   consolidate  a link to the article kept added near the top, the page's
--                topic folded into the kept one ("merged into":
--                keeper_article_id). It stays live, and is never promoted
--                again;
--   hold         a written draft held: publishing it would compete;
--   remove       a failed article taken off the calendar.
-- Each row keeps the old and new text, so what changed on a live page can
-- be read back; the document itself is archived in article_versions.
-- The rows also count the day's live fixes per site (the daily cap).
--
-- RLS: the owner selects, the service role writes.

create table if not exists public.overlap_fixes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  article_id uuid references public.articles(id) on delete set null,
  keyword_id uuid references public.keywords(id) on delete set null,
  -- The article the site keeps on the topic: "merged into" for a consolidate.
  keeper_article_id uuid references public.articles(id) on delete set null,
  -- The topics as they read when the fix was decided (history, not a join).
  keyword text not null,
  keeper_keyword text,
  action text not null check (action in ('retarget', 'consolidate', 'hold', 'remove')),
  status text not null default 'queued' check (status in ('queued', 'applied', 'stored', 'failed', 'skipped')),
  -- retarget: the search that became the page's topic.
  query text,
  -- Why the two overlap, in words.
  reason text,
  old_title text,
  new_title text,
  old_meta_title text,
  new_meta_title text,
  old_meta_description text,
  new_meta_description text,
  -- webhook, wordpress, or null with no destination.
  destination text,
  -- What happened, in words: a refused delivery, a check that failed.
  detail text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists overlap_fixes_business_idx
  on public.overlap_fixes (business_id, created_at desc);

create index if not exists overlap_fixes_article_idx
  on public.overlap_fixes (article_id);

create index if not exists overlap_fixes_keeper_idx
  on public.overlap_fixes (keeper_article_id);

create index if not exists overlap_fixes_keyword_idx
  on public.overlap_fixes (keyword_id);

create index if not exists overlap_fixes_user_idx
  on public.overlap_fixes (user_id);

alter table public.overlap_fixes enable row level security;

create policy "Users can view their own overlap fixes"
  on public.overlap_fixes for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Service role manages overlap fixes"
  on public.overlap_fixes for all to service_role using (true) with check (true);
