-- The site's own X posts, drafted by GTF (docs/X_POSTS.md; the owner's
-- decision of 2026-12-05).
--
-- Every site with a connected X account (x_posting_connections) gets a post
-- draft a day by default (voice_settings.xPostsPerDay, 0 to 3, default 1),
-- built from the site's own material: a new article, a fact from its
-- articles or Facts for articles, a question people ask in its niche, or the
-- idea of one of its replies that did well. GTF never posts it on its own:
-- the person presses Post on X (or confirms it to their agent, post_on_x
-- with postDraftId), edits it, or skips it. A draft not posted expires 48
-- hours after it was written.
--
-- One row per site, day and slot (unique), which is what makes the daily job
-- safe to retry: a slot already written is never written again. A day with
-- no material at all is a row too (status 'none', with the reason in
-- `note`), so Today says why there is no post instead of saying nothing.
--
-- The public numbers of a posted draft (views, likes, replies, reposts,
-- quotes, bookmarks) are X's counters on one day, read once a day for 14
-- days by the daily X run: the newest snapshot is kept on the row. A number
-- X did not return is null, never 0.
--
-- RLS: the owner reads and updates their own rows (edit, skip, the posting
-- claim), and only for a site they own; the platform (service role) writes
-- them. No client insert or delete policy: drafts are written by the job.
--
-- Additive only: one new table, its indexes and its policies. Nothing dropped.

create table if not exists public.x_post_drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  -- The UTC day the draft is for, and its place among that day's drafts.
  for_day date not null,
  slot smallint not null default 0 check (slot between 0 and 2),
  -- What the post is made from: 'article' (a new article, with its link),
  -- 'fact' (one point from the site's articles or Facts for articles),
  -- 'question' (a question people ask in the niche), 'lesson' (the idea of
  -- a reply on X that did well). Null on a 'none' row.
  kind text check (kind in ('article', 'fact', 'question', 'lesson')),
  -- Which material it was made from, so the same article, fact, question or
  -- reply is not used again soon: 'article:<id>', 'fact:<hash>', ...
  source_key text,
  -- The material itself, as handed to the writer: [{ id, type, label, text, url }].
  sources jsonb not null default '[]'::jsonb,
  -- Each factual claim with the source it rests on: [{ claim, source }].
  claims jsonb not null default '[]'::jsonb,
  -- The post as it goes out; null on a 'none' row.
  body text check (body is null or char_length(body) between 1 and 4000),
  -- The article's link, for an 'article' post (it is in body too).
  link_url text,
  -- The checks the draft passed (lib/x-posts/gate.ts).
  audit jsonb,
  status text not null default 'ready'
    check (status in ('ready', 'posting', 'posted', 'skipped', 'expired', 'none')),
  -- Why there is no draft (status 'none'), in a sentence.
  note text,
  expires_at timestamptz,
  edited_at timestamptz,
  skipped_at timestamptz,
  posted_at timestamptz,
  posted_url text,
  x_post_id text check (x_post_id is null or x_post_id ~ '^[0-9]{1,20}$'),
  -- The newest public numbers of the posted draft, and the UTC day they were read.
  impressions bigint,
  likes bigint,
  replies bigint,
  reposts bigint,
  quotes bigint,
  bookmarks bigint,
  metrics_day date,
  metrics_fetched_at timestamptz,
  job_id uuid,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  check (status = 'none' or (body is not null and kind is not null)),
  unique (business_id, for_day, slot)
);

create index if not exists x_post_drafts_business_status_idx
  on public.x_post_drafts (business_id, status, created_at desc);

create index if not exists x_post_drafts_user_idx
  on public.x_post_drafts (user_id);

create index if not exists x_post_drafts_posted_idx
  on public.x_post_drafts (posted_at desc)
  where status = 'posted';

alter table public.x_post_drafts enable row level security;

create policy "Users can view their own X post drafts"
  on public.x_post_drafts for select to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.businesses b
      where b.id = x_post_drafts.business_id and b.user_id = (select auth.uid())
    )
  );

create policy "Users can update their own X post drafts"
  on public.x_post_drafts for update to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.businesses b
      where b.id = x_post_drafts.business_id and b.user_id = (select auth.uid())
    )
  )
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.businesses b
      where b.id = x_post_drafts.business_id and b.user_id = (select auth.uid())
    )
  );

create policy "Service role manages X post drafts"
  on public.x_post_drafts for all to service_role using (true) with check (true);

comment on table public.x_post_drafts is
  'The site''s own X posts drafted by GTF, one row per site, day and slot. GTF never posts one on its own: a person presses Post on X (or confirms it to their agent).';
