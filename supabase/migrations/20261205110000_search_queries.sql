-- Searches per page (docs/ANALYTICS.md "Searches per page"), 2026-12-05.
--
-- One additive table, no drop.
--
-- search_queries: which Google searches showed the site, and on which page,
-- over the last 7 and the last 28 settled days. The Search Console ingest
-- already asked Google for (page, query) rows, but kept only the rows of
-- published articles, folded per article (content_queries, Push page 3), so
-- nothing could answer "which searches bring me impressions, on which
-- pages". This keeps every row Google returned for the site, article or
-- not, with the article it lands on when it is one.
--
-- One snapshot per site and window: every pull upserts the window's rows
-- with its own captured_at, then deletes the rows an older pull left
-- (lib/analytics/search-queries.ts, replaceQuerySnapshot). Bounded by
-- Google's page of 25,000 rows per request, one request per window.
--
-- RLS: the owner selects, the service role writes.

create table if not exists public.search_queries (
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- 7 or 28 settled days ending on period_end.
  window_days smallint not null check (window_days in (7, 28)),
  period_start date not null,
  period_end date not null,
  -- The page as Google reports it.
  page text not null,
  -- Lowercased, trimmed, spaces collapsed.
  query text not null,
  -- The published article at that address, when the page is one.
  article_id uuid references public.articles(id) on delete set null,
  impressions integer not null default 0,
  clicks integer not null default 0,
  -- clicks / impressions; null with no impression.
  ctr numeric,
  -- Impression-weighted average position, as Google reports it; null with no impression.
  position numeric,
  -- When the snapshot was pulled; an older value is a row the next pull deletes.
  captured_at timestamptz not null default timezone('utc', now()),
  primary key (business_id, window_days, page, query)
);

create index if not exists search_queries_impressions_idx
  on public.search_queries (business_id, window_days, impressions desc);

create index if not exists search_queries_article_idx
  on public.search_queries (article_id);

create index if not exists search_queries_user_idx
  on public.search_queries (user_id);

alter table public.search_queries enable row level security;

create policy "Users can view their own search queries"
  on public.search_queries for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Service role manages search queries"
  on public.search_queries for all to service_role using (true) with check (true);
