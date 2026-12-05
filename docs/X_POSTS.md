# Posts of your own on X

Since 2026-12-05 (the owner's decision). Every site with a connected X
account (docs/INTEGRATIONS.md, "X: the account GTF posts from") gets a post
of its own drafted each day, built from the site's own material, in the
site's own voice. GTF never posts it on its own: the draft waits on Today
for **Post on X**, **Edit** or **Skip**, and expires after 48 hours.

Before this, GTF only answered other people's posts (docs/PLACEMENTS.md).
X's API allows a standalone post from the connected account at any time;
what to post, and from what, is this document.

## Who gets them, and how many

- Every site with an X account connected for posting
  (`x_posting_connections`, status `connected`). No connected account, no
  draft; Getting started already asks to connect one.
- Only where the deployment offers posting on X (`X_OAUTH_CLIENT_ID` and
  `X_OAUTH_CLIENT_SECRET`): a draft nobody can post is not written.
- On by default, like every per-site product feature (AGENTS.md §30):
  `voice_settings.xPostsPerDay`, **1** a day by default, 0 to 3. 0 turns
  them off; it is the person's opt-out, in Settings → Connections → X
  ("Posts GTF prepares for you") or `update_voice_settings`.
- The site's owner pays, is under the daily AI spend limit, and the LLM
  layer is not paused for billing (the same owner checks as every sweep).

## What a post is made from

`lib/x-posts/material.ts` reads the site's own rows (no model, nothing
fetched from outside) and offers up to one source per kind:

| Kind | Source | Link |
| --- | --- | --- |
| `article` (New article) | an article published (status `published`, with its link) and scheduled in the last 3 days, never drafted as a post before: the post gives its main answer in one or two sentences | the article's link, added by code after the text |
| `fact` (A point from your articles) | one sentence of Facts for articles (Settings → Voice), or one published article's excerpt and opening; rotated by day among those not used in 30 days | none |
| `question` (A question people ask) | the site's question ideas (the questions in the threads discovery found, `loadQuestionIdeas`), the first not used in 30 days, with up to two of the site's articles that share its words and Facts for articles | none |
| `lesson` (From a reply that did well) | a reply posted on X in the last 30 days whose newest numbers reach 3 likes or 300 views, best first, not used in 30 days. Only the reply's own words are handed over, @handles removed: never the post it answered, never its author | none |

Every draft records its source (`source_key`, and the material itself in
`sources`), so the same article, fact, question or reply is not used again
for 30 days (an article is announced once, ever), and every factual claim
the writer declares names the source it rests on (`claims`).

## The order of the kinds

`kindOrder` (`lib/x-posts/kinds.ts`, pure): a day starts from the kind after
the one before, so consecutive days differ. A new article goes first
whenever there is one and the day before was not an announcement (it is
news for a few days only). A kind with no material passes to the next.
Yesterday's kind is the last resort, so a site with one kind of material
still gets its post. Two drafts of the same day never share a kind.

With no material at all, there is no draft that day, and that is said, not
silent: the day's row has status `none` and a `note` ("No post today:
nothing new to make one from…"), which Today and `get_today` show.

## The writer and the check

One model call per draft (`lib/agents/x-own-post.ts`, Zod in and out),
quality tier, little thinking. It is handed the site's name, domain and
niche, the kind's brief, the material with ids, and the voice: the preset,
the person, the notes as hard rules (`notesAsRules`) and About you. It
returns the text and its claims, each with a source id.

The job then prepares and judges it (`lib/x-posts/gate.ts`, pure):

- the sentences the reply gate refuses as a model's are taken out
  (`withoutTells`); any link the model typed is dropped; the text is fitted
  to X's count; an article's link is appended once;
- **nothing invented**: every figure in the post is in the material, About
  you or Facts for articles; every declared claim names a source on the
  draft;
- **no hype**: "#1", "revolutionary", "game-changer", "guaranteed",
  "world-class" and the like. The account may name its own product (it is
  the site's own account; the reply rule that a reply names no product does
  not apply here);
- **nobody named**: no @handle;
- **links**: an announcement carries exactly its article's link, every
  other post none;
- **length**: 280 characters as X counts them (a link counts 23). GTF does
  not know whether the account has a paid X subscription, so it assumes the
  lower limit.

A draft that does not pass is not rewritten (one call per draft keeps the
cost stated below): the day's row is `none`, its note names the check that
stopped it, and its source is not used again for 30 days.

## The job and the cron

```text
/api/cron/x-own-posts (15 5,11,17,23 * * *, CRON_SECRET)
  → runXOwnPosts (lib/x-posts/daily.ts): expire drafts past 48 h; pick sites
  → enqueue x-own-post (lib/jobs/workflows/x-own-post.ts), one per site
  → draft step: material → kindOrder → agent (1 call) → gate → row
```

- At most 20 sites a run (`X_OWN_POST_MAX_SITES_PER_RUN`), the ones drafted
  longest ago first (`rotateSites`, the X search's rotation). The cron runs
  four times a day, and a site gets one job per UTC day (a site with a row
  for today, or a job queued or running, is skipped), so up to 80 sites get
  their post each day.
- Idempotent: one row per site, UTC day and slot (`unique (business_id,
  for_day, slot)`). A retried job skips the slots already written. The job
  re-reads `xPostsPerDay`, so a change made since the cron counts.
- `x-own-post` is LLM-bound (held during the LLM billing pause) and paid
  (run only for an owner with an active plan), like every model job.

## Cost

- **Model**: one quality-tier call per draft, a short prompt (the material
  is clamped to about 4,000 characters) and a short answer. The agent's
  budget is a ceiling of $0.05 per draft (`X_OWN_POST_BUDGET_USD_PER_DRAFT`),
  so at most $0.05 a site a day by default and $0.15 at 3 a day; a run of 20
  sites at most $1 by default ($3 at 3 a day). Counted in the owner's daily
  AI spend like every agent run (`agent_runs`).
- **X**: drafting calls X never. A post is one metered post on the person's
  press, in the platform's X ledger under `X_API_MONTHLY_CAP_USD`: a plain
  post at `X_POST_USD_PER_POST`, a post carrying a link at
  `X_POST_USD_PER_LINK_POST` (both in `lib/providers/x/post.ts`; the link
  price is an estimate, the upper end, until an invoice says otherwise).
- **Numbers**: one batched lookup a day of at most 100 posts
  (`X_OWN_POST_METRICS_MAX_IDS_PER_RUN`), in the daily X run, under the
  same cap.

## Today: Post of the day

The first card of Also today (`components/today/post-of-the-day.tsx`), from
`GET /api/today` and `get_today` (`postOfTheDay`): the drafts waiting (at
most 3), each with its kind, the text exactly as it would go out, what it was
made from, and how long it still waits.

- **Post on X**: `POST /api/x-post-drafts/:id/post` → `postXPostDraft`
  (`lib/x-posts/store.ts`), the function `post_on_x` with `postDraftId`
  calls. One press, one post: the row is claimed (`posting`) before X is
  called, so a double press posts once; a post X refuses gives the claim
  back. Posted, the post's link and X id are saved.
- **Edit**: `PATCH /api/x-post-drafts/:id` → `editXPostDraft`. The person's
  words are saved as written (they are the author of an edit); what X would
  refuse (empty, over 280) is refused. The checks run again and are stored.
- **Skip**: `POST /api/x-post-drafts/:id/skip` → `skipXPostDraft`.
- With no draft and a `none` row for today, one muted line says why.

A draft not acted on within 48 hours reads as `expired` at once and is
marked so by the next cron run: drafts never pile up.

## Numbers

Posted own posts get the same daily public-metrics read as posted replies
(`lib/x-posts/metrics.ts`, called from the daily X run, docs/PLACEMENTS.md
"Fresh posts and reply numbers from the X API"): each post once a day for
14 days, views, likes, replies, reposts, quotes, bookmarks, kept on the
draft's row with the day they were read. A number X did not return is null,
never 0; a post X did not hand back gets nulls with the day.

Growth → Replies on X shows them apart from the replies ("Your own posts,
from GTF's drafts"): how many were posted in the period and the one before,
and the sum of views and likes over the measured ones, "not measured" when
none is (`lib/x-posts/stats.ts`, `get_growth` `ownPosts`).

## MCP and the API

| Tool | What |
| --- | --- |
| `list_x_post_drafts` | read: the drafts, `status` ready, posted or all |
| `edit_x_post_draft` | write: `{ postDraftId, text }` |
| `skip_x_post_draft` | write: `{ postDraftId }` |
| `post_on_x` | publish, `confirm: true`: `{ postDraftId }` posts one |
| `get_today` | `postOfTheDay`: `{ drafts, note }` |
| `update_voice_settings` | `xPostsPerDay` 0 to 3 |

The `daily_routine` prompt shows the post of the day after the replies and
asks before posting it. docs/API.md has the contract.

## Data

`x_post_drafts` (migration `20261205100000_x_post_drafts.sql`): one row per
site, UTC day and slot. RLS on: the owner selects and updates their own
rows, for a site they own; the service role writes them. In the tool
layer's owned tables and ownable ids (`owns`), so a key for one site never
reaches another's drafts.

## Tests

`tests/x-posts/` (kinds, gate, material, stats, metrics),
`tests/jobs/x-own-post.test.ts` (the job and the daily run),
`tests/tools/x-post-drafts.test.ts` (the tools and `post_on_x` with
`postDraftId`), `tests/today/post-of-the-day.test.tsx` (the card). Fictional
sites and accounts throughout.
