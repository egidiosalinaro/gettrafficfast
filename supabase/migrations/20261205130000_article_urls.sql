-- Every address an article has been published at (docs/ANALYTICS.md
-- "Moved pages: URL aliases and redirects"), 2026-12-05.
--
-- Additive: one table, two functions, two triggers, one backfill. No drop.
--
-- Why: a site moved its blog from /blog/<slug> to /en/blog/<slug> (the old
-- paths answer 308). articles.published_url held one address, so Google's
-- rows for the new path matched no article; once the address was changed,
-- Google's rows for the days before the move matched none either. Search
-- Console mixes both for weeks. An article keeps every address it has been
-- live at, and the Search Console matcher (lib/analytics/url.ts,
-- articleUrlMatcher) folds all of them onto it.
--
-- article_urls: one row per (article, address as written).
--   source:  published  the address was articles.published_url (the trigger
--                       below, the backfill);
--            redirect   the redirect follower found the page moved there
--                       with a permanent redirect (lib/lifecycle/url-check.ts);
--            canonical  the page's own canonical (reserved, not written yet);
--            manual     added by hand (a one-off SQL, an operator).
--   normalized_url: the address without scheme, www., query, fragment or
--            trailing slash, lowercased: for SQL lookups and the one-off
--            backfills. The app recomputes it from url (normalizeUrl), so
--            the two never have to agree to the byte.
--   checked_*: the redirect follower's latest answer for that address
--            (null: never checked). Only the article's current address is
--            checked; an old one keeps the answer that moved it.
--
-- RLS: the owner selects, the service role writes. The triggers write as
-- their definer, so an owner (or the service role) changing published_url
-- never needs a write policy here.

create table if not exists public.article_urls (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  url text not null,
  normalized_url text not null,
  source text not null default 'published'
    check (source in ('published', 'redirect', 'canonical', 'manual')),
  first_seen timestamptz not null default timezone('utc', now()),
  last_seen timestamptz not null default timezone('utc', now()),
  -- The redirect follower's latest answer for this address.
  checked_at timestamptz,
  -- ok, moved, temporary_redirect, other_domain, not_found, gone,
  -- too_many_redirects, error (lib/lifecycle/url-check.ts).
  check_result text,
  -- The last HTTP status seen (the final one for a redirect chain).
  http_status smallint,
  -- Where a redirect pointed (moved: the final address that answered 200).
  redirect_to text,
  unique (article_id, url)
);

create index if not exists article_urls_business_idx
  on public.article_urls (business_id, normalized_url);

create index if not exists article_urls_checked_idx
  on public.article_urls (business_id, checked_at);

create index if not exists article_urls_user_idx
  on public.article_urls (user_id);

alter table public.article_urls enable row level security;

create policy "Users can view their own article urls"
  on public.article_urls for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Service role manages article urls"
  on public.article_urls for all to service_role using (true) with check (true);

-- The comparable form, as lib/analytics/url.ts normalizeUrl computes it:
-- lowercase, no scheme, no port, no query or fragment, no www., no
-- trailing slash.
create or replace function public.normalize_article_url(raw text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(
               regexp_replace(
                 regexp_replace(lower(btrim(coalesce(raw, ''))), '^[a-z][a-z0-9+.-]*://', ''),
                 '[?#].*$', ''),
               '^([^/:]*):[0-9]+', '\1'),
             '^www\.', ''),
           '/+$', '');
$$;

-- Keeps every published_url an article has had: the old one when it
-- changes, the new one when it is set. Whoever changes it (a publish, a
-- republish, the redirect follower, an UPDATE by hand), the old address
-- stays an alias, so Search Console rows for it still land on the article.
create or replace function public.articles_record_published_url()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.business_id is null or new.user_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.published_url is not null and btrim(old.published_url) <> '' then
    insert into public.article_urls (article_id, business_id, user_id, url, normalized_url, source)
    values (new.id, new.business_id, new.user_id, btrim(old.published_url),
            public.normalize_article_url(old.published_url), 'published')
    on conflict (article_id, url) do update set last_seen = timezone('utc', now());
  end if;
  if new.published_url is not null and btrim(new.published_url) <> '' then
    insert into public.article_urls (article_id, business_id, user_id, url, normalized_url, source)
    values (new.id, new.business_id, new.user_id, btrim(new.published_url),
            public.normalize_article_url(new.published_url), 'published')
    on conflict (article_id, url) do update set last_seen = timezone('utc', now());
  end if;
  return new;
end;
$$;

revoke all on function public.articles_record_published_url() from public, anon, authenticated;

create trigger articles_record_published_url_insert
  after insert on public.articles
  for each row
  when (new.published_url is not null)
  execute function public.articles_record_published_url();

create trigger articles_record_published_url_update
  after update of published_url on public.articles
  for each row
  when (old.published_url is distinct from new.published_url)
  execute function public.articles_record_published_url();

-- Backfill: every article's current address. Idempotent.
insert into public.article_urls (article_id, business_id, user_id, url, normalized_url, source)
select a.id, a.business_id, a.user_id, btrim(a.published_url),
       public.normalize_article_url(a.published_url), 'published'
from public.articles a
where a.published_url is not null
  and btrim(a.published_url) <> ''
  and a.business_id is not null
on conflict (article_id, url) do nothing;
