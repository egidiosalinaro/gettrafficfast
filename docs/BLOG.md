# The blog on gettrafficfa.st

The product's own blog is not a CMS and has no hand-written posts. It renders
the articles GetTrafficFast generated **for its own business** and delivered to
**its own webhook receiver** — the same integration, the same signed payload
and the same delivery log a customer gets.

Until September 2026 `/blog` was three hardcoded posts signed "GetTrafficFast
Team" and dated December 2024, on a route the middleware did not even make
public. For a product whose pitch is "it writes and publishes for you", that
page was the loudest possible argument against itself.

## Why the webhook and not a shortcut

The first attempt at fixing it added a private `self` destination that read the
`articles` table directly. It was deleted the day it shipped, and the reason is
worth keeping: gettrafficfa.st is a Next.js site, exactly like the customers
who use the Webhooks integration. Publishing to itself through a private path
would have made the delivery code every customer depends on the one piece the
product never runs on itself. A broken webhook would then be discovered by a
customer, not here.

So the product is a customer of itself in the literal sense: it connects a
webhook, it signs a payload, and if the signature check or the payload shape
breaks, this blog stops updating first.

## How it works

```
cron → produce-article → WebhookAdapter → POST /api/gettrafficfast (signed)
                                            → blog_posts (upsert by article id)
app/blog/            the index (page 1), the post page, /blog/page/N (cached, see "Caching")
app/blog/[slug]/opengraph-image.tsx   the post's social card, drawn in code
lib/blog/receive.ts  signature check + payload → row (pure, tested)
lib/blog/posts.ts    row → post (pure) + the reads (every post, uncapped)
lib/blog/guides.ts   the guides: most Search Console impressions, then newest
lib/blog/related.ts  the post template's Read next
lib/blog/revalidate.ts  what a stored post makes stale
app/sitemap.ts       every post and the public pages (lib/seo/sitemap.ts), at /sitemap.xml
app/robots.ts        points crawlers at that sitemap, names the AI crawlers
app/about/           what the product is, who makes it (see "Entity data")
lib/seo/recrawl.ts   IndexNow: the post and the fixed pages, bounded
app/llms.txt/        the public site and the posts as text for models
```

`/sitemap.xml` and `/robots.txt` are public on purpose. Both used to fall
through the sign-up redirect, so Google fetched the registration page and
reported that the sitemap was HTML. `lib/public-paths.ts` is the list the
middleware and `robots.txt` share.

**Unknown paths answer 404 (2026-12-05).** The middleware used to send
every path that was not public to sign-up, so `/ai.txt`, `/llms-full.txt`
or a mistyped URL answered a 307 to an HTML form. Now only the signed-in
product (`APP_PREFIXES`: the sections of `app/(app)`) redirects a
signed-out visitor; every other path reaches the router, which serves the
page or `app/not-found.tsx` with a 404. `tests/seo/middleware.test.ts` reads
`app/` and fails when a new product section is not listed. Each product page
still checks the session itself (`requireAppAccess`).

**The sitemap lists every post (2026-12-05).** It read `listPosts()`,
capped at 50, so the 51st post pushed the oldest out of the sitemap and off
`/blog`, which had no second page. Both now read `listAllPostListings()`
(no cap, paged past PostgREST's 1,000 rows). `/blog` shows 30 posts and
links `/blog/page/2` and on, each its own canonical; `/blog/page/1`
redirects to `/blog`. lastmod (`lib/seo/sitemap.ts`) is a date something
changed, never the request time (it was, for the fixed pages): a post's
`updated_at`, the newest of those for `/blog`, `LEGAL_LAST_UPDATED` for the
legal pages, and the build time (`SITE_BUILT_AT`, set in `next.config.ts`)
for the home page, `/pricing` and the docs. `updated_at` moves on every
stored delivery, so a retried delivery that changed nothing moves a post's
lastmod too; that is rare and errs on the side of a recrawl.

`robots.txt` disallows `/` and allows the home page, the sitemap and the
public sections. Since 2026-11-10 it also allows the files a crawler needs
around them (`CRAWLABLE_ASSETS`): the favicon files, `/og/`, `/_next/static/`
and `/_next/image`. Before, they were covered by the disallow: Google does not
show a favicon it may not crawl (in Search or through its favicon service,
which the app's site switcher uses), X does not show a card image it may not
fetch, and a page is rendered without the CSS and JS it may not load.

**The removed Citation Index, temporarily allowed (2026-12-05).**
`/citation-index` and `/citation-index/methodology` answer a permanent
redirect to `/` since they were removed (2026-11-16,
`lib/legacy-redirects.ts`), but `Disallow: /` hid that redirect, so Search
Console reported them "blocked by robots.txt" and kept showing them. They are
allowed (`CRAWLABLE_REDIRECTS`, `lib/public-paths.ts`) so Google reads the
redirect and drops them. Take the two lines out once Search Console no longer
reports impressions for them. No published post linked them on 2026-12-05.

### The other public pages' metadata and structured data (2026-12-05)

The home page, `/pricing`, `/docs`, `/docs/mcp` and the legal pages each set
their own title, description, absolute canonical, `og:url` and card
(`pageMetadata`, `lib/seo/page-metadata.ts`). `/pricing` had inherited the
home page's title, description and `og:url`, and neither page had a
canonical. The `/pricing` title is built from the plan's price
(`PRICING_TITLE`, `lib/plan.ts`); the root layout no longer sets an `og:url`
that every page without its own would inherit.

Structured data (`lib/seo/json-ld.ts`), only what the page shows:

- home: `Organization`, `WebSite`, and `FAQPage` (with `url` and `@id`
  `/#faq` since 2026-12-06) built from the same items
  the visible FAQ renders (`components/landing/faq-items.ts`); every answer
  is in the HTML, closed ones included, and
  `tests/seo/json-ld.test.tsx` compares the rendered text with the JSON-LD;
- `/pricing`: `SoftwareApplication` (`@id` `/#software`,
  `applicationCategory` BusinessApplication, `operatingSystem` Web) with
  one `Offer` (the plan's name, `PLAN_PRICE_USD` in USD per month, and the
  same trial line the price card prints, from `TRIAL_DAYS`) and, since
  2026-12-06, a `featureList`: the price card's feature lines exactly as
  the page prints them (`planFeatureList`,
  `components/landing/plan-features.ts`). No rating or review: there is none;
- `/about`: `AboutPage` whose `mainEntity` is the `Organization` (same
  `@id`), below.

### Entity data: who is behind the site (2026-12-06)

A GEO/AEO review found the `Organization` with no founder and no `sameAs`,
and no page saying who makes the product. The repository is public, so the
founder's name and the profile URLs come from the deployment, never from
the code:

| Variable | Used for | Unset |
| --- | --- | --- |
| `NEXT_PUBLIC_FOUNDER_NAME` | `Organization.founder` (a `Person`) and the "Who makes it" line on `/about` | no `founder`; `/about` says "its maintainer" |
| `NEXT_PUBLIC_ORG_SAME_AS` | extra profiles for `Organization.sameAs` and the "Official profiles" list on `/about`, comma-separated absolute URLs, after the footer's two (`ORG_SAME_AS`, lib/site.ts) | only the footer's profiles, if any |
| `NEXT_PUBLIC_SOCIAL_X_URL`, `NEXT_PUBLIC_SOCIAL_LINKEDIN_URL` | the X and LinkedIn icons in the footer of every public page (`SOCIAL_X_URL`, `SOCIAL_LINKEDIN_URL`, lib/site.ts), opened in a new tab with `rel="me noopener"`, and the first two entries of `sameAs` and the `/about` list | that icon and that entry are not shown |

`ORG_SAME_AS` is X, then LinkedIn, then `NEXT_PUBLIC_ORG_SAME_AS`, through
`parseSameAs`: anything that is not an http(s) URL is dropped and a URL
named twice appears once, so the footer and `sameAs` cannot disagree. With
none of the three set there is no `sameAs` and no list. The hosted site
sets only the two footer profiles (`NEXT_PUBLIC_ORG_SAME_AS` repeats them,
which changes nothing): its `sameAs` is exactly its X and LinkedIn pages.

`NEXT_PUBLIC_OPERATOR_NAME` stays what it was: the first name in the FAQ's
"Who is behind this?". The founder is a separate variable because it is a
full name stated as a fact about the organization, and neither is guessed
from the other. List only profiles that exist and belong to the product or
its founder (the public repository, X, LinkedIn...): `sameAs` tells a search
engine "this is the same entity". The logo is `/icon.png`. Both variables
are `NEXT_PUBLIC_`, so a change takes a redeploy.

### /about (2026-12-06)

`app/about/page.tsx`, body `components/about/about-content.tsx`. Short and
factual, every line from a source another page already states: what it
does (`SITE_SUMMARY`, the opening of `/docs` and `/llms.txt`), who it is
for (`SITE_AUDIENCE`, also in `/llms.txt`), the plan's feature list
(`planGroups`, the list `/pricing` prints) with the trial and price line,
who makes it (`NEXT_PUBLIC_FOUNDER_NAME`), the source code link, the contact
inbox (`NEXT_PUBLIC_CONTACT_EMAIL`) and the official profiles
(`NEXT_PUBLIC_ORG_SAME_AS`). No result is promised and no number of the
product's own is quoted. Its `AboutPage` JSON-LD states the summary as
description and the `Organization` as main entity, and
`tests/seo/entity.test.tsx` checks that the founder and every `sameAs` URL
are on the page. Allowed in robots.txt (`CRAWLABLE_PREFIXES`), in the
sitemap, in `/llms.txt` (Product) and in the footer (Company). Static,
regenerated hourly like `/pricing`.

The public Citation Index is not coming back as a reference page: it was
removed on purpose (2026-11-16) and redirects to `/` (below).

### IndexNow (2026-12-06)

Bing (which also feeds Copilot and ChatGPT search), Yandex, Naver, Seznam
and the other engines that take IndexNow are told when a page changes,
instead of waiting for their crawl. Provider `lib/providers/indexnow.ts`,
bounds `lib/seo/recrawl.ts`.

- **On when `INDEXNOW_KEY` is set**, a deployment-level switch: 8 to 128
  characters of `a-z A-Z 0-9 -` (for example `openssl rand -hex 16`). An
  invalid value is treated as unset. Read at build time too, so a new key
  takes a redeploy.
- **The key file** is `/<key>.txt` at the root, body the key: a rewrite in
  `next.config.ts` (`indexNowRewrites`) to `app/api/indexnow/key/route.ts`.
  `robots.txt` allows it in every user-agent group (a group without it would
  keep that engine from verifying the key). The key is public by design: it
  proves the host is ours, it is not a secret.
- **Posts**: after the receiver stores a post and revalidates the pages, it
  sends the post's URL (`recrawlAfterResponse`, run after the response with
  `after()`). A refusal or a network error is logged and reported to the
  operator (`reportProviderError`, provider `indexnow`) and never fails the
  delivery.
- **Fixed pages after a deploy**: `POST /api/indexnow` with
  `Authorization: Bearer <CRON_SECRET>` sends the sitemap's fixed pages
  (`publicPageUrls`: home, `/pricing`, `/about`, `/blog`, the docs, the
  legal pages). Run it by hand or from a deploy step after a deploy that
  changed them; it is not on a cron, since resubmitting unchanged pages
  daily is what IndexNow asks not to do.
- **Bounds**: one POST per call to `https://api.indexnow.org/indexnow`, at
  most 100 URLs (`RECRAWL_BATCH_MAX`), only URLs on this site's host, each
  URL at most once an hour (`RECRAWL_INTERVAL_MS`). The hour is remembered
  per server instance, so two instances could each send the same URL once;
  a post is delivered rarely, so that is the accepted worst case rather
  than a table. IndexNow is free; nothing is billed.
- Only this site's own public URLs are sent, nothing about any account,
  so IndexNow is classified `own-site` in `lib/legal.ts`, not a processor
  (docs/LEGAL.md).

Registering the site in Bing Webmaster Tools (importing it from Search
Console) is the owner's step, not code; with IndexNow on, Bing reports the
submissions there.

Tests: `tests/providers/indexnow.test.ts`, `tests/seo/recrawl.test.ts`
(bounds, key file, robots.txt, the fixed pages' route),
`tests/blog/receiver-route.test.ts` (sent on store, once an hour, a refusal
never fails the delivery), `tests/seo/entity.test.tsx`.

### AI crawlers in robots.txt

Since 2026-11-15 `robots.txt` also names the AI crawlers, in two groups after
`*`, each with exactly the same Allow and Disallow lines as `*` (a crawler
that finds its name stops reading `*`, so a group without them would open the
signed-in product to it). The list and the choice live in
`lib/ai-crawlers.ts`, shared with the public docs' WordPress snippet
(`/docs#ai-crawlers`) and the webhook agent prompt:

| Group | User agents | Rule on gettrafficfa.st |
| --- | --- | --- |
| Search and answer | OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User | same as `*`, always |
| Training | GPTBot, ClaudeBot, Google-Extended, Applebot-Extended | same as `*` while `ALLOW_AI_TRAINING` is true |

**Training is allowed, on purpose.** The public pages are a marketing site,
docs and a blog written to be read and repeated, and nothing on them is
private; the product stays disallowed for every crawler. To flip it, set
`ALLOW_AI_TRAINING = false` in `lib/ai-crawlers.ts`: the training group then
gets `Disallow: /`, nothing else changes. Note that `Google-Extended` also
covers grounding in Google's Gemini apps, so blocking it is more than a
training opt-out.

Googlebot, Bingbot (which also feeds Copilot) and Applebot are not named:
they follow `*`, as before. The tokens are the vendors' own as listed on
2026-11-15; retired ones (`Claude-Web`, `anthropic-ai`) are left out.

### llms.txt

`/llms.txt` (`app/llms.txt/route.ts`, built by `lib/llms-txt.ts`, pure and
tested) is a plain-text map of the public site in the llmstxt.org format:

- `# GetTrafficFast`, a one-line `>` tagline, and `SITE_SUMMARY`
  (`lib/site.ts`), the same paragraph that opens `/docs`;
- `## Docs`: one link per docs section, from `components/docs/sections.ts`;
- after the summary, who it is for (`SITE_AUDIENCE`) and the plan's
  feature lines (`planGroups`, the list `/pricing` prints), before the
  first section (2026-12-06);
- `## Product`: pricing and `/about`, with no number in the notes;
- `## Blog`: the blog index, then the published posts, newest first, at most
  `LLMS_TXT_POST_CAP` (50), each `- [title](url): meta description`.

The posts are `listPosts`, the rows the blog and the sitemap read.
`blog_posts` holds only what the receiver stored, so a draft (an `articles`
row never delivered) cannot appear; the route never reads `articles`. Titles
have `[` `]` `\` escaped, every field is collapsed to one line (a newline in a
title cannot start a heading), a `(` `)` in a slug is percent-encoded, a
description over 300 characters is cut at a word, and a row without a slug or
a title is skipped. Nothing about GetTrafficFast's own results is stated.

It is built per request (`force-dynamic`: no database read at build time, a
new post listed the day it lands) and cached on the CDN for
an hour (`s-maxage=3600`); when the posts cannot be read the file is still
served without them, cached five minutes. `/llms.txt` is public in the
middleware and allowed in robots.txt (`LLMS_TXT_PATH`,
`lib/public-paths.ts`). It is not in the sitemap: a sitemap lists pages to
index, and a text file for models is not one. There is no `/llms-full.txt`:
the full bodies are on the post pages, and a file holding every article would
be large for no reader that has asked for it.

The favicon is two files (`app/layout.tsx`): `/icon.svg`, the mark alone,
black, white under `prefers-color-scheme: dark` by a rule inside the file; and
`/favicon.ico`, the white mark on a black tile, for whatever cannot draw the
SVG or does not adapt, declared `32x32` because Chrome takes an `.ico` declared
`any` over the SVG. `/icon.png` (manifest, structured data) and
`/apple-icon.png` (home screen) are the same tile. The earlier set had black
on transparent as the unconditional icon, invisible on a dark tab, and the
home-screen icon was the black mark on black.

The receiver is the endpoint documented in
`docs/NEXTJS_WEBHOOK_RECEIVER.md`, implemented rather than described. Two rules
it exists to respect:

- **The signature is checked over the RAW body.** `request.text()` before any
  parsing: re-encoding the JSON produces different bytes and the comparison
  then silently never matches.
- **Only the timestamped signature, and each delivery once.** Since 16
  November 2026 this receiver requires `X-GTF-Signature: v2=…` with
  `X-GTF-Timestamp` (HMAC over `timestamp.body`,
  `lib/publishing/webhook-signature.ts`) and refuses a timestamp more than 5
  minutes from its clock, either way; the body-only `X-Signature` alone gets
  401. Inside the window, the payload's `delivery_id` (v7) is recorded in
  `blog_webhook_deliveries` before anything is stored, and a second sight of
  it gets 409. A retry is a new request with a new id, so retries still land.
  Rows older than a day are pruned on each delivery. Before that table
  exists (migration `20261116130000`), the timestamp window is the only
  guard and the receiver logs it.
- **Upsert by `article_id`.** The cron retries failed publishes and a refresh
  republishes the same article; a second delivery must update the post, never
  add a twin.
- **The body is sanitised before it is stored.** The post page renders
  `body_html` as markup on the product's own origin, and a valid signature
  proves who sent a payload, not that it is safe. `sanitizeBlogHtml` runs the
  content pipeline's tree allowlist (`lib/content/stages/sanitize.ts`): no
  `<script>`, `<iframe>`, `<style>`, `on*` handler or `javascript:` URL
  (however the scheme is spelled). The only additions are the two attributes
  the delivery writes itself, `figure.gtf-hero` and `img[fetchpriority]`.
  `lib/blog/posts.ts` runs it again on read, so rows stored before the
  receiver sanitised are safe too.

The hero image travels inside `body_html` as `<figure class="gtf-hero">` (and
is still stored on its own for OG / cards). A receiver that only renders the
body still shows the photo; one that also paints `media.hero` as a header
must skip that render when `embedded` is true.

The social card (`og:image`) is not the hero. `opengraph-image.tsx` draws the
post's title on the site's background with `next/og`, 1200×630, with no model
call; Next adds the tags from the file, so the page's metadata must not set
`openGraph.images` (docs/MEDIA.md, "The blog's social card").

Migration: `supabase/migrations/20260914180000_blog_posts.sql`. `slug` is
unique: two posts sharing a URL is worse than a delivery that fails loudly and
can be retried from the dashboard.

## Configuration

| Variable | Meaning |
| --- | --- |
| `BLOG_WEBHOOK_SECRET` | the shared secret the **receiver** checks. Also the secret the **sender** uses when the destination is this site. One value, on Vercel, production. |
| `OWN_BLOG_OWNER_USER_IDS` | comma-separated Supabase user ids allowed to connect `/api/gettrafficfast` and to have deliveries to it signed with `BLOG_WEBHOOK_SECRET`. Unset means nobody, including the operator: the blog stops receiving until it is set. |

Without it every delivery is refused with a 401, which is the correct failure:
a receiver with a missing secret that accepts anything is a stranger publishing
on the domain.

This site is a customer of itself. There is no `GTF_WEBHOOK_SECRET` here —
that name is for *other* Next.js sites following
`docs/NEXTJS_WEBHOOK_RECEIVER.md`. Connecting the gettrafficfa.st business
stores `{ url: https://gettrafficfa.st/api/gettrafficfast }` and signs with
`BLOG_WEBHOOK_SECRET`. Pasting a second copy into the integration row is how
the two sides drift.

Who may do that is the operator alone. The secret is a platform secret, so
the platform decides whose deliveries it signs: the URL being this receiver
AND the row's `user_id` being in `OWN_BLOG_OWNER_USER_IDS`. A flag in the row
cannot decide it, because a user can write their own row. Before this rule any
signed-in account could connect this URL and publish into the public blog.
Rows written earlier carry `secret_from_env: true`; the flag is now ignored
and those rows still resolve, through the URL and the owner.
With `PLATFORM_OWNER_BUSINESS_IDS` set (lib/owner.ts, the platform's own
sites), connecting the receiver is also refused unless the selected site is
one of them, so on another site of theirs the operator gets the customer's
"That address is reserved". Signing a delivery is not narrowed by site: it
belongs to a row already connected, and refusing it there would stop the
blog over a typo in the list.

Setup, once:

1. Add gettrafficfa.st as a site (Settings → Business, "Add a site").
2. Set `BLOG_WEBHOOK_SECRET` and `OWN_BLOG_OWNER_USER_IDS` (your Supabase
   user id) on Vercel (production).
3. Settings → Connections → Webhook, with that site selected: Connect.
   The URL is this site's own receiver; the secret is not typed in.
4. Add keywords (or let Autopilot add them). Until the first article the
   blog is empty, which is the honest state. Autopilot for this site is the
   same switch every customer uses, on by default since 2026-11-24 (turned
   off in Settings → Autopilot). While it is on, the 06:00 UTC sweep fills the calendar
   (from tomorrow, never today) and the 08:00 sweep writes and delivers to
   `/api/gettrafficfast`.

## What a search or answer engine reads on a post

An audit on 2026-11-10 found the post page with no JSON-LD at all, a
`<title>` that was the whole headline (up to 118 characters), no canonical
link, no visible sign that an article had been updated, and the byline
"Written by GetTrafficFast" as plain text. `lib/blog/structured-data.ts` is
where that is fixed, pure and tested: a post in, plain objects out.

| What | Rule |
| --- | --- |
| `<title>` | The article's own meta title when the delivery carried one (`blog_posts.meta_title`). Otherwise the headline cut to about 60 characters, never inside a word: at the end of its main clause when the cut falls after one ("How to X: a guide for…" becomes "How to X"), else at the last whole word, with no ellipsis. " - GetTrafficFast" is appended only when the whole still fits in 60. A meta title is never cut: it was written for search. |
| Meta description | `meta_description`, else the excerpt. |
| Canonical | `https://gettrafficfa.st/blog/<slug>`, absolute. The index has one too. |
| Share image | Not set by the page's metadata: `app/blog/[slug]/opengraph-image.tsx` generates the card and Next adds it to `og:image` and `twitter:image`. Naming images in `generateMetadata` would replace that card, so it names none. |
| `Article` JSON-LD | `headline`, `description`, `datePublished`, `dateModified`, `author`, `publisher` (with the logo), `image` (the hero, when the article has one), `mainEntityOfPage`, `url`. |
| `FAQPage` JSON-LD | Only when the article has an FAQ: one `Question` per pair with its `acceptedAnswer`. |
| `Dataset` JSON-LD | Since 2026-11-15, only when the article has a "From our data" section (the owner's own measurements, docs/CONTENT_PIPELINE.md "The article's anatomy"): `name`, `description` (the section's text), `temporalCoverage` when the section names a period, `creator` the `Organization`, `url` the section's anchor, `isPartOf` the article. Read from the stored body (`extractDataset`), so no column is needed. |
| `BreadcrumbList` JSON-LD | Home, Blog, the post, from the same trail as the visible breadcrumb above the title (`breadcrumbTrail`). Each `item` is a `WebPage` object with `@id` and `name` (with a bare URL, Search Console showed the trail as "Unnamed item", 2026-12-05); the post's name is its headline cut at a word to 60 characters. The index carries Home, Blog, and a `Blog` block listing its page's posts. |
| "Updated <date>" | Shown beside the publish date only when the sender said the article changed (`modified_at`) on a later day than it was published. |
| Byline | "By GetTrafficFast", linked to the home page (`rel="author"`). In JSON-LD the author and the publisher are the `Organization`. |

Every value is something the delivery carried. A field the post does not
have is left out of the JSON-LD, never filled in: no `image` without a hero,
no dates without a publish day. When the article was never modified,
`dateModified` equals `datePublished`, which is what "last modified" means
for a page that has not changed.

**The FAQ pairs** are not parsed out of HTML with a pattern. The sender
extracts them from the article's parsed body (`extractFaq`,
`lib/publishing/seo.ts`): the `<h2>` section labelled as an FAQ, each `<h3>`
a question, the text of the blocks under it the answer; or, with no label, a
section whose every `<h3>` ends in "?". They travel as `faq` in payload v5
and are stored in `blog_posts.faq`. A row delivered before v5 has `faq`
null, and the page runs the same structural read on its stored body; an
empty array is trusted as "this article has no FAQ".

**"Updated" is never the delivery time.** `blog_posts.updated_at` moves on
every delivery, a retry of a failed publish included, so it says nothing
about the article. `modified_at` is the sender's `date_modified`: set when a
refresh rewrote the article or a back-link was added to it
(docs/KNOWLEDGE.md), null otherwise.

Migration: `supabase/migrations/20261110200000_blog_posts_seo.sql` adds
`meta_title`, `faq` and `modified_at`, all nullable. Both sides work before
and after it runs: the page reads `select("*")`, so a missing column is
simply absent, and the receiver stores a post without the three columns when
the database refuses them (`withoutSeoColumns`), instead of failing the
delivery.

The JSON-LD goes into the page as the text of a `<script
type="application/ld+json">` with every `<` escaped (`jsonLdScript`), so a
title holding `</script>` cannot close the element.

Tests: `tests/blog/structured-data.test.ts` (the shapes, the title, the
Dataset), `tests/blog/anatomy.test.ts` (the short version and Read next on
the page),
`tests/blog/posts.test.ts` (the row and the post), `tests/blog/
receiver-route.test.ts` (the receiver with and without the new columns),
`tests/publishing/seo.test.ts` (the FAQ extraction).

## The article's anatomy on a post (2026-11-15)

Every article opens with the short version (a first paragraph that starts
with "The short version:" in bold) and ends with Read next (an `<h2
id="read-next">` and a list of related posts), both inside `body_html`
(docs/CONTENT_PIPELINE.md, docs/KNOWLEDGE.md). The post page shows them
with `decorateArticleBody` (lib/blog/anatomy.ts): after sanitising, on the
parsed tree, it adds `class="gtf-short-version"` to that paragraph (a boxed
answer under the title) and wraps Read next in `<nav
class="gtf-read-next">`. No word changes, and a post without either part is
rendered as it was. The styles are in `app/globals.css`. The line under
every post ("See what it would write for you") stays the post's call to
action.

## Around the article: guides, Read next, pricing (2026-12-05)

The template adds links around the body; the body itself is rendered as
delivered (articles are content managed in GetTrafficFast, never edited
from code).

- **Guides.** The home page ("Guides") and page 1 of `/blog` ("Popular
  guides") list five posts: this site's posts with the most Search Console
  impressions over the last 28 days, then the newest (`lib/blog/guides.ts`).
  Computed from `content_metrics` (source `search_console`) through
  `blog_posts.gtf_article_id`, never a list of slugs. A post with no row is
  "not measured" and only fills a place as one of the newest; with none
  measured the heading says "Latest guides". No number is shown. A
  deployment whose blog is delivered by another instance has no such rows,
  and its guides are the newest posts.
- **Read next.** Under the body, related posts (most title words in
  common, then newest) until the page links four other posts; none the body
  already links (`lib/blog/related.ts`). Titled "More guides" when the body
  has its own Read next.
- **Pricing.** A "see pricing" link in the byline line and in the closing
  line, and the header and footer "Pricing" now go to `/pricing`, not the
  home page's `#pricing` section.
- **Breadcrumb.** Home › Blog › the post's short title, above the title.

## Caching (2026-12-05)

Until 2026-12-05 every public page was rendered per request with
`Cache-Control: private, no-store`: the pages were `force-dynamic`, and the
shared header asked the server who was signed in (`cookies()`), which alone
makes a page dynamic. Measured from Asia the home page took over a second
to its first byte.

Now the home page, `/pricing`, `/about`, `/docs`, `/docs/mcp`, `/blog`, its pages, the
posts and the sitemap are static and regenerated (`revalidate = 3600`): the
CDN serves a copy and Next.js rebuilds it in the background at most hourly.
The legal pages and the 404 are fully static.

- **Nothing on them reads the session on the server.** The header's Sign
  In / account menu reads the browser's session after the page loads
  (`components/landing/header-account.tsx`), and so does the `/pricing`
  button (`components/pricing/pricing-action.tsx`). A subscriber who opens
  `/pricing` is sent to the app by the middleware, which already reads the
  session on every request (`lib/supabase/middleware.ts`,
  `lib/subscription-live.ts`). The product's pages, the API and sign-in are
  unchanged: still per request, still checked on the server.
- **A stored post shows at once.** After storing a post the receiver calls
  `revalidateBlog` (`lib/blog/revalidate.ts`): the post, every post page (their
  Read next), `/blog` and its pages, the home page and the sitemap are marked
  stale and rebuilt on their next request. It never fails a delivery.
- **A failed read keeps the last good page.** At run time a blog read that
  fails throws (`lib/blog/build-phase.ts`), so Next.js keeps serving the
  previous copy instead of caching an empty blog, a sitemap with no posts or
  a 404 for a live post. Only during `next build` does it render empty and
  carry on, so a build without a database still succeeds.
- **The guides change daily** with Search Console data; the hourly rebuild
  picks that up.

Customers' own static blogs need the same `revalidatePath` call; the note is
in the receiver document (docs/NEXTJS_WEBHOOK_RECEIVER.md).

## What is deliberately not here

- **A person's byline.** Posts are written by the product, and the page says
  so: the author is the business, linked to the home page, in the byline and
  in the JSON-LD. Inventing a human author would be the same lie the old
  posts told.
- **Comments, categories, tags.** The blog is a distribution channel for one
  business, not a publishing platform.
- **An editor.** Articles are edited where every other article is edited, in
  the app, and redelivered. The blog only receives and renders.
