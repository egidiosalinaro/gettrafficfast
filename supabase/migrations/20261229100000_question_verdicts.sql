-- Whether a question asked in a public thread is worth an article on this
-- site (docs/AUTOPILOT.md "Only questions this site's buyer would search"),
-- 2026-12-29.
--
-- One additive table, no drop.
--
-- question_verdicts: the judge's answer for each question it was asked about
-- (lib/keywords/question-gate.ts), kept so a question is judged, and paid
-- for, once, and so a refused one is not offered again the next day.
-- Autopilot adds and schedules a question only with a relevant verdict here:
-- a question with no row was not judged, and waits.
--
-- RLS: the owner selects, the service role writes.

create table if not exists public.question_verdicts (
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Lowercased, trimmed, spaces collapsed (questionKey).
  question text not null,
  -- Understandable without its thread, and one this site's buyer would search.
  relevant boolean not null,
  self_contained boolean not null,
  buyer_would_search boolean not null,
  -- Why, in the judge's words.
  reason text,
  judged_at timestamptz not null default timezone('utc', now()),
  primary key (business_id, question)
);

create index if not exists question_verdicts_user_idx
  on public.question_verdicts (user_id);

alter table public.question_verdicts enable row level security;

create policy "Users can view their own question verdicts"
  on public.question_verdicts for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Service role manages question verdicts"
  on public.question_verdicts for all to service_role using (true) with check (true);
