# Media enrichment

Images and videos are part of article production (the `enrich` step of the
`produce-article` workflow), not an afterthought. This is the operational
reference; the design rationale is in `docs/ARCHITECTURE.md` (Phase 2).

## The flow

```
canonical article (validated, audited)
  → image style chosen?    no: no image at all, `no_style` recorded on the article (2026-11-24)
  → image pause / provider  nothing is paid, the brief included, when a render cannot happen
  → image-brief agent      WHAT each image shows (scene, alt, caption, slot), what KIND
                           of business it is (physical | digital), from the section text
  → scene check            abstract vocabulary and text-bearing surfaces rejected in code,
                           and a scene that shares no concept with the article (2026-11-12),
                           and a scene that breaks the custom style's "no X" (2026-12-06);
                           one re-ask that says per slot what to change; still failing = not
                           rendered, a refused hero = the fixed desk scene when the style
                           allows it (2026-12-14) (lib/media/scene-check.ts)
  → composeImagePrompt     the look, applied deterministically in code, coherent with the subject
  → image provider         renders (Google | OpenAI — lib/providers/images)
  → title card             no hero rendered, for any reason but "no provider": the title on the
                           business's colours, drawn in code (lib/media/title-card.tsx, 2026-12-08)
  → encodeForWeb           at most 1600 px wide, WebP q80, measured (lib/media/encode.ts)
  → storage                article-media bucket + media_assets ledger (width, height, bytes)
  → embedInlineImages      <figure> at the end of its section (tree op), width/height, lazy
  → renderHeroFigure       <figure class="gtf-hero"> on top, at delivery and in the preview

  → video provider search  YouTube candidates, 15 per search: the title, the
                           keyword, then the sections, until one passes, at
                           most 4 searches (lib/providers/video)
  → video-select agent     relevance judgement per search; a video showing a
                           rival's product is refused in code, whoever made it
                           (lib/media/find-video.ts)
  → canonical.media.videos structural in the document; delivered in the body
                           as figure.gtf-video (webhook v8, 2026-12-17)
```

Three concerns, three places: the **scene** and **how many** (under the
business's cap) are inference (agent), the **style** is settings applied by
code, the **render** is a provider call. Videos are retrieval plus judgement —
the platform never generates video.

Since 2026-12-15 the search uses the article's title, not its keyword, and
asks for 15 candidates (one search call, the same quota as 6). The judge
(video-select v2) is told the business's name and niche: a video from a
company that sells what the business sells is refused, and a tool's official
tutorial for a section about that tool is accepted, not read as promotion.
Until then one site got one video in nine articles: keywords taken from
forum questions ("Need cart follow ups in german and french, any recs?")
found history clips, and "promotional" refused a setup tutorial that fit
its section.

Since 2026-12-16 a title that finds nothing is followed by one search on the
keyword (a title naming the business, "Acme vs Rival: …", found no
video), the step's notes say when neither found a candidate, and a pick is
embedded from confidence 0.5 (`VIDEO_CONFIDENCE_THRESHOLD`, 0.7 before: that
day the judge gave 0.55 to a video showing the section's exact step).

Since 2026-12-17 (owner's decision: a video on every article, never one that
pushes a competitor) the search is a ladder: the title, the keyword, then the
article's H2 sections (generic ones such as FAQ or Conclusion skipped), at
most `MAX_VIDEO_SEARCHES` (4) searches, each followed by one fast judge call
on the candidates not judged yet, and the first video that passes ends it. A
normal article still costs one search (100 units of the YouTube daily quota)
and one judge call; one that finds nothing costs four of each. The judge
(video-select v3) is given the products and platforms the site's own data
names (`lib/keywords/named-tools.ts`) and, for every pick, must name the
product the video shows and say whether it competes with the business
(`rival`). A rival pick is dropped by the agent's code, whoever made the
video: the day before, an independent creator's tutorial of a rival email
platform passed on an email-marketing site because the rule only refused a
rival's own channel. The notes say which video was refused and for which
product, and say when no candidate from any search fitted. A YouTube Short
(#shorts in its title or description) is never a candidate: the sweep's
first run picked one for a platform comparison.

Articles published before get the same search and judgement from a daily
sweep (`/api/cron/add-videos`, 12:20 UTC, `lib/media/video-backfill.ts`):
first the articles whose video was chosen by the older rule (the new answer
replaces the old pick, or removes it when no video passes), then the newest
articles without a video. At most `VIDEO_BACKFILL_DAILY_ARTICLES` (10)
articles a day for the whole platform: at most 4,000 of the YouTube API's
10,000 daily units, the rest left to new articles. A changed article goes
through the live-update path (archived, stored, delivered as an update of the
same post, so the receiver gets the video in the body); its text does not
change. `articles.video_checked_at` records the sweep's look: an article
that got no video is looked at again after 30 days. A provider error (a
used-up quota) stops the run; the rest go first the next day.

## What changed on 2026-11-10, and the evidence

An audit of production on 2026-11-10 found:

| Finding | Number |
| --- | --- |
| Images generated | all from one model, all 16:9: 1 hero plus up to 3 in-article per article |
| Stored file | JPEG, 771 KB on average (599–1,045 KB): about 3 MB per article. No resize, no WebP, no stored dimensions, no `width`/`height` on `<img>` |
| Prompts with abstract vocabulary | most of them, e.g. "A futuristic, holographic calendar… projected from a stylized, glowing AI brain" followed by "Realistic professional photograph, natural lighting" |
| Information in the images | none: the brief forbade text, numbers and UI, so every image was decoration |
| Alt text | written from the brief before rendering: it described the intent |
| Articles published with NO image | several, because the image provider answered 402 (credits depleted). Nothing said so |
| Videos | enabled in settings; every run recorded "video skipped: no video provider configured" |
| Blog post social image | none |

What is true since:

- **Hero only by default.** `inlineImagesPerArticle` is 0 unless a business
  sets it (0–3). A business that had images on and never chose a count gets
  the featured image only from its next article; nothing was stored for it to
  keep, because the count was not a setting. A legacy row that still carries
  the old `inlineCount` keeps that choice. Image spend per article goes from
  up to four renders (about $0.16) to one (about $0.04). Through the API and
  MCP, raising the cap needs the `write` scope and nothing more since
  2026-12-05 (until then the spend scope and `confirm: true`): the images
  are the platform's cost, priced into the plan. (Turning images on needed
  it too until 2026-11-24; they are on by default since.)
- **Stored images are WebP, at most 1600 px wide**, with their measured
  `width`, `height` and `bytes` on `media_assets` and on the canonical image,
  and `width`/`height` on the `<img>`. **Existing images are left as they
  are: there is no backfill job.** Their rows have null sizes ("not
  measured") and their markup declares no size; an article gets the new
  format when it is regenerated. A regenerated image is stored as `hero.webp`
  beside the old `hero.jpg`, which is not deleted (a published page may still
  point at it).
- **A scene is checked in code before a render is paid for**, and the look
  follows the subject (next section).
- **Alt text is at most 125 characters and written from the accepted scene.**
  Alt that frames ("abstract representation of…") is replaced by the scene's
  first sentence. There is **no vision call after rendering**: alt describes
  the scene that was asked for, not the pixels that came back. That would be
  one more paid model call per image; it was left out deliberately.
- **A skip has a reason, the owner sees it and the operator is told** (below).
- **The blog post has a social card, drawn in code** (`app/blog/[slug]/opengraph-image.tsx`).

## Scene and style: what the check does

`lib/media/scene-check.ts` holds two lists, both about the scene and neither
about a vendor:

- **abstract vocabulary**: glowing, holographic, futuristic, AI brain, neural,
  data streams, digital landscape, abstract, "representation of",
  "symbolising", stylized, floating icons, nodes, energy beams, icons;
- **written surfaces**: screens, monitors, dashboards, apps, interfaces,
  charts, graphs, calendars, planners, signs, posters, whiteboards, text,
  numbers, logos. Image models fill these with letter-shaped noise.

The image-brief agent (version 6) runs every scene through them. If any fails
it asks the model **once** more, naming the slot and the words; a slot that
passes keeps its first scene, a slot that failed takes the rewrite. A scene
that still fails is dropped and reported in `rejected`: nothing is rendered
for it. There is no scene written by code from the title (`fallbackHeroBrief`
is gone): a scene made from a title is the generic picture the check exists
to stop. The one exception, since 2026-11-12, is a hero still refused after
the second ask (off-topic; since 2026-12-14 for any problem): it gets one
fixed scene, not made from anything (below). A
clean plan costs one model call, a rejected one two; never more.

The brief also returns `subject`: `physical` (a shop, a trade, a product, a
place) or `digital` (software, an online service), decided by the agent from
the business's name, niche and description. `resolveImageLook`
(`lib/media/prompt.ts`) uses it: **Photography on a digital business becomes
a clean editorial illustration**, because a "professional photograph" of
software has no subject and the model fills the gap with the stock-AI look.
The other styles, and a style the business wrote itself, are applied as
chosen. The settings screen says so under the style picker.

The agent now reads the opening text of each section (`sectionExcerpts`,
500 characters each), not only the headings.

## Images that fit a software topic (2026-11-12)

The case: the hero of "AI SEO Content Writer: A Workflow From Draft to
Clicks" was a florist arranging tulips in a plant shop. The brief told the
model that a digital business shows "the PEOPLE the article is for, in their
real setting" (its example was a shop owner unlocking the door), and forbade
every screen; GetTrafficFast's customers include small shops, so the model
pictured one, and the check had nothing to say: a florist is a perfectly
concrete scene, just of another article.

What is true since:

- **A digital subject may show a person at a desk with a laptop or a
  monitor**, as long as the screen shows nothing legible.
  `sceneProblems(scene, subject)` lets the `screen` label go for a digital
  subject when the scene says the screen is out of focus or shows only soft
  blurred shapes (those phrases are taken out before the other checks, so
  "soft abstract shapes" is not read as abstract vocabulary). A dashboard,
  an app, a website, a user interface, a chart or a spreadsheet is still
  refused for every subject, blurred or not: that is legible UI. For a
  physical subject a screen is refused as before. The render prompt
  follows: for a digital subject the constraint line says "any laptop or
  monitor screen is out of focus and shows only soft blurred shapes, never
  legible text" instead of "no screens" (`composeImagePrompt`).
- **The scene must belong to the article.** The brief names the title and
  the keyword and says a florist, a café, a garden or any other business is
  not allowed unless the article is about it. In code,
  `relevanceProblems(scene, { title, keyword, heading })`: the scene shares at
  least one concept (content words, stemmed, so "writer" and "writing" and
  "bake" and "baker" match, and "dough" belongs to "sourdough") with the
  title or the keyword (an inline scene also with its section's heading), or
  it is the generic "person at a desk with a laptop or monitor". Otherwise
  the label is `off-topic`, and the agent is asked once more like any other
  problem.
- **The fallback.** A hero still refused after the second ask is replaced
  by `FALLBACK_HERO_SCENE`: "A person working at a desk with an open laptop
  seen from the side, a paper notebook and a cup of coffee beside it, soft
  natural window light". Fixed text, no screen in the frame, accepted for
  every subject. The replaced scene is reported in the brief's `fallbacks`
  and in the step's notes, not as a skip: an image was rendered. An inline
  scene still off-topic is dropped like any refused scene. Until 2026-12-14
  only an off-topic hero got the fallback, and a hero refused for anything
  else (that day: "colored sticky notes", a written surface) went out with
  the title card and an operator alert; since, every refused hero, and a
  hero the model left out, gets the desk scene when the style allows it.
  The replaced scene and its problems are in `fallbacks`.

Tests: `tests/media/scene-check.test.ts` ("a digital subject's laptop", "the
scene belongs to the article", with the florist production rendered),
`tests/agents/image-brief.test.ts` ("never gives an AI SEO article a
florist"), `tests/media/settings-and-prompt.test.ts`.

## The scene follows the chosen look (2026-12-06)

The case: a site with a custom style that said, in its own words, "no
people, no office stock scenes, no text" and asked for abstract interface
motifs got a featured image of two people at a wooden desk beside a closed
laptop. The render prompt did carry the style, after the scene; but the
scene came from the image-brief agent, which had never been told the style,
and whose own prompt suggested "two colleagues reviewing a printed draft at
a desk" for a digital business. An image model draws the scene it is given.
The in-article image of the same article happened to follow the style; the
hero, asked to be "the article's core idea", went to the suggested desk.
Nothing in code compared the scene with the style.

What is true since:

- **The agent is told the look** (`look` on its input: the style and, for a
  custom style, the business's own words) and that every scene must fit it.
  The desk suggestion is gone from its prompt unless the style allows people
  and offices; with "no people" it is asked for objects and motifs only.
  Image-brief version 7.
- **A custom style's "no X" clauses are checked in code on every scene**,
  hero and in-article alike (`lib/media/style-constraints.ts`). Each clause
  that starts with no, without, never, avoid, exclude or "do not show" is a
  rule. Known concepts are matched by their everyday words: "people" refuses
  a person, colleagues, a team, a merchant, a customer, hands, a face;
  "office" refuses a desk, an office, a workspace, a meeting room; "stock"
  refuses handshakes, colleagues and the wooden desk; "laptops" or "devices"
  refuses devices. Anything else is matched by the clause's own nouns ("no
  cars" refuses "car"). Text and logos are refused for every style by the
  scene check already. A scene that breaks a rule is asked again once, like
  any refused scene, then dropped and reported (`brief_rejected`).
- **The fixed desk scene is not used when the style forbids what it
  shows.** Since 2026-12-15 the style's own fallback stands in
  (`styleFallbackHero` in `lib/agents/image-brief.ts`): a still life of up
  to four of the article's words, "the image style's own motifs" when the
  style asks for motifs, everyday objects otherwise, each word kept only if
  the checks accept it alone ("customers" is people to a style that says
  "no people"). It goes through the same checks as the model's scenes and
  the look is applied by code as for any scene. That day a site whose style
  says "no people, no office stock scenes" got the title card twice in
  three days. Only when it fails the checks too is the hero refused: until
  2026-12-08 that left the article with no featured image; since, the
  title card stands in (below).
- **What a custom style asks for is allowed in its scenes.** A style that
  asks for abstract motifs, nodes, charts or interface shapes lifts those
  labels of the scene check for its own scenes (the rest of the check still
  applies), and the render's constraint line no longer says "no user
  interfaces, no charts", which contradicted it. It never lifts text:
  every render still says no text, words, letters, numbers or logos.
- **The render is told the rules again**: a custom style's prompt ends with
  "Strictly none of: people, office scenes, …".

Only a custom style has words to read: a preset style is applied by its
fixed directive and adds no rule. The parse is deliberately literal: a
person writes "no people", not "keep it human-free". The settings help text
and the public docs say so.

Tests: `tests/media/style-constraints.test.ts`,
`tests/agents/image-brief.test.ts` ("the scene follows the chosen look").

## Never without a featured image (2026-12-08)

The case: the day after the look was added, the same site's article, a
comparison of email tools by cost, went to its blog with no image at all,
and the blog showed an empty slot. The step output had it:
both scenes the model wrote were the style's motifs alone ("stacked frosted
glass panels … a single electric blue accent", "abstract automation flow
nodes"), sharing no word with the title or the keyword, so the relevance
check refused them twice; the desk scene was forbidden by the style; nothing
else stood behind the hero. No provider was called, nothing failed, and
`brief_rejected` alerted nobody. The Gemini image account was paying (other
sites rendered that day), and provider selection had not changed.

What is true since:

- **The first ask is grounded in the article.** The rule line names the
  words a scene must use (`topicWords`: the title's and keyword's content
  words, one per concept), and a custom look is told its motifs carry the
  article's subject and never replace it. Image-brief version 8.
- **The second ask changes the scene by the reason.** Each refused slot is
  listed with its problems and a `change:` for each one (`retryChanges`):
  off-topic names the words again (an inline slot adds its heading's), with
  "drawn with the look's motifs, never the motifs alone" for a custom look;
  a style rule says to remove what it forbids; abstract vocabulary or a
  written surface is to be replaced by a physical object of the article's
  situation. Still one retry, never a loop.
- **The floor is the title card.** When no hero was rendered — the scene
  refused twice, the brief failing, a billing refusal, the hour's pause, a
  provider error — the enrich step draws the article's title card
  (`lib/media/title-card.tsx`, `next/og`, the font it ships): the title in
  the palette's lightest colour on its darkest, the most saturated as the
  accent, the business's name and host; black or white when nothing in the
  palette reads (contrast under 4.5); the site's defaults with no palette.
  1600×900, stored like any hero (`hero.webp`, `media_assets` with provider
  `title-card`, cost 0). On topic by construction and on brand, with no
  model call. Its text is set by a font, so the "no text" rule, which is
  about image models drawing letters, does not apply. It is not drawn when
  the deployment has no image provider (`not_configured`: the deployment
  does not do images), before a style is chosen (`no_style`), or over a
  hero the document already has.
- **A refused hero reaches the operator.** It is its own reason,
  `hero_rejected` (an in-article scene left out stays `brief_rejected`, an
  outcome), alerted once a day as "Featured image fell back to the title
  card: no scene fit both the article and the image style" (until
  2026-12-14 the headline said the article had no featured image, which the
  title card had already made false). It only happens when the style also
  forbids the desk scene and the style's own fallback fails the checks.
  The owner reads that the
  featured image is the title card and that regenerating tries again.

Tests: `tests/media/title-card.test.ts`, `tests/agents/image-brief.test.ts`
("the scene is grounded in the article from the first ask"),
`tests/jobs/produce-article-enrich.test.ts` ("gives a custom style whose
motif scenes stay off-topic the title card").

## When media cannot be produced

A skip is a record (`lib/media/skips.ts`): `{ media, reason, count, detail }`,
with `reason` one of `billing`, `paused`, `not_configured`, `provider_error`,
`brief_rejected` (an in-article scene), `hero_rejected` (the featured image's
scene; the title card stands in), `no_style` (no image style chosen yet:
nothing briefed or rendered; `detail` is "no image style chosen yet").

- **Step output**: `skips` on the `enrich` step, with the provider's own
  message in `detail`. For the operator.
- **Owner**: `canonical.media.skipped`, a list of `{ media, reason, count,
  message }` where `message` is a sentence of ours with no vendor text. The
  calendar's article record already loads `canonical`, so the field is there
  for the card and the modal; `readSkipNotes(canonical)` reads it. The
  article modal shows `no_style` ("Written without images: no image style
  chosen yet", with the link to choose one); the other reasons are not
  rendered by a calendar component yet. `get_article` answers the list as
  `mediaSkipped`, in every format.
- **Operator**: one alert per UTC day per (media, reason), for `billing`,
  `not_configured`, `provider_error` and `hero_rejected`, on every operator channel (Sentry,
  email, the webhook; `lib/alerts/operator.ts`), deduped by the
  `operator_alerts` table the LLM billing alert uses
  (`lib/media/degradation.ts`, keys `media:<media>:<reason>`). A video search
  refused for billing (the shared classifier, `lib/providers/failure.ts`) is
  `billing`; a used-up YouTube quota stays `provider_error` with
  `quotaExceeded` in its detail. A refused scene
  and a held render are outcomes, not faults, and alert nobody; nor does
  `no_style`, which is the person's to do.
- **Billing refusal** (a 402, or a depleted balance under another status):
  image generation is held for an hour by a `provider_pauses` row of kind
  `image`. While it holds, the step pays for no brief and makes no call, and
  records `paused`. Only images: the article is written and published, and
  the LLM pause (`kind = llm`) is a different row. When it expires the next
  article tries.
- **Videos with no provider on the platform**: recorded as `not_configured`,
  and Settings → Autopilot → Images and video says "Videos are not available right now"
  with no switch (`videoAvailable` on `GET /api/business/media-settings`).

## Rules that keep this safe

- **Images are on for every site, with no switch, once the image style is
  chosen** (the owner, 2026-11-24: every person who signs up has images
  active; no button turns them on; the Getting started checklist asks them
  to choose the look). Until the style is chosen, articles go out
  **without images** and nothing is spent on them: the `enrich` step
  records `no_style` on the article instead of briefing or rendering. The
  person is told so in three places: the Getting started step "Choose your
  image style" (`hasImageStyle`, `/settings/automation#images`, also the
  Overview's next action and `get_onboarding_status`), one amber line under
  Content's title ("Articles go out without images until you choose an image
  style", with "Choose a style"; `imageStyle` on `GET /api/content` and
  `get_content`), and the article itself (the modal, `get_article`'s
  `mediaSkipped`). Articles written before the choice keep no image;
  regenerating one after it gives it one.
- **The choice is recorded, not inferred** (`businesses.media_settings`,
  tolerant-parsed by `lib/media/settings.ts`): `styleChosen` (boolean) and
  `styleChosenAt` (ISO, when last chosen). Only the server sets them
  (`withStyleChosen`): saving the images form in Settings
  (`POST /api/business/media-settings`, whatever the page sent for them) or
  `update_media_settings` with any of `style`, `styleInstructions` or
  `brandPalette`, even the current value (the `write` scope;
  the two fields are not in the tool's input). Other fields (videos, images
  per article, provider) do not choose the style.
- **Sites from before the field.** A row with no `styleChosen` key counts
  as chosen when the person had set the look (`legacyStyleConfigured`): a
  style other than Photography, art direction written, or brand colours
  picked. Its `styleChosenAt` stays null: the day was not recorded and none
  is made up. A row with only the defaults, or only the old switch, is not
  chosen and waits like a new site. No migration: the rule is applied when
  the row is read, and the first save writes the explicit field.
- **The old switch is gone.** A stored `imagesEnabled` is ignored, and one
  sent by a page left open or an older caller is accepted and dropped (the
  schema strips unknown keys); a stored `imagesEnabled: false` with a chosen
  style gets images. Images still need the image provider's key
  on the deployment (below) and stop under the billing pause.
- **Videos keep their switch**, on by default since 2026-11-24 (a stored
  `false` is the person's opt-out and is kept), and do not wait for the image
  style: a video is selected, never generated, and is shown only where the
  platform has a video provider. In-article images keep their cap
  (`inlineImagesPerArticle`, 0 by default): they are a count under the
  images, not a switch, and wait for the style with the featured image.
- **The business decides the look and how many it gets; the product
  decides the rest.** Aspect ratio (articles are a column of text, so images
  are wide) and quality are product decisions. How many images an article
  gets is the business's: one featured image, plus in-article images up to
  `inlineImagesPerArticle` (0 by default, 3 at most). Each one is a paid
  render for the platform (about $0.04 at the model we ship), but the
  customer never sees a price (owner's decision, 2026-11-14: the plan
  includes everything): the settings screen offers counts and says "Images
  are included in your plan", and `update_media_settings` confirms with the
  most images one article can get (`maxImagesPerArticle`), not dollars.
  What each render cost stays in `media_assets.meta.cost_usd`.
- **The hero is always asked for; inline images are a judgement under a
  cap.** `inlineImageAllowance(sections, cap)` is the smaller of the
  business's cap and one image per two sections; the agent decides how many
  of those the article deserves, down to none, and the boundary enforces the
  ceiling and one-image-per-section. Minimums are the model's job, maximums
  are code's — the standing rule. A hero the model leaves out, or whose scene
  the check refuses twice, is not rendered: it gets the fixed desk scene
  when the style allows it (2026-11-12 off-topic, 2026-12-14 any refusal,
  above), and otherwise the title card is the featured image
  (2026-12-08, above).
- **Failure degrades, never blocks, and never silently.** A provider error
  means fewer images or no video, and the article publishes anyway; the
  reason is recorded for the owner and the operator (see "When media cannot
  be produced"). Until 2026-11-10 it was a line in the step's notes that no
  screen read, which hid a broken provider for months and then a depleted
  account for 16 articles.
- **Assets live on platform storage.** Provider CDN URLs expire; bytes are
  copied to the public `article-media` bucket and referenced from there.
  Storage paths are deterministic per slot, so a regenerated asset overwrites
  its predecessor instead of accumulating.
- **The hero is not in canonical `bodyHtml`**; destinations decide how it
  appears. WordPress uploads it to the media library and sets
  `featured_media`. The webhook always puts it in `html` and `body_html` as
  `<figure class="gtf-hero">` under the title, and still sends `media.hero`
  (with `embedded: true`) for OG images and card thumbnails. A receiver that
  also renders `media.hero` as a page header must skip the inline picture when
  `embedded` is true, or the same image shows twice.
- **The dashboard preview shows what the site receives.** "View Article" and
  Copy HTML / Copy Markdown put the hero on top of the body with the same
  `renderHeroFigure` (`lib/media/figures.ts`, parser-free so the browser can
  import it) the webhook uses. Before this the preview rendered bare
  `bodyHtml`, so a generated hero was invisible in GetTrafficFast until the
  article was published — which read as "no hero was generated".
- **Excerpt stability.** Figures are inserted at the END of a section, so the
  first paragraph — the excerpt and meta-description source — never moves.
- **Model names are config that rots.** Google removed the `imagen-*:predict`
  endpoint the provider targeted, so every render 404'd and degraded to "media
  skipped" — the feature looked enabled and produced nothing. Images now go
  through `generateContent` on `gemini-*-image` models, behind the same static,
  priced, test-pinned chain the LLM provider uses after GETTRAFFICFAST-1. The
  next model is tried only when the failure says the model is unavailable: an
  auth, quota or safety refusal fails fast instead of paying three times.
- **Boundary validation.** The video-select agent's picks are filtered against
  the real candidate ids and heading ids; a hallucinated selection cannot
  leave the agent. Embedding is idempotent: re-running enrichment never
  duplicates a figure or a URL.

## Style previews

The style picker shows REAL samples: one scene ("a person reading a book")
rendered by each preset style, through the same `composeImagePrompt` + provider
path an article image goes through. A picker that showed drawings would be
advertising a look the generator never promised — and "Photography" in
particular cannot be honestly represented by an illustration.

They are committed under `public/style-previews/` — four assets that never
change per customer belong in the build, not in a bucket. Regenerate them after
changing a style directive:

```bash
GEMINI_API_KEY=... npm run previews
```

Four renders (a few cents), downscaled to 640px JPEG: they are thumbnails, and
shipping the full-size renders would be paid for on every settings page view.

## Configuration

| Where | What |
| --- | --- |
| Settings → Autopilot → Images and video | per business, no images switch: **style** first (saving the form chooses it, and until then the card says articles go out without images), brand colors, **images per article** (featured only, or up to 1–3 in the article, with no price: included in the plan); the four looks or a custom one written by the business; videos on/off when the platform can look for videos |
| `IMAGES_ENABLED` | optional kill switch: `false` (or `0`, `off`) stops the deployment generating images, whatever a site's settings say. Unset: images are on whenever the provider's key is set (since 2026-12-01; until then it had to be `1`) |
| `IMAGE_PROVIDER` | platform default provider. Unset: `imagen` (Google, `lib/providers/images/google.ts`) on `GEMINI_API_KEY`, else `openai` when only `OPENAI_API_KEY` is set |
| `OPENAI_API_KEY` | the `openai` provider's key: the default when no `GEMINI_API_KEY` is set, and used for a site whose media settings pick `openai` (the same key also turns on ChatGPT in the citation checks, docs/CITATIONS.md) |
| `YOUTUBE_API_KEY` | enables video enrichment (absent → the settings screen says videos are unavailable, articles record `not_configured`, the operator is alerted once a day while a business has videos on) |
| `IMAGE_MODEL_GEMINI` / `IMAGE_MODEL_GEMINI_HIGH` / `IMAGE_MODEL_OPENAI` | model overrides |

Costs are attributed per render in `media_assets.meta.cost_usd`; the LLM side
of enrichment (brief + selection) is in `agent_runs` like every agent call.
`media_assets.width`, `height` and `bytes` describe the stored file
(migration `20261110190000_media_asset_dimensions.sql`, three nullable
columns); `meta.source_bytes` and `meta.source_mime_type` keep what the
provider sent.

`sharp` does the encoding and is a runtime dependency (it was a
devDependency, used only by the previews script).

## The blog's social card

`app/blog/[slug]/opengraph-image.tsx` draws a 1200×630 PNG with `next/og`:
the post's title on the site's default background, the site name, the host.
No model call, no stored file, nothing per article. Next adds the `og:image`
tags from the file on its own, so `app/blog/[slug]/page.tsx` must not set
`openGraph.images`: that would replace the card. The blog's data carries no
palette, so the colours are the site's defaults. A slug with no post gets a
card with the site's name, never an invented title. This is the product's
own blog only: a customer's site draws its own card from the webhook payload.

## Receiver impact

Webhook payload **v4**: everything in v1/v2/v3 unchanged, plus
`hero.embedded`. (v5 has since added `faq` and `date_modified`, outside
`media`: docs/NEXTJS_WEBHOOK_RECEIVER.md.)

```jsonc
"media": {
  "hero":   { "url", "alt", "caption", "embedded" } | null,
  "images": [{ "url", "alt", "caption", "slot" }],   // also embedded in body_html
  "videos": [{ "provider", "video_id", "url", "embed_url", "title", "thumbnail_url", "slot", "embedded" }]
}
```

Receivers that render `body_html` get the hero as the first `<figure
class="gtf-hero">`. `media.hero` is for OG images and card thumbnails;
`embedded` is true whenever that figure is in the body, so do not render it a
second time. Since payload v8 (2026-12-17) each video is in the body too,
at the end of its section, as `<figure class="gtf-video">`: its thumbnail
and its title linking to the video, markup every receiver keeps, and
`media.videos[].embedded` is true. A receiver that plays videos swaps the
figure for a player (gettrafficfa.st does: `lib/blog/anatomy.ts`, a
youtube-nocookie iframe, only for a YouTube watch link). Until then videos
were chosen and stored but travelled only as `media.videos`, and no site
showed them: not the product's own blog, which stored them, nor a
customer's receiver that renders the body. Posts stored before v8 get the
figure when read (`lib/blog/posts.ts`). Details in
`docs/NEXTJS_WEBHOOK_RECEIVER.md`.
