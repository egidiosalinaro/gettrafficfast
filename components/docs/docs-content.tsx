import Link from "next/link";
import { CONTACT_EMAIL, OPERATOR_NAME, SITE_SUMMARY, SITE_URL } from "@/lib/site";
import { SCOPE_COPY } from "@/components/settings/scope-copy";
import { engineSentence, notAskedEngines, type AnswerEngine } from "@/components/landing/engines";
import { CopyText } from "./copy-text";
import type { DocToolGroup } from "./tool-groups";
import { PROMPTS } from "@/lib/tools/prompts";
import { DOC_SECTIONS } from "./sections";
import { AI_ANSWER_CRAWLERS, AI_TRAINING_CRAWLERS, wordpressRobotsSnippet } from "@/lib/ai-crawlers";

/**
 * The public documentation (`/docs`): how GetTrafficFast works, what its
 * numbers mean, how to run it from Claude. It replaced the in-app Help and
 * Contact pages on 2026-11-14, so it is written for a customer first and
 * readable by an agent (plain headings, anchors, no script needed).
 *
 * Every sentence has to be true of the code. The numbers it states come
 * from where the code keeps them (the tools from the registry, the limits
 * from TOOL_LIMITS and the daily caps, the engines from the providers
 * switched on), handed in by the page. Nothing about GetTrafficFast's own
 * results is quoted here (the owner's rule, 2026-11-12).
 */

export { DOC_SECTIONS };

export interface DocsLimits {
  perMinute: number;
  /** Paid tools with a daily cap, per key and per account. */
  daily: ReadonlyArray<{ label: string; cap: number }>;
  drafts: number;
  corrections: number;
}

export interface DocsContentProps {
  engines: readonly AnswerEngine[];
  toolGroups: readonly DocToolGroup[];
  limits: DocsLimits;
}

const MCP_URL = `${SITE_URL}/api/mcp`;
const TOOLS_URL = `${SITE_URL}/api/v1/tools`;
/** Claude Code names an MCP prompt `/mcp__<server>__<prompt>`; the server is added as gettrafficfast above. */
const ROUTINE_COMMAND = "/mcp__gettrafficfast__daily_routine Europe/Berlin";
const CLAUDE_CODE = `claude mcp add --transport http gettrafficfast ${MCP_URL} --header "Authorization: Bearer gtf_…"`;
const CURL = `curl -X POST ${TOOLS_URL}/list_reply_inbox \\
  -H "Authorization: Bearer gtf_…" \\
  -H "Content-Type: application/json" \\
  -d '{"status":"open","limit":10}'`;

export function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-6 space-y-4">
      <h2 id={`${id}-title`} className="text-2xl font-bold">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Sub({ id, title, children }: { id?: string; title: string; children: React.ReactNode }) {
  return (
    <div id={id} className="scroll-mt-6 space-y-3">
      <h3 className="text-lg font-semibold">{title}</h3>
      {children}
    </div>
  );
}

export function P({ children }: { children: React.ReactNode }) {
  return <p className="text-muted-foreground">{children}</p>;
}

export function Strong({ children }: { children: React.ReactNode }) {
  return <strong className="font-semibold text-foreground">{children}</strong>;
}

export function Bullets({ children }: { children: React.ReactNode }) {
  return <ul className="list-disc space-y-2 pl-5 text-muted-foreground marker:text-muted-foreground">{children}</ul>;
}

export function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="list-decimal space-y-3 pl-5 text-muted-foreground marker:font-semibold marker:text-foreground">{children}</ol>;
}

export function Place({ children }: { children: React.ReactNode }) {
  return <span className="font-medium text-foreground">{children}</span>;
}

export function Code({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground break-words">{children}</code>;
}

export function Callout({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-4">
      <p className="font-semibold">{title}</p>
      {children}
    </div>
  );
}

/** "On this page": a card of 44px links on a phone, a sticky column from `lg` up. */
export function DocsToc({ sections = DOC_SECTIONS }: { sections?: ReadonlyArray<{ id: string; title: string }> } = {}) {
  return (
    <nav aria-label="On this page" className="rounded-lg border border-border bg-card p-2 lg:sticky lg:top-6 lg:border-0 lg:bg-transparent lg:p-0">
      <p className="px-2 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">On this page</p>
      <ul className="grid grid-cols-2 lg:grid-cols-1">
        {sections.map((section) => (
          <li key={section.id}>
            <a
              href={`#${section.id}`}
              className="flex min-h-[44px] items-center rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground lg:min-h-[36px]"
            >
              {section.title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function DocsContent({ engines, toolGroups, limits }: DocsContentProps) {
  const toolCount = toolGroups.reduce((sum, group) => sum + group.tools.length, 0);
  const engineWords = engineSentence(engines);

  return (
    <div className="min-w-0 space-y-14 text-[15px] leading-relaxed">
      <Section id="getting-started" title="Getting started">
        <P>{SITE_SUMMARY}</P>
        <Steps>
          <li>
            <Strong>Add your site.</Strong> In <Place>Settings → Business</Place>, paste your address and tap Analyze
            Website. GTF reads your home page and drafts the niche and the description; check them, then save. The
            address is locked after the first save, because every topic, article and number is made for it. To change
            it, write to us.
          </li>
          <li>
            <Strong>Say what is true about you.</Strong> In <Place>Settings → Voice and facts</Place>, About you is
            what a reply may say about you: with it empty, no reply is drafted. Facts for articles are the only
            first-hand facts an article may state.
          </li>
          <li>
            <Strong>Choose your image style.</Strong> In <Place>Settings → Autopilot</Place>, under Images and video,
            pick how the images of your articles look and save. Every new article then gets a featured image; until
            you do, articles go out without images. With a custom style, write what you do not want as &ldquo;no
            &hellip;&rdquo; (&ldquo;no people, no office scenes&rdquo;): every image is checked against it before it is
            made, the featured image included, and one that cannot follow it is left out rather than drawn against it.
            An article is never published without a featured image: when no picture fits both the article and your
            style, the featured image is a title card, the article&rsquo;s title on your brand colours.
          </li>
          <li>
            <Strong>Connect Search Console.</Strong> In <Place>Settings → Connections</Place>, sign in with Google and
            pick your property. GTF only reads. The first pull reaches back 90 days.
          </li>
          <li>
            <Strong>Give your X account.</Strong> Same page. GTF looks on X for fresh posts about your topics for every
            site, with nothing to turn on, and drafts replies to the best ones. Your X username lets it find the link of
            each reply you post there. If the page says X is not available yet, reading X is not set up on
            GetTrafficFast.
          </li>
          <li>
            <Strong>Connect your blog</Strong> (optional). WordPress, or a webhook for any other site. Without one,
            copy an article&apos;s HTML or Markdown and paste it wherever you publish.
          </li>
        </Steps>

        <Sub id="every-day" title="What GTF does on its own">
          <P>Times are UTC.</P>
          <Bullets>
            <li>
              <Strong>Monday, Wednesday, Friday, 10:00.</Strong> Looks for conversations on the web (Reddit, X,
              LinkedIn, GitHub, Hacker News, Quora, Stack Exchange and similar) and judges which are worth answering.
            </li>
            <li>
              <Strong>Every day, 13:20.</Strong> Looks for fresh posts on X about your topics, and for the new posts
              of the accounts you reply to most there, and drafts replies to up to five of the best. Every site takes
              part, with nothing to turn on; when there are many, the sites take turns, so yours may be searched every
              other day.
            </li>
            <li>
              <Strong>Every day, 06:00.</Strong> Autopilot keeps the calendar filled ahead and adds topics when they
              run low.
            </li>
            <li>
              <Strong>Every day, 08:00.</Strong> Writes the article of the day, checks it, and publishes it to your
              connected site when it passes.
            </li>
            <li>
              <Strong>Every day.</Strong> Reads Search Console, and the public numbers of your replies on X.
            </li>
            <li>
              <Strong>Every week.</Strong> Asks the AI answer engines your questions. The first time, if you have no
              questions yet, GTF takes them from your topics. Choose monthly, or off, in Growth → AI answers →
              Configure.
            </li>
            <li>
              <Strong>Every day, after reading Search Console.</Strong> Grows the articles Google already shows: up to
              two a day, the ones with the most clicks missing for their position. See{" "}
              <Strong>Grow what Google already shows</Strong> under Growth.
            </li>
          </Bullets>
        </Sub>
      </Section>

      <Section id="today" title="Your day in GTF">
        <P>Today is one list of the things that need a gesture from you. Do one and it leaves the list.</P>
        <Bullets>
          <li>
            <Strong>Replies.</Strong> The posts and threads worth answering, best first, each with a draft in your
            voice that passed every check: what a check refuses is fixed before you see it, and in the rare case
            nothing passes, the best draft shows the checks it missed. Read it. Fix it says what is wrong, and the
            draft is rewritten to pass. Reply on X opens X with the
            draft typed in; anywhere else, copy it and open the thread. You post it, then tap I posted it.
            A Reddit thread also gets an original post for that subreddit, on the same topic and with no product
            or link, because Reddit removes replies from profiles that have not posted: Copy &amp; open subreddit fills
            the title and copies the text, you submit it, then tap I posted it under the post. The thread stays
            open for the reply. Over MCP, mark_original_post_published records it.
          </li>
          <li>
            <Strong>Post on X.</Strong> Connect the X account a site posts from, once, in{" "}
            <Place>Settings → Connections → X</Place> (or from the Getting started checklist): you sign in on X and
            allow it there. Then a reply to a post that mentions or quotes that account (or answers it) gets a Post on
            X button: one press posts that reply from that account, and it is marked as posted with its link. X lets
            an app reply only to posts like these; every other reply still opens in X for you to post, exactly as
            before. If X refuses a reply anyway, X opens with it typed in, in the same press. GTF never posts on its
            own, on a schedule, or anywhere but X from the account you connected. Each site connects its own account,
            or the same one; Disconnect revokes it. Once connected, its @username is the site&apos;s X account, so you
            are not asked for it.
          </li>
          <li>
            <Strong>Post of the day.</Strong> With an X account connected, GTF prepares one post of your own a day for
            it, made from your own material: a new article (its main answer and its link), one concrete point from your
            articles or your Facts for articles, a question people ask in your niche answered in your voice, or the idea
            of one of your replies that did well (never naming the person it answered). The kinds take turns, and each
            draft says what it was made from. It states nothing that material does not say, and makes no claim it
            cannot back. It appears first in Also today with Post on X, Edit and Skip: GTF never posts it without your
            press, and a draft you leave expires after 48 hours. When there is nothing new to make one from, the card
            says so. Choose none, 1, 2 or 3 a day in <Place>Settings → Connections → X</Place> (1 by default). Over MCP,
            get_today shows it, list_x_post_drafts lists them, edit_x_post_draft and skip_x_post_draft act on one, and
            post_on_x with postDraftId posts it after your yes. Their views and likes are read once a day, like your
            replies&apos;, and shown apart in Growth.
          </li>
          <li>
            <Strong>Three views.</Strong> To do is what waits for you; when nothing does, it says what GTF did today
            (articles published, overlapping pages fixed, a post drafted for your X account, conversations found) and
            what it does next. Posted is the replies you posted, with their
            link and their numbers on X. Archive is what you set aside, and you can bring it back. A post past the
            time a reply still matters leaves To do for Archive by itself: an X post after two days, a LinkedIn post
            after two weeks. A row says when that comes within a day (&quot;expires in 3h&quot;), and To do says how many
            left it in the last 24 hours, so nothing disappears without a word; they can still be answered from
            Archive. Your agent&apos;s To do (list_reply_inbox) is the same list as the screen&apos;s, row for row, and
            get_today returns the same count (expired).
          </li>
          <li>
            <Strong>Several sites.</Strong> Today shows the site chosen in the site menu. When another of your sites has
            replies waiting, Today says how many, with a button that switches to it. Your agent&apos;s get_today names
            the site it read (site) and the others with their To do (otherSites), so the agent and the screen never talk
            about different sites without saying so.
          </li>
          <li>
            <Strong>Where you reply.</Strong> In <Place>Settings → Voice and facts</Place>, turn off a platform you never
            post on: GTF stops searching it and its finds leave To do (your agent: update_voice_settings with
            excludedSurfaces). GTF also pauses a platform by itself when you never posted a reply there after 10
            proposals went by, and looks there again once you post one.
          </li>
          <li>
            <Strong>Your daily goal.</Strong> &ldquo;3 of 5 today&rdquo; counts the replies you marked as posted
            today. Set the goal in <Place>Settings → Voice and facts</Place>, or leave it empty for a plain count.
          </li>
          <li>
            <Strong>Also today.</Strong> Things that need you once: the link of a reply GTF could not find, a
            sentence in About you that may be out of date (open it to read the whole sentence), a change to apply
            to an article on page 3. They show only when there is one. For a sentence that is out of date, tap Still
            true, or type what changed in your own words (&ldquo;I moved to Lisbon in November&rdquo;) and tap Update:
            GTF rewrites About you so the new fact replaces the old one in the same voice, shows you the new sentence,
            and adds nothing you did not say. If the rewrite does not go through, your words stay in the field and
            &ldquo;Or edit it in Settings&rdquo; opens that sentence in <Place>Settings → Voice and facts</Place>, where
            editing it also clears the card. Over MCP, update_about_you_fact does the same (one AI call, 20 a day). An
            article never waits for you here: when one fails a quality check, GTF fixes
            it by itself.
          </li>
          <li>
            <Strong>The link of your reply.</Strong> On X, GTF finds it by itself 2 minutes, 15 minutes, 2 hours and 12
            hours after you mark the reply as posted, once it knows your X account. The first time you mark a reply on
            X as posted and GTF does not know it, it asks for it under the reply: type your username once for that
            site, or change it later in <Place>Settings → Connections</Place>. Over MCP, mark_reply_posted says when
            it is needed and update_voice_settings saves it (xHandle). Up to 25 new replies a site a day are looked
            for; anywhere else, or past that, paste the link.
          </li>
        </Bullets>
        <Callout title="Three rules that do not change">
          <Bullets>
            <li>GTF never posts on its own. Nothing goes to X without your press of Post (or your yes to your AI agent), and nothing goes to Reddit or anywhere else at all.</li>
            <li>A reply names no product and carries no link. The answer is the whole reply.</li>
            <li>
              A reply says only what is true. It speaks from About you, and a claim it cannot ground is refused before
              you see the draft.
            </li>
          </Bullets>
        </Callout>
      </Section>

      <Section id="content" title="Articles and topics">
        <P>Content is your blog: a calendar with one article a day, and the topics coming next.</P>
        <Bullets>
          <li>
            <Strong>The calendar first.</Strong> Content opens on the calendar: every article on its day, with its
            state. Open one to read it, regenerate it or publish it; a failed one can be put back in the queue, and
            any one can be taken off the calendar. On a computer it is a month grid where you can drag an article that is
            not written yet to another day; on a phone, a list by day, what is coming first. Above it: whether
            Autopilot is on, what its last run did, and the way to your topics. Under it: the topics Autopilot picks
            next.
          </li>
          <li>
            <Strong>One article a day.</Strong> Each topic on the calendar becomes an article on its day: researched
            against the pages that rank now, written for your business, checked, then published to your connected
            site. Without a connected site it stays on the calendar, ready to copy.
          </li>
          <li>
            <Strong>Next topics.</Strong> Ideas from your site&apos;s profile, with search volume and difficulty as a
            model&apos;s estimates, labelled so; and questions people ask in the threads GTF found for you, which
            Autopilot adds by itself, a few a day. Each topic is tagged with the kind of search it answers:
            Comparison, How-to (about a tool your audience uses), Problem, or Core topic. Autopilot aims each week
            for one or two comparisons, two how-tos and two or three problem pieces when the pool has them, and a
            comparison only ever names products your own site&apos;s data names. Two topics that overlap (&ldquo;best
            ecommerce platform&rdquo; and &ldquo;e-commerce platforms&rdquo; are one topic) are never both added,
            scheduled, written or published: the second is left out, with the topic it overlaps.
          </li>
          <li>
            <Strong>Overlapping articles are fixed for you.</Strong> Two articles on one topic compete with each other.
            Every day GTF keeps the stronger one (most clicks in Search Console, then impressions, then the better
            position, then the older) and fixes the weaker, a couple of live pages a site a day: if the weaker page
            already gets impressions for a different search, its headline, search title and description are rewritten
            around that search; otherwise it gets a link to the stronger article near its top and is never promoted
            again. A draft that overlaps is held, never published; a duplicate on the calendar comes off it. No page is
            unpublished, deleted or redirected, and there is nothing to do on your site or your hosting: Content says
            &ldquo;Fixing N overlapping groups&rdquo; and what was done, until none is left. Where your site cannot take
            updates (no connected site, or a WordPress post published without its id), the change is saved in GTF and
            Content says so.
          </li>
          <li>
            <Strong>Regenerate never changes a live page by itself.</Strong> On a published article,{" "}
            <Place>Regenerate</Place> writes a new version and keeps it for you: the article shows{" "}
            <Place>New version ready</Place> with the live text and the new one side by side and what the checks
            found. <Place>Publish this version</Place> puts it on your site, <Place>Discard</Place> drops it. Add
            instructions (what to change, what to keep) before you regenerate; they guide the writer, but facts still
            come only from Facts for articles, About you and your business profile. An article is never allowed to
            say your business offers a feature, channel, integration, price or rating those do not state, or to name a
            company no source names: such a version is held with the reason in words. <Place>Versions</Place> lists
            every earlier version, and <Place>Restore</Place> puts one back (the current one is kept). From MCP:{" "}
            <Code>generate_article</Code> with <Code>instructions</Code>, <Code>apply_article_revision</Code>,{" "}
            <Code>discard_article_revision</Code>, <Code>list_article_versions</Code>,{" "}
            <Code>restore_article_version</Code>.
          </li>
          <li>
            <Strong>Edit an article&apos;s title or text.</Strong> Open any written or published article on Content and press{" "}
            <Place>Edit</Place> to change its title (the headline), its search title, its description and its text
            (Markdown: paste your own corrected version; it is published as you wrote it, and anything the checks
            notice is shown to you). The old
            version is kept; a published article is updated on your site through your connection. With the webhook all
            three change; with WordPress the headline and the description change, and WordPress shows the headline as
            the search title unless an SEO plugin sets its own. The address (slug) never changes: a new address would be
            a new page, losing its Search Console history and every link to it. From MCP: <Code>update_article</Code>
            (<Code>bodyMarkdown</Code> for the text), with your yes.
          </li>
          <li>
            <Strong>Autopilot</Strong> is on for every site, with nothing to turn on. It keeps the calendar filled
            ahead (14 days unless you choose another number) and adds topics when fewer than 10 are left. That buffer
            is your review window: an article sits on the calendar for those days before it is written, so you can
            remove it first. GTF writes and publishes to your connected site without asking each time; with no site
            connected, nothing is published. Each of your sites has its own Autopilot setting, and{" "}
            <Place>Settings → Autopilot</Place> turns it off. After every daily run, Content says what it did for the
            site (articles scheduled, topics and questions added, overlapping topics merged) and, when it left days
            empty, why: no new topic found, today&apos;s limit for AI work, or no active plan.
          </li>
          <li>
            <Strong>Images.</Strong> Every new article gets a generated featured image, included in your plan, once you
            choose how your images look: in <Place>Settings → Autopilot</Place>, under Images and video, pick a style
            and save. Until then articles go out without images, and Getting started, Content and the article say so.
            There you can also add your brand colors, allow up to three more images in the text, and turn off the
            YouTube video each article looks for: one that teaches what a section explains, never one that shows a
            competitor&apos;s product.
          </li>
        </Bullets>

        <Sub id="article-waiting" title="When an article fails a quality check">
          <P>An article is held back, never published as written, only for a problem that can be checked:</P>
          <Bullets>
            <li>a fact or a number that is in neither the research nor your Facts for articles;</li>
            <li>a wrong or broken link;</li>
            <li>a factual error against the research or your facts;</li>
            <li>unsafe content.</li>
          </Bullets>
          <P>
            A matter of taste never holds an article. A figure is checked against the research, your Facts for
            articles and your business description, so what your business says about itself counts as a source.
          </P>
          <P>
            You do not have to do anything. GTF rewrites the article once more, told exactly what is wrong. If that
            does not fix it, GTF takes out the paragraph or list item that states the problem and checks the article
            again. If it still cannot pass, that day&apos;s article is skipped and marked Skipped in Content, nothing
            is published, and the next articles are written as planned. Each step is recorded on the article. Over
            MCP, get_content shows the same.
          </P>
        </Sub>

        <Sub id="ai-crawlers" title="Be readable by AI answer engines">
          <P>
            An answer engine can only cite a page its crawler may read, and your robots.txt decides that. Two kinds of
            crawler matter:
          </P>
          <Bullets>
            <li>
              <Strong>Search and answer crawlers</Strong> ({AI_ANSWER_CRAWLERS.join(", ")}) read a page so an engine
              can find it, or fetch it when someone asks about it. Blocking them keeps you out of that engine&apos;s
              answers.
            </li>
            <li>
              <Strong>Training crawlers</Strong> ({AI_TRAINING_CRAWLERS.join(", ")}) decide whether your pages may be
              used to train models. Blocking them does not remove you from search; allowing them is your call.
              Google-Extended also covers grounding answers in Google&apos;s Gemini apps.
            </li>
          </Bullets>
          <P>
            <Strong>On WordPress</Strong>, add these lines to your robots.txt: in your SEO plugin&apos;s robots.txt
            editor (Yoast SEO and Rank Math both have one), or in a robots.txt file at the root of your site. They
            repeat WordPress&apos;s own rule for <Code>/wp-admin/</Code>, because a crawler named in a group of its own
            stops reading the rules written for every crawler (<Code>User-agent: *</Code>).
          </P>
          <CopyText text={wordpressRobotsSnippet()} label="Copy the robots.txt lines" small />
          <P>
            <Strong>llms.txt</Strong> is a plain-text list of your main pages at <Code>/llms.txt</Code>, for language
            models. It is a proposal, not a standard: no engine promises to read it. On WordPress, recent versions of
            Yoast SEO and Rank Math can generate one from your published posts, which beats a file written once and
            never updated. A site that receives articles by webhook can serve one too: the prompt in{" "}
            <Place>Settings → Connections → Webhook</Place> asks your coding agent for both.
          </P>
          <P>
            These lines help crawlers find and read your pages. They do not make an engine cite you, and GTF cannot
            tell you that they did: no engine says why it cited a page, and whether you are cited is sampled, see{" "}
            <a href="#ai-answers" className="text-foreground underline underline-offset-4">
              AI answers, sampled
            </a>
            .
          </P>
        </Sub>
      </Section>

      <Section id="growth" title="Growth">
        <P>
          Growth puts this week next to the week before: your replies on X, Google, and AI answers. Each number says
          where it comes from.
        </P>
        <P>
          Under Google, <Strong>Top searches on Google</Strong> lists what people typed when Google showed your site:
          each search with its impressions, clicks and position, and the article or page it lands on. Open an article
          to see the searches that show it. An agent reads the same list with get_search_queries.
        </P>
        <Sub title="Grow what Google already shows">
          <P>
            Google often shows an article for a search, at positions 4 to 20, and few people click it: the title does
            not say what they searched, or the page does not answer it at once. Writing more articles does not fix
            that. So every day, with Search Console connected, GTF picks up to 2 articles with the most clicks missing
            (impressions times the gap between the click rate their position should earn and the one they get) and
            gives each only what it needs, in this order:
          </P>
          <Bullets>
            <li>a headline, search title and description that say the search the page already gets most impressions for;</li>
            <li>2 or 3 sentences answering that search right under the headline, taken from the article itself;</li>
            <li>links to it from 2 or 3 of your related articles, with words close to the search;</li>
            <li>a short FAQ from the other searches that show the page, answered only from the article (a question it cannot answer is left out).</li>
          </Bullets>
          <P>
            Every text is checked: the search in it, the lengths, no clickbait, no figure or year the article does not
            state, and nothing your sources do not say. The address never changes, and every earlier version is kept
            (the article&apos;s Versions). If your site takes updates the changes go live; otherwise they wait for you in
            Today. Each article is changed at most once in 21 days, and 21 days later Growth shows its click rate and
            position before and after, under <Strong>Growing</Strong>. The click rate a position should earn is a rough
            yardstick from public studies, not a measurement of your site. While 5 or more articles wait, Autopilot
            writes one new article every 2 days instead of every day. Turn it off in Settings → Autopilot (Grow the
            articles Google already shows). An agent reads it with list_growth_opportunities; get_article and
            list_article_versions show the changes per article.
          </P>
        </Sub>
      </Section>

      <Section id="how-we-measure" title="How we measure">
        <P>A number GTF has not measured reads &ldquo;not measured&rdquo;, never 0. Zero means it was measured and was zero.</P>
        <Sub title="Google">
          <Bullets>
            <li>
              Clicks and impressions come from Search Console: counted by Google, not estimated. GTF reads them every
              day and matches each page to your article by its address; a page it cannot match is left out, never
              guessed.
            </li>
            <li>
              The live link is the address your site serves the post at. Right after each delivery GTF opens the
              address your site answered, follows its permanent redirects on the same domain, and reads the
              page&apos;s canonical tag: a canonical on the same host that opens directly becomes the live link. The
              Google index check, Search Console matching and the links to the post from your other articles all use
              it. If the page cannot be opened yet, the address your site answered is kept and checked again later.
            </li>
            <li>
              An article keeps every address it has had. If your site moves a post with a permanent redirect (301 or
              308) on the same domain, GTF follows it within a few days, updates the live link, and keeps counting
              Google&apos;s numbers for the old address too. If you add a language prefix (from /blog/post to
              /en/blog/post), both addresses count for the same article. A temporary redirect or one to another site
              is noted and the link is left alone; a page that answers 404 is shown on the article, which is kept.
              Your blog address in Settings is never changed for you: get_business suggests it when the moves agree.
              From MCP, get_article answers liveUrl.
            </li>
            <li>
              Google settles each day over about three days, so the newest days arrive late. A day not settled yet is
              missing, not zero.
            </li>
            <li>
              Positions are Google&apos;s average from Search Console, weighted by impressions, to one decimal. Without
              Search Console, a position GTF read from a results page itself, marked as such. The two are never mixed
              in one line.
            </li>
            <li>
              Searches come from Search Console too, read with the daily sync for the last 7 and 28 settled days.
              Google does not list rare searches, to protect privacy, so the searches add up to fewer impressions and
              clicks than the page totals. Before the first sync, the list says so; it never shows zero searches.
            </li>
            <li>
              Pages on Google come from Google&apos;s URL Inspection, in Google&apos;s own words. A page never checked
              is &ldquo;not checked&rdquo;, never &ldquo;not indexed&rdquo;.
            </li>
          </Bullets>
        </Sub>
        <Sub title="X">
          <Bullets>
            <li>
              Views, likes, replies and reposts are X&apos;s public counters for your posted replies, read once a day
              for the 14 days after posting, for replies whose link is known.
            </li>
            <li>
              They are running totals. This week&apos;s views are the views so far of the replies you posted this
              week, not the views that happened this week. Last week is read as of its own last day, so the two weeks
              compare replies of the same age.
            </li>
            <li>
              Followers are your X account&apos;s, read once a day. X&apos;s public numbers have no profile visits, so
              GTF has none either.
            </li>
          </Bullets>
        </Sub>
        <Sub id="ai-answers" title="AI answers, sampled">
          <P>
            No answer engine says whether it cited you, so GTF samples. On each run it asks each engine your questions,
            once each and up to the number per run you set, and looks for your site among the sources each answer
            returned.{" "}
            {engineWords ? `The engines asked today: ${engineWords}.` : "No answer engine is switched on right now, so nothing is asked."}
          </P>
          <Bullets>
            <li>Per engine, never averaged: engines disagree, and an average describes nothing.</li>
            <li>Under 10 readable answers, a count (&ldquo;2 of 7&rdquo;), not a percent.</li>
            <li>An answer that could not be read is left out, not counted as &ldquo;not cited&rdquo;.</li>
            <li>Not measured means GTF has not asked yet. 0 means it asked and you were not cited.</li>
            <li>Two runs are compared only when they asked the same questions of the same engines.</li>
            <li>Runs are weekly unless you choose monthly or off; Run now asks at once.</li>
            <li>The pages the answers cited instead of you can become places to reply, in Today.</li>
          </Bullets>
          <P>
            Not shown: engines GTF does not ask ({notAskedEngines(engines)}), sentiment, and a single
            &ldquo;visibility score&rdquo;.
          </P>
        </Sub>
      </Section>

      <Section id="claude" title="Use GTF from Claude">
        <P>
          Everything you can do on these screens is also a tool Claude can call, through MCP: the same checks, your
          sites only. Ask for what you would do here: &ldquo;what should I reply to today?&rdquo;, &ldquo;draft a reply
          to this post&rdquo;, &ldquo;how did last week go?&rdquo;.
        </P>
        <P>
          The full MCP reference, for any client (Claude, ChatGPT, Cursor, VS Code, your own), with every tool, the
          permissions, the limits and the error codes, is at{" "}
          <Link href="/docs/mcp" className="text-foreground underline underline-offset-4">
            {SITE_URL}/docs/mcp
          </Link>
          . Using GTF through MCP needs an active plan on your account.
        </P>
        <Sub id="claude-app" title="On claude.ai, the desktop app or your phone (no key)">
          <Steps>
            <li>
              In Claude, open <Place>Customize → Connectors</Place> and choose <Place>Add custom connector</Place>. On a
              Team or Enterprise plan an Owner adds it in Organization settings → Connectors, then each member
              connects.
            </li>
            <li className="space-y-2">
              <span className="block">Paste this address. Leave the OAuth client ID and secret empty:</span>
              <CopyText text={MCP_URL} label="Copy the MCP address" />
              <span className="block">If Claude asks how it identifies itself, choose Register automatically.</span>
            </li>
            <li>
              <Place>Add</Place>, then <Place>Connect</Place>. Sign in to GetTrafficFast if asked.
            </li>
            <li>
              Choose what Claude may do: Read and Write are ticked; untick Write for a read-only connection. Choose
              the site: with all your sites, Claude acts on the one you name, else your oldest, until you tell it
              another default. Then <Place>Allow</Place>.
            </li>
          </Steps>
          <P>
            To disconnect it: <Place>Settings → Claude and API</Place>, Connected apps, Revoke.
          </P>
        </Sub>
        <Sub id="claude-code" title="In Claude Code (with a key)">
          <Steps>
            <li>
              In <Place>Settings → Claude and API</Place>, create a key: it gets Read and Write. Copy it: it is shown
              once.
            </li>
            <li className="space-y-2">
              <span className="block">Run this, with your key in place of gtf_…:</span>
              <CopyText text={CLAUDE_CODE} label="Copy the Claude Code command" small />
              <span className="block">
                With a key for every site, add <Code>--header &quot;x-gtf-business: &lt;site id&gt;&quot;</Code> to
                choose one.
              </span>
            </li>
          </Steps>
        </Sub>
        <Sub id="routine" title="Run your day from Claude">
          <P>
            Two ready-made prompts walk Claude through your routine, one step at a time, with the same rules as the
            screens. They call the tools only as you go, and ask before anything goes out in public.
          </P>
          <Bullets>
            {PROMPTS.map((prompt) => (
              <li key={prompt.name}>
                <Code>{prompt.name}</Code> <Strong>{prompt.title}.</Strong> {prompt.description}
                {prompt.arguments.length > 0 ? (
                  <>
                    {" "}
                    Optional: {prompt.arguments.map((arg, index) => (
                      <span key={arg.name}>
                        <Code>{arg.name}</Code>
                        {index < prompt.arguments.length - 1 ? ", " : ""}
                      </span>
                    ))}
                    .
                  </>
                ) : null}
              </li>
            ))}
          </Bullets>
          <Steps>
            <li>
              <Strong>On claude.ai and the apps:</Strong> in a chat, open the <Place>+</Place> menu, choose
              GetTrafficFast, then the prompt. If your Claude does not list prompts there, write &ldquo;run my day in
              GetTrafficFast&rdquo;: the tools are the same.
            </li>
            <li className="space-y-2">
              <span className="block">
                <Strong>In Claude Code:</Strong> each prompt is a slash command, its arguments after it:
              </span>
              <CopyText text={ROUTINE_COMMAND} label="Copy the Claude Code command" small />
            </li>
          </Steps>
          <P>
            For each reply, Claude shows the post and the draft and asks: approve, fix or skip. Approve gives you the
            link that opens X with the reply typed in (on Reddit, the text to copy, and first an original post for the
            subreddit). You post it yourself, then tell Claude, and it marks it as posted. For a post that mentions or quotes the X account you connected, Claude can offer to post it from
            that account instead, and does only after your yes to that reply. Neither GTF nor Claude ever posts on
            its own.
          </P>
        </Sub>
        <Callout title="What Claude cannot do">
          <Bullets>
            <li>Post anywhere on its own. It hands you the link and you post; the one exception is Post on X from your connected account, for a post that mentions you or the post of the day it prepared, after your press or your yes. Never Reddit or any other site.</li>
            <li>Create or revoke keys. Only you can, signed in.</li>
            <li>Connect WordPress or a webhook: a password or a secret never passes through a chat.</li>
            <li>
              Go past the daily limits, whatever it is asked: they hold for Claude as for the screens. Autopilot,
              images and the weekly check are already on.
            </li>
          </Bullets>
        </Callout>
      </Section>

      <Section id="tools" title="The tools">
        <P>
          {toolCount} tools today, listed from the same registry the server runs. Each one does what its screen does,
          with the same checks. The full descriptions and schemas are public at{" "}
          <a href={TOOLS_URL} className="text-foreground underline underline-offset-4 break-all">
            {TOOLS_URL}
          </a>
          .
        </P>
        {/* Folded so a phone can scroll past 80 rows; the rows stay in the HTML for readers and agents. */}
        <div className="space-y-3">
          {toolGroups.map((group) => (
            <details key={group.id} className="group overflow-hidden rounded-lg border border-border bg-card">
              <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-3 px-3 py-2 [&::-webkit-details-marker]:hidden">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-semibold">
                    {group.title} <span className="text-sm font-normal text-muted-foreground">· {group.tools.length}</span>
                  </span>
                  <span className="text-sm text-muted-foreground">{group.note}</span>
                </span>
                <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-90">
                  ›
                </span>
              </summary>
              <ul className="divide-y divide-border border-t border-border">
                {group.tools.map((tool) => (
                  <li key={tool.name} className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:items-baseline sm:gap-3">
                    <code className="font-mono text-[13px] text-foreground break-all sm:w-64 sm:shrink-0">{tool.name}</code>
                    <span className="text-sm text-muted-foreground">{tool.title}</span>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      </Section>

      <Section id="api" title="API">
        <P>Every tool is also a plain HTTPS call, for scripts and other agents.</P>
        <Bullets>
          <li>
            <Code>POST {TOOLS_URL}/&lt;name&gt;</Code> runs one tool. The body is its input as JSON; the answer is
            its output as JSON.
          </li>
          <li>
            <Code>GET {TOOLS_URL}</Code> lists every tool, with its permissions and the JSON Schemas of its input and
            output. No key needed.
          </li>
          <li>
            Send <Code>Authorization: Bearer gtf_…</Code>. Keys are made in <Place>Settings → Claude and API</Place>,
            shown once, and kept only as a fingerprint. A key cannot create, list or revoke keys.
          </li>
          <li>
            A key for one site acts on that site. A key for every site acts on its default site (your oldest, until
            changed with <Code>set_default_site</Code> or in Settings), unless{" "}
            <Code>x-gtf-business: &lt;site id&gt;</Code> names another, or a call names one with the tools&apos;{" "}
            <Code>site</Code> argument (its name, domain or id); <Code>whoami</Code> says which.
          </li>
          <li>
            An error is <Code>{`{ "error": { "code", "message", "hint" } }`}</Code>. The code is stable: branch on it.
          </li>
        </Bullets>
        <CopyText text={CURL} label="Copy the example call" small />

        <Sub title="Permissions">
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {SCOPE_COPY.map((scope) => (
              <li key={scope.id} className="px-3 py-2 text-sm">
                <span className="font-medium">{scope.label}</span>
                <span className="text-muted-foreground"> · {scope.detail}</span>
              </li>
            ))}
          </ul>
          <P>
            A new key or connection gets Read and Write; untick Write to make it read-only. What the work costs is
            included in your plan; the daily limits below bound it.
            Keys and connections made before December 2026 keep working as they are, with nothing to redo.
          </P>
        </Sub>

        <Sub id="limits" title="Limits">
          <Bullets>
            <li>{limits.perMinute} calls a minute per key or connected app, whatever the tool.</li>
            <li>
              Daily caps on paid tools, per key and for the whole account (screens included):{" "}
              {limits.daily.map((entry, index) => (
                <span key={entry.label}>
                  <Code>{entry.label}</Code> {entry.cap}
                  {index < limits.daily.length - 1 ? ", " : ""}
                </span>
              ))}
              .
            </li>
            <li>
              Per account: {limits.drafts} reply drafts and {limits.corrections} fixes a day, and one article a day on
              each site&rsquo;s calendar.
            </li>
            <li>
              A daily limit on AI work overall, so nothing runs away. If you reach it, the screen
              and the API say so and when it resets (<Code>spend_cap_reached</Code>), and queued work waits and goes
              on by itself.
            </li>
            <li>Caps count a rolling 24 hours, and open up again within a day.</li>
            <li>
              Settings → Billing shows each limit and what is used, and so does the <Code>get_plan_usage</Code> tool.
              The plan is a fixed price: nothing here is billed per use.
            </li>
          </Bullets>
        </Sub>
      </Section>

      <Section id="contact" title="Contact">
        <P>
          Write to{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} className="text-foreground underline underline-offset-4 break-all">
            {CONTACT_EMAIL}
          </a>
          . There is no form. {OPERATOR_NAME || "The maintainer"} reads it.
        </P>
        <P>
          Not a customer yet? <Link href="/pricing" className="text-foreground underline underline-offset-4">See the plan</Link>.
        </P>
      </Section>
    </div>
  );
}
