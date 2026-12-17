-- A video on every article (docs/MEDIA.md, "Videos"), 2026-12-17.
--
-- The daily sweep that adds a video to articles published before
-- (lib/media/video-backfill.ts) records when it last looked for one, so an
-- article is not searched again every day: one that got no video is looked
-- at again after VIDEO_RECHECK_DAYS. Additive: one nullable column, no
-- backfill (null reads as "never looked at by the sweep").

alter table public.articles
  add column if not exists video_checked_at timestamptz;
