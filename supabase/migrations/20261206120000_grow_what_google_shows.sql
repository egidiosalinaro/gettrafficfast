-- Grow what Google already shows (docs/LIFECYCLE.md), 2026-12-06.
--
-- Push page 3 becomes part of one daily system that turns the impressions
-- Google already gives into clicks. Its record, article_pushes, is the one
-- record of both: additive columns only, no drop, no rewrite of old rows
-- (they keep program 'push' and read exactly as before).
--
-- program      'push' (Push page 3's rows, before 2026-12-06) or 'grow'.
-- opportunity  the main search's numbers when chosen: impressions, clicks,
--              ctr (null with no impression), position, expectedCtr (the
--              documented position table), missedClicks, score, and the
--              page's other searches the FAQ may ask.
-- actions      what was planned and done, in order:
--              [{action: title|answer|links|faq, status, reason, before, after}].
-- old_headline / new_headline   the H1 before and after (null when unchanged).
-- after_21     the outcome 21 days after the change went live: the page's
--              numbers over those 21 days and the main search's over
--              Search Console's newest 7 days; null until measured.

alter table public.article_pushes
  add column if not exists program text not null default 'push',
  add column if not exists opportunity jsonb,
  add column if not exists actions jsonb not null default '[]'::jsonb,
  add column if not exists old_headline text,
  add column if not exists new_headline text,
  add column if not exists after_21 jsonb;

alter table public.article_pushes
  add constraint article_pushes_program_check check (program in ('push', 'grow'));

create index if not exists article_pushes_business_program_idx
  on public.article_pushes (business_id, program, created_at desc);

-- RLS is already on for article_pushes (20261115110000_article_pushes.sql):
-- the owner selects, the service role writes. Nothing to change.
