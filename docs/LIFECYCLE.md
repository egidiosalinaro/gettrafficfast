# Lifecycle layer

Phase 5 of `docs/ARCHITECTURE.md` (first slice). This is the loop that turns
the product from "generates content" into "keeps content competitive": it
measures where published articles actually sit, notices the ones losing ground,
and rewrites them — under rules strict enough that a working page is never
replaced by a worse one.

## What exists

```
lib/lifecycle/rank.ts        where an article sits in the SERP (pure + storage)
lib/lifecycle/decay.ts       whether that means anything (pure, conservative)
lib/lifecycle/guard.ts       whether a rewrite may replace the live version (pure)
lib/agents/refresh-plan.ts   should we rewrite, and what exactly changes
lib/agents/refresh-write.ts  applies the plan, returns the whole document
lib/jobs/workflows/refresh-article.ts   assess → plan → rewrite → apply → republish
app/api/cron/refresh-articles/route.ts  weekly sweep: measure, then enqueue
```

Migration: `supabase/migrations/20260815100000_content_lifecycle.sql`.

## Measuring without a new integration

Rank comes from the SERP snapshots Phase 4 already records: `findOwnPosition`
looks for the article's exact URL among the results, then falls back to the
best position its domain reaches. Every measurement lands in `content_metrics`
— including a **null position**, because "we looked and it was not there" is
data, while a gap in the series would read as "we never looked".

The table is source-tagged (`serp` today, `search_console` tomorrow), so
adding Search Console later is an ingestion function, not a migration.

The weekly sweep measures first and decides second: a rank history cannot be
reconstructed after the fact, and it is what makes every later refresh decision
evidence-based rather than a guess.

## Deciding: four ways to say "leave it alone"

`detectDecay` is deliberately hard to convince, because rewriting costs money
AND risks a page that works:

| Signal | Meaning |
| --- | --- |
| **cooldown** | refreshed less than 30 days ago → never touched, whatever the numbers say |
| **lost_ranking** | it ranked, and now does not appear at all |
| **slipping** | fell 5+ positions over a span of at least 14 days, and is now outside the top 3 |
| **stale** | no rank evidence, but nothing has been updated in 120 days |

Movement measured over a couple of days is noise, not a trend. An article that
went from #1 to #3 is still the answer, so it is defended, not rewritten.

## Rewriting: what protects the live article

1. **The plan can refuse.** `refresh-plan` reads the article, the decay
   evidence and what currently outranks it, and returns `leave` when the piece
   is already the better answer and lost ground for reasons a rewrite cannot
   fix. An unrecognised verdict, or a "refresh" with no concrete work attached,
   is normalised to `leave` at the boundary: garbled output must never read as
   permission to rewrite.
2. **The rewrite returns a whole document**, not a diff — the content pipeline
   validates documents, and a patch format would be a second parser to get
   wrong. The brief demands untouched sections come back word for word.
3. **The same gates as a new article.** `needs_review` means the refresh is
   discarded and the live version stays live. `regenerate` throws away the
   rewrite checkpoint so the retry writes again rather than re-validating the
   same broken output.
4. **The guard.** Gates prove the new document is well-formed; they cannot know
   it lost half the article. `assessRefresh` compares it against what it would
   replace and rejects a rewrite that lost more than 30% of the words or more
   than one section.
5. **The slug never moves.** It is the live URL on the customer's site: a
   refresh updates an article, it does not relocate it.
6. **Media survives.** The rewrite only ever sees the body, so the hero and
   videos are carried over from the previous canonical instead of being
   silently dropped.

Only then is the previous document archived in `article_versions` (v1, v2, …)
and the live one replaced. Every outcome — applied, declined, discarded,
rejected — is written to `article_events` with its cause.

## Republishing updates, never duplicates

`PublisherAdapter.deliver` now takes an optional `DeliveryContext` carrying the
destination's own id. The webhook contract already carries `article_id` so
receivers upsert; the WordPress adapter now posts to `/wp/v2/posts/{id}` when
it knows the post id. Without this, every refresh would publish a second copy
of the article on the customer's site.

## Configuration

| Where | What |
| --- | --- |
| `/api/cron/grow-articles` | daily (07:40 UTC), `CRON_SECRET`; Grow what Google already shows (it replaced Push page 3's weekly `/api/cron/push-articles` on 2026-12-06) for sites with `pushPage3` on (the default), owners who pay and are under the spend ceiling; at most 2 articles per site per day |
| `/api/cron/refresh-articles` | weekly (Mon 09:00 UTC), `CRON_SECRET`; measures and refreshes the articles of owners who pay only (`hasPaidAccess`): 40 picked from a pool of 200 after the others are left out, which are logged as `cron.unpaid_skipped` |
| `BRAVE_SEARCH_API_KEY` or `SERPER_API_KEY` | the SERP provider (docs/INTELLIGENCE.md) enables rank measurement — without one the sweep still runs and falls back to the staleness signal. Positions are the selected engine's: a Brave position is not a Google one, and every position is stored as `source: "serp"`, so a change of vendor starts a different series in the same rows |
| `AGENT_BUDGET_USD` | per-job ceiling, shared with production |

## Citation probing

The AEO half of the loop now exists alongside rank measurement: a weekly sweep
asks each configured answer engine the question an article answers and records
whether the customer's site was cited, in `ai_citations`. It is a sampled
metric with a hard honesty constraint (an unmeasured article reports null, not
zero) — see `docs/CITATIONS.md`.

## Search Console

The loop is now closed on the measurement side: `content_metrics` carries real
impressions and clicks from the customer's own Search Console property, which
is the only counted number in the platform, next to the sampled ones. It
landed exactly as this document predicted, as an ingestion function rather
than a migration, because the table was source-tagged from day one. See
`docs/ANALYTICS.md`.

A published article keeps every address it has been live at
(`article_urls`), and a daily redirect follower (`lib/lifecycle/url-check.ts`,
`/api/cron/check-article-urls`) moves `published_url` when the page moved
with a permanent redirect on the same site, and records a 404 or 410 on the
article without deleting it. Search Console rows for any of an article's
addresses count for it. See `docs/ANALYTICS.md`, "Moved pages".

## Growth: am I growing? (2026-11-14)

The owner found the numbers spread over three screens (Overview, Results,
Prompts) and asked one question of all of them: am I growing? **Growth**
(`/growth`) answers it for a period, the last 7 days (or 28, `?days=28`)
against the same length just before, in three blocks. Results became Growth
(`/results` redirects there, query string kept, `lib/legacy-redirects.ts`), and the AI Visibility
dashboard became its evidence page, **AI answers** (`/growth/ai`,
docs/AI_VISIBILITY.md). The same summary is `get_growth`; the evidence is
`list_ai_answers` (docs/API.md). One read, `lib/growth/read.ts`
(`loadGrowth`, `listAiAnswers`), serves GET /api/growth, GET
/api/growth/answers and both tools; the arithmetic is pure, in
`lib/growth/` (`period.ts`, `google.ts`, `ai.ts`), the shapes in
`lib/growth/schema.ts`. Stored rows only: nothing on Growth asks an engine,
Google or X.

**Replies on X.** `loadReplyStats` with `days` (docs/PLACEMENTS.md, "The
week on X"): replies posted, views, likes and followers, each with its change
against the period before, the coverage ("18 of 24 replies measured") and the
best reply, which opens on X. The 28-day period reads the same way as the
week: each period as of its own last day, and the followers' change over 28
days needs both ends read from the same account.

**Google.** Search Console's numbers for the site's published articles
(`content_metrics`, source `search_console`), summed over the period:

- the period ends on the newest day ingested (the connection's watermark,
  `last_synced_on`), never on today, because Google settles its last days
  over about three: a week ending today would compare a half-counted week
  with a whole one. The block says the days ("Nov 5 to Nov 11");
- inside the ingested range a day with no row is a real zero (Search Console
  omits days with nothing to report); a period that starts before the data
  covers (the connection's day minus the 90 days its first pull reads, or the
  oldest row) has no comparison, "no comparison yet", never growth from 0;
- **average position** is weighted by impressions over the article-days that
  had any, as Search Console computes a property's average, one decimal
  (`roundPosition`), and its change is previous minus current, so up the
  page is positive ("↑ 3.1 places"). With no impression it is not measured;
- **pages on Google** is URL Inspection (`index_status`, docs/ANALYTICS.md):
  indexed of the published URLs inside the property, with the ones not
  checked yet said, never counted as not indexed. The table keeps the latest
  answer per URL and no history, so this tile has no change ("latest check
  only"). The pages Google does not have are listed under it, folded, with
  Google's reason.

Nothing ingested reads "no data yet" (or "not connected", with the way to
connect), never 0.

**AI answers.** One line per engine: "N of M asks cited you" over the
period, a count under 10 asks and a percent with its count from 10
(`formatRate`), the period before beside it, never a number across engines.
What an ask is and why the two families of probes are counted together is
`docs/CITATIONS.md`, "One count of asks". One line says it is sampled from
the articles' keywords and the questions the owner chose (not "without
naming you": a chosen question may name the business); one line says how
many pages the answers cited are
open as places to reply in Today (`PlacesLine`); "See the answers" opens the
evidence.

**By article** follows the blocks: the articles of `loadResults`, the ones
with the most impressions first, then the ones that hold a position, then
the rest (newest first), five before "Show all"; a card per article below
`md`, the table from `md` up (below). The daily clicks and impressions chart
is folded under them. "How we measure" links to the public docs
(`/docs#how-we-measure`).

Overview's numbers live here now: its Measure stage (one citation rate per
engine) is the AI block, its ranking count the Google block, its visibility
strip the AI block and the evidence page.

## Push page 3 (2026-11-15)

> Since 2026-12-06 Push page 3 is part of **Grow what Google already shows**
> (below): one daily sweep, one job, one record. What follows is how it
> worked until then, and what still holds: the link rules, the source
> pages, the title checks and the 14/28-day measurement. Its rows keep
> `program` 'push' and read as before; its weekly cron is gone.

**Why.** An article stuck on page 3 (positions 21 to 30 and just below) is
the normal curve, and the usual advice is two moves: add internal links
from the site's best pages, and tighten the title against the query it
actually ranks for. GTF did neither on purpose: new articles link to old
ones (docs/KNOWLEDGE.md), but nothing picked the site's **best** pages to
link **to** a stuck article, and no title was ever revised against the real
Search Console query. Push page 3 does both, for every customer, and
measures what it did.

```
lib/lifecycle/push.ts               the rules, pure: candidates, query, pages, titles, windows, the line
lib/lifecycle/push-store.ts         reads, push rows, the job's enqueue, measurement, the screens' reads
lib/knowledge/push-links.ts         the one link per page, on the parsed tree (pure)
lib/agents/push-page.ts             one fast-tier call (now lib/agents/grow-page.ts)
lib/jobs/workflows/push-article.ts  prepare, write, apply (now lib/jobs/workflows/grow-article.ts)
lib/articles/live-update.ts         the one update path (archive, store, deliver), shared with edits and overlap fixes
app/api/cron/push-articles/         weekly, Wednesday 09:40 UTC (removed 2026-12-06: /api/cron/grow-articles)
app/api/article-pushes/             GET list, POST push one now; [id] POST: the answer to a proposal
lib/tools/article-pushes.ts         list_article_pushes, push_article, resolve_article_push
```

Migration `20261115110000_article_pushes.sql`: `content_queries` (the
queries per article, docs/ANALYTICS.md "Queries per article"; the site's
searches per page, for people and agents, are `search_queries`, docs/ANALYTICS.md
"Searches per page") and
`article_pushes`; additive, no drop, RLS on both (the owner selects, the
service role writes).

**Candidates, weekly, rules only** (`selectPushCandidates`). A published,
live article whose Search Console numbers over the 28 days ending on the
newest settled day (the connection's watermark) pass:

| Rule | Value | Why |
| --- | --- | --- |
| average position (impression-weighted) | 11 to 40 | pages 2 to 4; the top 10 is defended, deeper is absent rather than stuck |
| impressions | at least 50 | under that a position is a handful of searches |
| last push (any status, a skip included) | more than 28 days ago | one push is measured before the next |
| last change of its document | more than 14 days ago | a clean baseline: an archived version (refresh, back-link, push), `last_refreshed_at`, or going live; a published-to-published event (a declined refresh) changed nothing and does not count |
| a refresh or push job | none running | the document is about to change |
| per site per week | at most 3 | the most impressions first, then the better position |

Each one left out has its reason (`PUSH_EXCLUSION_TEXT`). Choosing costs
nothing: stored rows only.

**The main query** (`chooseMainQuery`): the query with the most impressions
for that page in its newest stored window, ties broken by clicks. No clear
query is a skip, stored with its reason ("No clear query: …"): no query
rows, a top query under 10 impressions, two queries tied on both, or query
rows more than a week older than the page numbers. A skip takes the
candidate's weekly slot and starts its 28 days, so the same article is not
re-examined every week.

**The pages that link** (`chooseSourcePages`): the site's other live
articles that Google showed in the same 28 days (impressions > 0), related
to the candidate through the knowledge graph (`findRelatedArticles`) or by
words (their keyword and title against the candidate's keyword, title and
main query: Jaccard ≥ 0.15 on the Read next tokens), not already linking to
it anywhere (body or Read next: never two links to one target in a page),
not being refreshed. The most clicks first, then impressions, then
closeness; at most 3. Fewer, or none, is a normal outcome: the title still
goes.

**The link** (`placePushLink`), one per page, verified on the parsed tree:

1. the main query written verbatim by the page, outside its short version
   (`findPhraseAnchor`), wrapped where it stands by `applyInternalLinks`
   (the verifier every internal link goes through). No model;
2. otherwise the agent's suggestion: an exact phrase of the page, or ONE
   short sentence (plain text, at most 30 words and 220 characters, one
   sentence, no address, the anchor once) added at the end of one of the
   page's numbered paragraphs. Never the short version, nothing from the
   Read next heading on. Escaped; the only element written is the `<a>`.

The anchor must be the main query or a natural variant: at least half its
content words (stemmed), 2 to 10 words (`anchorFitsQuery`). After placing,
the page must link to the article exactly once and its short version must
hold no new link. Anything else leaves the page exactly as it was, with
the reason on the push. No "related" block, ever.

**The title** (`checkMetaTitle`, `checkMetaDescription`): the meta title
(`metaTitle`, what search results show) and the meta description change;
the headline (H1) and the slug never do. A title is 20 to 60 characters, a
description 70 to 155; both contain the main query; no exclamation mark or
clickbait word; no figure the article does not state (years aside); not the
same as before. A proposal that fails keeps the old one, with the reason in
`detail`.

**One call** (`push-page` agent, fast tier): the article's text and current
title, and for each chosen page its numbered paragraphs, in one prompt. The
answer is checked as above. What it costs: about 6,000 input and 800
output tokens, roughly $0.01 on the dearest fast model in the price tables
and a fraction of a cent on the cheapest; at most 3 a site a week, so about
3 cents a site a week in the worst case, under `PUSH_BUDGET_USD` ($0.05) per
push, retries included (rebuilt from `agent_runs`). No customer screen
names a price.

**Apply or propose, per destination** (`canUpdate`, `canUpdateMeta`):

| Destination | Links | Title and description |
| --- | --- | --- |
| Webhook (this site's blog included) | updated: archived in `article_versions`, stored, delivered with `article_id` (receivers upsert), `article_links` "applied" | updated: `seo.meta_title`, `seo.meta_description`, `date_modified` |
| WordPress with the post id | updated through `/wp/v2/posts/{id}` | proposed: WordPress makes its `<title>` from the headline, which never changes; the new title waits for the person's SEO plugin |
| WordPress without the post id, or no destination | proposed, nothing changed on our side | proposed |

A delivery the site refuses leaves the change stored (`not_delivered`,
`article_links` "suggested"); the next delivery carries it. A push with
anything proposed is `proposed`: it shows in **Today, Also today**
("Push this article", `article_push`, opening the article's modal at
`/content?article=<id>`, the calendar) and in **the article modal** (each link:
the page, the words to link or the sentence to add; the new title and
description), with **I added it** (status `applied`, `applied_by`
customer, the measurement starts that day) and **Dismiss**
(`resolve_article_push`). The modal also has **Push this article**, asked
inline first ("This uses AI work…"), the `push_article` tool.

**Who pays, and the opt-in.** The weekly sweep runs only for a site with
`automation_settings.pushPage3` on (on by default since 2026-11-24, off
only when the person turned it off; Settings → Autopilot, docs/AUTOPILOT.md), an owner who pays (`spendingOwners`: subscription and
the account's spend ceiling), and not while the model accounts are paused.
The job is paid and LLM-bound (`lib/jobs/registry.ts`): the worker checks
again before it spends, and re-reads the switch for a sweep's push. On
demand (`push_article`, the modal) is behind the paywall and the spend
ceiling, 10 a key a day, and skips the position band and the minimum
impressions (the person decides); every rule that keeps the measurement
clean still holds.

**Measured honestly** (`measureDuePushes`, after every Search Console
ingest; free). The push row keeps the main query and its numbers, the
28-day baseline (position, impressions, clicks, the window), the links,
and the old and new title and description. At +14 and +28 days from the
day it went live, the `after_14` and `after_28` windows (the 14 or 28 days
after that day) are computed from `content_metrics` once the watermark
covers their last day; before that they are null, "not measured yet". A
window with no impression stores a null position ("no impressions since"),
never 0. Growth, By article, prints the newest push under the keyword:
"Pushed Nov 16: 37 → 29" (whole places, the newest after-value), "no change
yet" (the same whole place), "not measured yet", or "Proposed Nov 16: not
applied yet". A proposal never applied is never measured. Nothing about a
push reaches public content.

**API**: `list_article_pushes`, `push_article`, `resolve_article_push`
(docs/API.md); `get_today` carries `article_push` items; the results read
gains an optional `push` per article (only when the article was pushed).

**What is not verified until the first real run**: how often the agent
finds a phrase versus adds a sentence, how many titles pass the checks,
and whether Google moves the pushed articles. The sweep runs for every site
whose owner did not turn the switch off.

## Grow what Google already shows (2026-12-06)

**Why.** An owner's sites showed Google's impressions rising month over
month and clicks near zero, at an average position on page 3; one article
was shown often for its main search near the top of page 1 and never
clicked, because its title did not say the search. One new article a day
does not bring traffic by itself. The owner's decision: the product's
priority is to turn the impressions Google already gives into clicks, for
every customer, on by default. Push page 3 did part of it once a week; it is now one daily system.

```
lib/lifecycle/grow.ts                 the rules, pure: expected CTR, opportunity, today's articles, the plan, the checks, the line
lib/lifecycle/grow-blocks.ts          the answer under the headline and the FAQ, on the parsed tree (pure)
lib/lifecycle/grow-store.ts           reads, the sweep's records and jobs, on demand, the listing, today's count, the cadence
lib/agents/grow-page.ts               one fast call: headline, search title, description, where links fit (was push-page)
lib/agents/grow-answer.ts             one fast call: the answer and the FAQ answers, from the article only
lib/jobs/workflows/grow-article.ts    prepare, write, apply (or propose); also runs Push page 3's queued push-article jobs
lib/lifecycle/push-store.ts           the shared record (article_pushes), its views, measuring 14/21/28 days after
app/api/cron/grow-articles/           daily, 07:40 UTC (after the ingest at 07:00 and the overlap fixes at 07:20)
app/api/growth/growing/               GET: Growth → Growing
lib/tools/article-pushes.ts           list_growth_opportunities, list_article_pushes, push_article, resolve_article_push
```

Migration `20261206120000_grow_what_google_shows.sql`: additive columns on
`article_pushes` (`program` 'push' or 'grow', `opportunity`, `actions`,
`old_headline`, `new_headline`, `after_21`); no drop; RLS was already on
(the owner selects, the service role writes). Push page 3's rows keep
`program` 'push' and read exactly as before.

**The opportunity** (`growOpportunity`, stored rows only, free). For each
published article: its searches over the 28 settled days of
`search_queries`, summed across every address of the article
(`loadPageQueries`, the URL matcher and `article_urls`, docs/ANALYTICS.md).
The **main search** is the one with the most impressions (then clicks), which
may differ from the article's keyword. Then:

```
ctr          = clicks / impressions                         (of the main search)
expected     = EXPECTED_CTR_TABLE[round(position)]
missedClicks = impressions × (expected − ctr)               clicks missing over 28 days
score        = missedClicks × (1 for positions 4–20, 0.5 for 21–40)
```

| Position | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9–10 | 11–15 | 16–20 | 21–30 | 31–40 | 41+ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Expected CTR | 30% | 16% | 10% | 7% | 5% | 4% | 3% | 2.5% | 2% | 1% | 0.7% | 0.4% | 0.2% | 0.1% |

The table is a rough yardstick rounded from public click-through studies of
Google's organic results, not a measurement of the site; the same for every
site, so the ranking between articles is fair even where a niche differs.
The screens say so. Left out, each with its reason (`GROW_EXCLUSION_TEXT`):
no search listed for the page (**not measured**, never a score of 0); under
20 impressions for the main search; the top 3 (defended, never touched);
deeper than 40; already earning at least the expected CTR; not live; folded
by the overlap fixes; a refresh, growth or overlap fix running; grown or
pushed in the last 21 days (its result is being measured); changed at all in
the last 14 (no clean baseline).

**Today's articles** (`selectGrowCandidates`): the largest score first (then
impressions, then the better position), at most **2 a site a day**
(`GROWS_PER_SITE_PER_DAY`), counted from the day's rows so a second run adds
nothing. The 21-day rule rotates them. `waiting` counts every opportunity
that passed, the ones over the cap included.

**The plan** (`planGrowActions`), only what is needed, in this order:

| Action | When | What |
| --- | --- | --- |
| `title` | the headline or the search title does not say the search (verbatim or every content word), or the CTR is under half the expected | a headline (H1, 20 to 110 characters, the search in it), a search title (20 to 60, **opening with the search**), a description (70 to 155, the search in it, a promise the article keeps) |
| `answer` | the opening (the short version, docs/CONTENT_PIPELINE.md) covers under half the search's words, or there is none | 2 or 3 sentences under the headline answering the search, as the short version (its text replaced, label kept; or added first) |
| `links` | always | one link from up to 3 of the site's related pages, Push page 3's rules (`chooseSourcePages`, `placePushLink`, `anchorFitsQuery`), never from a folded page |
| `faq` | the page's other searches (not the main one) with at least 5 impressions, two content words or more, not one a heading already covers; at most 4 | each search asked as a plain question and answered from the article; appended to its FAQ section, or a new "Frequently asked questions" before Read next |

**Two calls at most** (`grow-page` when there is a title to write or a page
to link from; `grow-answer` when there is an answer or a question), fast
tier. Everything they return is checked by code before it goes anywhere:
the search in it, the lengths, no clickbait or exclamation mark, no figure
the article does not state, no year the article does not state (a year is
only written when the content is dated); an answer and a FAQ answer are
plain sentences whose content words are at least 75% the article's own
(`groundedShare`, "taken from the article"); a question the article cannot
answer is skipped with its reason. Then the article's changes go as **one
update** through the shared path (`updateLiveArticle`: archive, store,
deliver), the **fact gate** applying; when the gate holds the body (the
answer or the FAQ), the titles alone are tried again. The slug never
changes. Each link is its own update of its page.

**Apply or propose** (as Push page 3): a webhook takes everything; WordPress
with the post id takes the headline, the body and the links, and the search
title and description wait for the person's SEO plugin (said in the
action's reason); without a destination that can update, nothing changes
and everything is a proposal (Today's "Push this article" card, the article
modal), answered with `resolve_article_push`.

**Recorded** on the `article_pushes` row: the main search's numbers when
chosen (`opportunity`), the 28-day page baseline, every action with its
status (`applied`, `proposed`, `not_delivered`, `held` by the fact gate,
`skipped` with the reason, `not_needed`) and its text before and after, the
links, the old and new headline, search title and description. The archived
document is in `article_versions` with a reason starting `grow:`
(`list_article_versions` kind `grow`).

**The outcome after 21 days** (`measureDuePushes`, after every Search
Console ingest, free): `after_21` holds the page over the 21 days after the
change went live (`content_metrics`: impressions, clicks, CTR, position) and
the main search over Search Console's newest 7-day snapshot when those 7
days all fall after the change; otherwise the search's outcome is null
("not measured", never guessed). A window with no impression has a null CTR
and position, never 0. `after_14` and `after_28` are measured as for a push.
Growth prints the line (`growLine`): "Improved Dec 6: outcome on Dec 27",
then "Improved Dec 6: CTR 0% → 2.1%, position 7 → 6", or "no impressions
since". A proposal never applied is never measured. The numbers are
before/after, not proof of cause: the screens say what changed and what
followed, nothing more.

**What it costs.** Choosing is free. Per grown article at most two
fast-tier calls: grow-page about 6,000 input and 800 output tokens,
grow-answer about 8,000 and 600: roughly 2 cents on the dearest fast model
in the price tables, a fraction of a cent on the cheapest. At most 2
articles a site a day: **about 4 cents a site a day in the worst case**,
usually far less (an article whose title already says its search needs no
title; one without other searches no FAQ). `GROW_BUDGET_USD` ($0.06) caps a
job, retries included (rebuilt from `agent_runs`); the calls count in the
account's AI spend ceiling like every agent run; the job is paid and
LLM-bound in the registry (the worker checks the owner and the ceiling
again). No customer screen names a price.

**On by default.** `automation_settings.pushPage3` (the key keeps Push page
3's name so a stored opt-out holds; Settings → Autopilot, "Grow the articles
Google already shows") is on unless the person turned it off; the sweep
reads every site (a site with no stored value is on: the old weekly sweep's
`automation_settings->>pushPage3 = 'true'` filter missed those). On demand
(`push_article`, the modal) needs no switch and skips the band and the
minimum impressions.

**Fewer new articles while growth waits** (docs/AUTOPILOT.md): with 5 or
more opportunities waiting, Autopilot fills one day in two.

**Where it shows.** Growth → **Growing** (`components/growth/growing.tsx`):
"GTF improved N articles today", how many wait and the cadence, then each
article waiting or being grown: its search, position, CTR against the
expected one, the clicks it misses, what GTF changed (folded) and the line.
No button: there is nothing for the person to do. The article modal shows
the newest growth (headline, answer, questions, links, titles). Growth →
By article prints the same line under the keyword. MCP:
`list_growth_opportunities`, `list_article_pushes`, `get_article`
(`growth`), `list_article_versions` (kind `grow`); the MCP instructions and
`weekly_review` report what it did and the outcomes, and never send the
person to change titles by hand.

**Today's line.** `growthToday(client, businessId)` (grow-store) answers
`{ improved, articleIds }`: the articles growth changed today (UTC),
applied or proposed. It is what Today's "GTF improved N articles today" and
`get_today` read; the Today screen's "what GTF did today" line lives with
the Today work (lib/today), and Growing prints the same count meanwhile.

**What is not verified until the first real runs**: how often the opening
already answers the main search, how many proposed answers and FAQ answers
pass the grounding check, how often the fact gate holds a body change, and
whether Google's CTR moves for the grown articles.

## Changing a live article (2026-12-05)

**Why.** A published article's title could only be changed by rewriting the
whole article, or by hand on the customer's site. An owner found an article
at positions 3 to 7 with no clicks whose title did not say the search people
make, and nothing in GetTrafficFast could fix it.

**One update path** (`lib/articles/live-update.ts`), used by Push page 3, a
person's edit and the overlap fixes below, so there is one way a live page
changes:

```
archive  the current document as a new article_versions row, with the reason
store    the new document and its rendered HTML
deliver  as an update of the same post (canUpdate: the webhook always, it
         upserts on article_id; WordPress with the post id)
```

A document that cannot be archived is not replaced. A destination that
refuses the update keeps the change stored; the next delivery carries it.
`publishArticle` never turns a keyword folded by the overlap fixes back to
"published".

**The edit** (`lib/articles/edit.ts`): the article modal's **Edit**
(`POST /api/articles/:id/edit`) and the `update_article` tool (write,
`confirm: true` on every call: it changes the live site). A written
(generated, needs_review) or published article; not while a production,
refresh, push or overlap fix is running. Fields, each optional, at least one
changed, plain text:

| Field | What it is | Length |
| --- | --- | --- |
| `title` | the headline: the page's H1, WordPress's post title | 10 to 120 |
| `metaTitle` | the `<title>` search results show | 10 to 70 |
| `metaDescription` | the description search results show | 50 to 170 |

**The slug never changes**: it is the page's address. A new address is a new
page: Search Console's and the rank history, the site's own internal links,
`published_url`, and every link from outside point at the old one, and a
webhook receiver has no rule to redirect it (WordPress keeps an old-slug
redirect, the webhook does not). Moving a page is the site owner's decision on
their own hosting, not an edit here.

**What each destination shows** (`destination` in the answer):

| Destination | Title (H1) | Search title | Description | `destination` |
| --- | --- | --- | --- | --- |
| Webhook (this site's blog included) | updated | updated (`seo.meta_title`) | updated | `updated` |
| WordPress with the post id | updated (post title) | WordPress builds `<title>` from the headline unless an SEO plugin sets one: the separate search title is kept here, and the message says so | updated (excerpt) | `updated` |
| WordPress without the post id | stored only | stored only | stored only | `cannot_update` |
| No destination | stored only | stored only | stored only | `no_destination` |
| The site refused | stored, the next delivery carries it | | | `not_delivered` |
| Not published yet | stored, goes out when published | | | `not_live` |

Free: no model is asked. Behind the paywall like Publish.

**The body** (`bodyMarkdown`, later on 2026-12-05): the person's own text,
Markdown or HTML, 200 to 60,000 characters, pasted in Edit's **Text** box
(prefilled with the stored text as Markdown) or sent by their agent. It goes
through the same pipeline every article does (normalised, unsafe markup
removed, headings anchored, every gate run, the fact gate included) on the
article's own keyword and slug; a first line `# …` sets the headline too.
It is applied **as written**: what the checks found comes back as
`warnings`, in words, for the person to read, and never stops it, since the
text is theirs. Only something that is not an article at all (no text left
after cleaning) is refused. The reason archived with the old version is
`body pasted by the owner`.

## Regenerating a live article (2026-12-05)

**Why.** A paying owner's agent regenerated a published "reviews" article as
a test. The rewrite became `generated`, and the publishing tick delivered it
as an update of the live post within minutes, with nobody asked. It
presented SMS and web push as live channels (the business has neither) and
named companies with names close to the business's own that were in no
source. The agent had a correct text ready and no tool to apply it, and no
way to put the old version back.

**Now a rewrite of a published article never reaches the site by itself**
(`lib/articles/revisions.ts`, table `article_revisions`, migration
`20261205140000_article_revisions.sql`):

```
open     generate_article / Regenerate on a published article: the job
         carries revision: true and a revision row (writing) keeps the live
         document. The workflow's outline step opens one too, whatever
         started the job, for any published article.
write    the production job runs as for any article (research, writing,
         gates, audit, revision, repair, images). The article reads
         generating meanwhile: nothing publishes an article whose job is
         live, nor one with a revision being written (publish-ready,
         publish_article).
finish   the job's last step (revision), its onFailure and its onPause move
         what it wrote to the revision, pending, with the checks it failed
         as hold_reasons ("not every check ran" when it stopped early), or
         failed with the reason when it wrote nothing; the article gets its
         live document and quality report back, published. The site is
         never called. A paused rewrite is stopped (cancelled), not resumed
         later on a live article.
decide   New version ready in the article modal: the live text and the new
         one side by side, the checks, Publish this version
         (apply_article_revision: the shared update path, the live version
         archived with "regenerated version published by the owner"; a
         held version needs the checks acknowledged) or Discard
         (discard_article_revision). A newer Regenerate replaces a pending
         version.
```

Regenerate takes **instructions** (the modal's "Add instructions" box,
`generate_article`'s `instructions`, at most 2,000 characters): what to
change and what to keep. They reach the outline, the writer and both
revision passes as guidance (`instructionsBlock`, lib/agents/article-brief.ts),
never as a source: a feature, figure or company they mention is written only
when Facts for articles, the business profile or the evidence state it. An
article not yet published keeps the old flow (the rewrite replaces the draft,
the daily run publishes it on its date), with the instructions too.

**Versions and Restore.** Every replaced document is in `article_versions`
with its reason. `list_article_versions` (and the modal's **Versions**)
lists them newest first with the kind of change that replaced each
(regenerate, edit, push, overlap_fix, refresh, restore, back_link) and its
headline; `restore_article_version` (`confirm: true`) puts one back through
the shared update path, the current version archived first, the slug kept.

**The automatic updates and the fact gate.** Push page 3, the overlap fixes
and the scheduled refresh still change live articles on their own, but a
change that ADDS a claim the business never made or a company no source
names is refused (`updateLiveArticle`'s `gate`, `newFactIssues` in
lib/articles/fact-gate.ts; the refresh records "refresh rejected by the fact
gate" and keeps the live version). What the page already said is not the
change's doing and does not stop it. A person's own edit, restore or
published revision passes no gate: it is their decision.

## Overlapping articles (2026-12-05)

**Why.** The owner, using the MCP as a customer: a site had 12 groups of
overlapping topics, articles that compete with each other. Prevention stopped new overlaps from being added and scheduled
(docs/INTELLIGENCE.md, "Overlapping topics"), and Autopilot merged the ones
with no written article, but the groups whose members were all written or
live stayed, listed with "what to do is your call". The owner's rule:
overlap must not happen, at all, and nobody should be asked to fix it.

**Measured on the production data before building** (counts only): one site
had 12 groups (all 12 with two or more live articles, 9 of them pairs or
threes), another 3 groups (one a chain of 32 keywords joined through each
other). The existing rule already joined them; the variants it was adding
(`best`, `top`, years, "e commerce") now read as one topic too. The chains
are why the fixes work in pairs, never by cluster: a chain of 32 does not
mean 31 pages compete with one.

**Prevention, every entry point, one rule** (`lib/keywords/duplicates.ts`,
`lib/keywords/overlap.ts`): adding, suggesting, Autopilot's top-up and its
questions (`findOverlaps`); scheduling by hand or by Autopilot
(`splitSchedulable`); writing and publishing (`articleTopicRefusal`:
`generate_article` and Regenerate, `retry_article`, `publish_article`, the
automatic publication, the daily generation run, which takes a due duplicate
off the calendar before paying for it). Rescheduling moves a date and adds no
topic.

**The daily sweep** (`/api/cron/fix-overlaps`, 07:20 UTC, after the Search
Console ingest and before the generation run; `lib/keywords/overlap-fix-store.ts`,
the rule `lib/keywords/overlap-fixes.ts`). For every site, on by default with
no switch:

1. Free: the pool and the calendar, as Autopilot resolves them
   (`resolve-overlaps.ts`), for every site, Autopilot on or off.
2. The articles are walked strongest first, each kept unless it overlaps one
   already kept, directly (A~B and B~C with A and C distinct keeps A and C).
   Strength: live first, by Search Console **clicks**, then impressions, then
   the better average position (all stored `content_metrics` days; the 28-day
   `search_queries` sums for an article with no daily row; unmeasured ranks
   last, never as 0), then the older. Then articles being written, written,
   failed. Every stored row is read, past PostgREST's 1,000 a request; when
   one page of them cannot be, the site's live pages wait for the next run.
3. A weaker **live** page:
   - **retarget** when it already gets at least 10 impressions over 28 days
     (`search_queries`) for a search of two words or more that overlaps
     nothing the site has (no kept topic, no other article's topic or title,
     no other page retargeted the same run): its headline, search title and
     description are rewritten around that search (one fast-tier call,
     `retarget-page` agent; checked by `checkHeadline`, `checkMetaTitle`,
     `checkMetaDescription`: the search in them, the length, no clickbait, no
     figure the article lacks; the new headline must not cover the kept
     article's topic), delivered through the update path above, and the page's
     topic becomes that search (its old keyword `merged`);
   - **consolidate** otherwise, or when a retarget of it failed, or was done in
     the last 28 days: one paragraph right after the short version links to
     the kept article (`lib/knowledge/consolidation-link.ts`, on the parsed
     tree, never a second link to the same page), delivered the same way; its
     keyword becomes `merged` with its article kept ("merged into" is the
     fix's `keeper_article_id`). It stays live and is never promoted again:
     no Push page 3, no refresh, no regeneration.
   Never an unpublish, a delete or a redirect. At most **2 live pages a site a
   day** (`MAX_LIVE_FIXES_PER_DAY`), counted from the day's fixes; the rest
   wait for the next day (`deferred`). Only for an owner who pays, under the
   spend ceiling, while the model accounts can pay.
4. A written draft (generated, needs_review) that overlaps a kept article is
   **held** in needs_review with the reason, never published while it
   overlaps; a failed one is **removed** from the calendar. Free, at most 10
   a run between them.

Each live fix is a `fix-overlap` job (`lib/jobs/workflows/fix-overlap.ts`;
paid and LLM-bound in the registry: the worker checks the owner and the
ceiling again before it spends). A retarget costs one fast-tier call, about
3,000 input and 200 output tokens, well under a cent; `FIX_BUDGET_USD`
($0.03) caps a job, retries included, and the call counts in the account's
AI spend like every agent run. Worst case: 2 calls a site a day.

**How fast.** Planned on the production data of 2026-12-05 (counts only): the
site with 12 groups has 23 weaker live pages once the chains are walked
pairwise (3 with a distinct search to retarget on, 20 to consolidate) and one
draft to hold; the other, 19 live pages (2 retargets, 17 consolidations), 2
drafts held, 8 failed articles removed. At 2 live pages a site a day that is
about 12 and 10 days; the free part is done on the first run, and a retarget
that fails is consolidated the next day. The chip count
falls as each weaker page leaves its group (a retargeted page's topic is a
different search; a consolidated one's is folded).

**Recorded** in `overlap_fixes` (migration `20261205120000_overlap_fixes.sql`;
RLS on, the owner selects, the service role writes): the action, the status
(`queued`, `applied`, `stored` when the destination did not take it, `failed`,
`skipped`), the search, the old and new title, search title and description,
the destination, the detail in words. The documents are in `article_versions`.

**Where it shows**: Content, "Fixing N overlapping groups" and the last fixes
in words, while any group is left (never a button: there is nothing for the
person to do); `get_content` and `list_duplicate_keywords` return
`overlapStatus` (`groups`, `pending`, `recent`, `summary`). The MCP
instructions, the tools' descriptions and the daily and weekly prompts tell an
agent that GTF resolves overlaps itself, to report `overlapStatus`, never to
send the person to redirects, hand edits of their site or hosting settings,
and to offer `update_article` (after a yes) when the person wants a title
changed now.

**What is not verified until the first real runs**: how many weaker pages
have a distinct search with enough impressions (retarget) versus none
(consolidate), how many retargeted headlines pass the checks, and whether
Google stops alternating the two pages. A consolidation without a redirect
leaves two live pages; the link and the folded topic make the kept one the
one promoted, and a redirect stays the site owner's own choice.

## Where it shows up

The measurements are read in one place, `lib/lifecycle/load-results.ts`:
`articleResults` (rank, traffic and citations per article, from two bulk
reads), `loadSearchConsoleStatus` and `loadResults`. Growth's route
(GET /api/growth, "By article"), the Results route (`/api/results`), the
Overview (`lib/home-snapshot.ts`) and the `get_results` tool all call it, so
none of them computes a number the others compute differently
(`tests/lifecycle/load-results.test.ts` pins both routes' answers).

Both bulk reads go to their last page (`readAllRows`,
`lib/supabase/read-all.ts`): PostgREST answers at most 1,000 rows a request
and does not say it cut the answer, so a read of daily rows that does not page
loses its newest days and shows 0 impressions for pages Google shows. Any read
of `content_metrics`, `ai_citations`, `search_queries`, `aeo_probes` over a
period or `placement_metrics` that is not one article's goes through it,
ordered down to one row. A page that cannot be read
is an error, never "not measured".

- **Overview** (`lib/domain/operating-loop.ts`): the Measure stage prints one
  citation rate per engine ("Gemini 20% · Perplexity 1 of 4"), pooled per
  engine across articles by `citationRatesByEngine`, never across engines.
  No probe is "not measured yet", not 0%; under 10 probes on an engine it is
  the count, not a percent (`formatRate`, `docs/CITATIONS.md`).
- **Growth → By article** (Results until 2026-11-14): the articles
  (`components/results/article-results.tsx`): a card per article below `md`
  (keyword wrapping, position with its 28-day trend, clicks, citations per
  engine, last checked, and a 44px open-article link), the table from `md`
  up. Same data, same words for what is missing: "not measured yet", "not
  ranking", "never". Each engine's rate sits on its own line, not in a hover
  title. Replies on X, the first block of Growth, is X's numbers on the
  replies posted and the account's followers, not an article measurement,
  so nothing in this layer computes them (docs/PLACEMENTS.md, "The week on
  X, and the account's followers").
- **Positions** leave the lifecycle layer to one decimal: `summarizeRank`
  rounds the current and previous positions with `roundPosition`
  (`lib/format.ts`) and takes the change between the rounded values, and
  `summarizeTotals` rounds the average. The screen, `/api/results` and
  `get_results` all read 51.8 and a change of 15, never 51.75 and
  15.049999999999997. On screen every position and change goes through
  `formatPosition` / `positionChange`: one decimal at most, no trailing
  ".0", and a change that rounds to 0 is drawn as unchanged. The Keywords
  screen's overlapping topics use the same formatter.
- **Where a position comes from** is said once, under the articles
  (`describeRankSources`): "Positions are Google's average from Search
  Console." When rows mix sources, the source most rows share is the
  sentence (a tie goes to Search Console) and only the other rows carry a
  small "SERP snapshot" (or "Search Console") marker. Never the stored
  identifier.
- **Articles board** (Content's first view, the calendar, `/content`;
  `components/dashboard/calendar*.tsx`): from `md` up, a
  month grid starting at the earliest of the oldest unpublished article and
  the oldest published in the last 30 days; months with nothing in them
  collapse to one line, the current month is always drawn. Below `md`, a
  list grouped by day, coming up first, then published in the last 30 days;
  drag-to-reschedule exists only in the grid, and nothing on a phone sets
  `touch-action: none`.
- **Regenerate** on a card or in the article modal rewrites the article, and
  on a published one the next delivery replaces the live post, so it asks
  first, inline ("This rewrites the published article. Continue?"), and acts
  on the second tap. Republish and Publish anyway ask the same way, and so
  does Disconnect on the WordPress and webhook cards; the shared control is
  `components/ui/inline-confirm.tsx`. No screen uses `window.confirm`.
- Dates on these screens go through one formatter (`formatDay` in
  `lib/format.ts`): "Published Nov 2", "Thu, Nov 12", always in English
  (`UI_LOCALE`, en-US) whatever the device's locale, never a raw ISO day.
  Counts go through `pluralize` ("1 article", "12,400 clicks").

## Tests

- Grow what Google already shows (2026-12-06): `tests/lifecycle/grow.test.ts`
  (the CTR table, the opportunity and its main search, not measured never 0,
  top 3 / deep / thin / already earning left out, half weight on pages 3 and
  4, 2 a day largest first, a second run adds nothing, the 21 and 14-day
  rules, the cadence, the plan, every check, the line),
  `tests/lifecycle/grow-blocks.test.ts` (the answer replaced or added, the
  FAQ appended or added before Read next, headings in sync, text escaped),
  `tests/lifecycle/grow-store.test.ts` (the sweep's rows and jobs, on demand
  and its refusals, the listing's states and nulls, today's count, the
  number the cadence reads), `tests/jobs/grow-article.test.ts` (two calls at
  most, one update of the article with kind grow, an ungrounded answer
  skipped with its reason, no destination: everything proposed; Push page
  3's rows still run as before), `tests/agents/grow-page.test.ts`,
  `tests/lifecycle/push-store.test.ts` (the outcome at 21 days, the search
  only from a snapshot after the change), `tests/growth/growing.test.tsx`,
  `tests/automation/autopilot.test.ts` (every 2 days).

- `tests/articles/edit.test.ts`, `tests/keywords/overlap-entry-points.test.ts`
  ("update_article") (2026-12-05) — an edit archives the old version, stores
  the new one and updates the live post on a webhook site; a refused delivery,
  no destination and a WordPress post without its id keep the change and say
  so; WordPress says the separate search title stays here; a draft is not
  delivered; another site's article, one being rewritten, nothing changed,
  markup and a slug are refused; the tool needs `confirm: true`.
- `tests/keywords/overlap-fixes.test.ts`, `tests/keywords/overlap-fix-store.test.ts`,
  `tests/jobs/fix-overlap.test.ts`, `tests/knowledge/consolidation-link.test.ts`,
  `tests/keywords/overlap-entry-points.test.ts`, `tests/tools/overlap-instructions.test.ts`
  (2026-12-05) — the variants read as one topic; the strongest kept by
  clicks, impressions, position, age; pairs, never chains; retarget on a free
  search with enough impressions, else consolidate, and never twice; drafts
  held, failed removed; 2 live fixes a site a day, none for an owner who
  does not pay; the job's checks, the topic moved, the link near the top, no
  unpublish; every way in refuses an overlapping topic; the instructions, the
  tools and the prompts never send the person to redirects or hosting.
- `tests/dashboard/calendar-model.test.ts`, `tests/dashboard/calendar.test.tsx`
  — the month range, collapsed months, the phone list, no `touch-action` on
  a phone; `tests/dashboard/article-card.test.tsx` — the second tap;
  `tests/format.test.tsx` — dates and counts in English on a simulated
  Italian phone, and no formatter in `app/` or `components/` left without a
  locale.
- `tests/format.test.tsx` ("positions") and `tests/lifecycle/results.test.ts`
  — one decimal, half away from zero, never -0; the change is the
  difference of the rounded positions; a move that rounds to nothing is
  unchanged; the source said once and only the exceptions marked;
  `tests/results/engine-citations.test.tsx` — the owner's 2026-11-13
  screenshot as data: no 51.75 or 15.049999999999997 on screen, "Search
  Console" once, cards below `md`, the table from `md` up, a 44px link.
- `tests/growth/google.test.ts`, `tests/growth/ai.test.ts`,
  `tests/growth/period.test.ts`, `tests/growth/growth-view.test.tsx`,
  `tests/growth/redirects.test.ts`, `tests/tools/read-growth.test.ts`
  (2026-11-14) — Growth: nothing ingested is null, never 0; the window ends
  on the watermark; a day without a row inside the data is a real zero, a
  period before the data is no comparison; the position weighted by
  impressions, its change positive up the page, never -0; asks per engine
  and both families, a negative kept, an unreadable answer not a "not
  cited", a configured engine nobody asked "not asked"; the blocks in order,
  "not measured" for what nobody measured, a count under 10 asks and no
  percent across engines; the evidence marks the site's own source and the
  places in Today and never folds them away; every old address redirects
  with its query; `get_growth` answers what the screen's read answers, site
  B's cited probe never counts.
- `tests/lifecycle/decay.test.ts` — the conservatism contract: cooldown, noise,
  short spans, top-3 defence, staleness fallback; URL-then-domain rank
  matching; the guard's word/section thresholds.
- `tests/agents/refresh-agents.test.ts` — evidence reaches the prompts, and
  every unclear verdict collapses to `leave`.
- Push page 3 (2026-11-15): `tests/lifecycle/push.test.ts` (the band, the
  minimum, cooldown, quiet days, the weekly cap and its order; the main
  query and its skips; source pages; anchors; title and description rules;
  the windows and Growth's line), `tests/knowledge/push-links.test.ts` (the
  query found by code outside the short version, the added sentence, never
  twice, Read next left alone, every refusal leaving the page as it was),
  `tests/agents/push-page.test.ts` (one fast call, only offered pages),
  `tests/jobs/push-article.test.ts` (webhook applied and delivered,
  nothing changed and a proposal without a destination, WordPress: links
  applied and title proposed, a bad title kept out, the switch re-read),
  `tests/lifecycle/push-store.test.ts` (the query report, the sweep's
  records and skips, on-demand refusals, the answer to a proposal, what
  counts as a change, after-values only once covered),
  `tests/today/also-today-push.test.tsx` (the Today card, the By article
  line), `tests/tools/write-business.test.ts` (on by default; off is kept;
  back on needs write, no confirm).
