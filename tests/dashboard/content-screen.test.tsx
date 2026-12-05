import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The Content screen (`/content`) as it renders, and where the old Articles
 * and Keywords addresses go. Pinned: the calendar is the page, under the
 * Autopilot state and the links to the topics; a topic says where it came
 * from (an old one says it was not recorded, never a guess) and shows no
 * number; the notices appear only with something in them; every control is
 * 44px on a phone; the old addresses, All articles included, redirect with
 * their query string, so `?article=<id>` still opens that article.
 */

const nav = vi.hoisted(() => ({ to: null as string | null }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    nav.to = to;
    throw new Error("NEXT_REDIRECT");
  },
}));
// The board reads the articles itself: here it only has to be on the page.
vi.mock("@/components/dashboard/calendar-view", () => ({
  CalendarView: () => <div data-testid="calendar-view" />,
}));

import { ContentHeader, ContentTop, NextTopicsList, OverlapStatusLine, QuestionsWaitingLink } from "@/components/content/content-parts";
import ContentPage from "@/app/(app)/content/page";
import ContentArticlesPage from "@/app/(app)/content/articles/page";
import type { ContentView } from "@/lib/calendar/content";
import { IMAGE_STYLE_PATH, NO_IMAGE_STYLE_LINE } from "@/lib/media/settings";
import { articlePath, CONTENT_PATHS, withQuery } from "@/lib/content-paths";
import LegacyCalendarPage from "@/app/(app)/dashboard/calendar/page";
import LegacyKeywordsPage from "@/app/(app)/keywords/page";
import LegacyDashboardKeywordsPage from "@/app/(app)/dashboard/keywords/page";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};

const VIEW: ContentView = {
  today: "2026-11-14",
  site: { name: "Acme", host: "acme.test" },
  autopilot: true,
  autopilotRun: { state: "stalled", message: "5 days of the next 14 have no article: no topic was left to schedule.", lastRun: null },
  imageStyle: { chosen: true, message: null, href: "/settings/automation#images" },
  todayArticle: null,
  week: [],
  nextTopics: [],
  topicsTotal: 12,
  topicsHeldBack: 0,
  overlapGroups: 2,
  overlapStatus: {
    groups: 2,
    pending: 1,
    recent: [
      {
        action: "consolidate",
        status: "applied",
        articleId: "a-2",
        keeperArticleId: "a-1",
        keyword: "garden hose reels",
        keeperKeyword: "best garden hose reel",
        query: null,
        detail: null,
        sentence: '"garden hose reels" was folded into "best garden hose reel": it links to it near the top and is no longer promoted. The page stays live.',
        createdAt: "2026-11-14T07:20:00Z",
      },
    ],
    fixesReadable: true,
    summary: "Fixing 2 groups of overlapping topics (1 change in progress). GetTrafficFast resolves them on its own, a few pages a day: each weaker page is retargeted on a search it already gets, or folded into the stronger one with a link. Nothing needs doing on the site.",
  },
  questionsWaiting: null,
  articlesTotal: 41,
};

describe("the old addresses", () => {
  const go = async (page: (p: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => Promise<void>, params: Record<string, string | string[] | undefined>) => {
    nav.to = null;
    await expect(page({ searchParams: Promise.resolve(params) })).rejects.toThrow("NEXT_REDIRECT");
    return nav.to;
  };

  it("send Articles to the calendar and Keywords to the topics, query string kept", async () => {
    expect(await go(LegacyCalendarPage, {})).toBe("/content");
    expect(await go(LegacyCalendarPage, { view: "list" })).toBe("/content?view=list");
    expect(await go(LegacyKeywordsPage, { search: "seo", tag: ["a", "b"] })).toBe("/content/topics?search=seo&tag=a&tag=b");
    expect(await go(LegacyDashboardKeywordsPage, { search: "ai seo" })).toBe("/content/topics?search=ai+seo");
  });

  it("send All articles to the calendar, keeping the article to open", async () => {
    expect(await go(ContentArticlesPage, {})).toBe("/content");
    expect(await go(ContentArticlesPage, { article: "art-1" })).toBe("/content?article=art-1");
    expect(await go(ContentArticlesPage, { article: "art-1", view: "list" })).toBe("/content?article=art-1&view=list");
    expect(await go(LegacyCalendarPage, { article: "art-1" })).toBe("/content?article=art-1");
  });

  it("link one article to the calendar with its modal open", () => {
    expect(articlePath("art-1")).toBe("/content?article=art-1");
    expect(articlePath("a b&c")).toBe("/content?article=a%20b%26c");
    expect(CONTENT_PATHS.home).toBe("/content");
  });

  it("builds the target with every value of the query, and nothing when there is none", () => {
    expect(withQuery("/content", undefined)).toBe("/content");
    expect(withQuery("/content", { a: undefined })).toBe("/content");
    expect(withQuery("/content", { q: "a&b" })).toBe("/content?q=a%26b");
  });
});

describe("the top line", () => {
  it("says whether Autopilot is on and links to its settings", () => {
    const on = renderToStaticMarkup(<ContentHeader view={{ autopilot: true, site: { name: "Acme", host: "acme.test" } }} />);
    expect(text(on)).toBe("Content One article a day for acme.test. Autopilot on");
    expect(on).toContain('href="/settings/automation"');
    const off = renderToStaticMarkup(<ContentHeader view={{ autopilot: false, site: { name: "Acme", host: "acme.test" } }} />);
    expect(text(off)).toBe("Content Autopilot off");
  });

  it("says what the last run did, and why it left days empty when it did", () => {
    const stalled = renderToStaticMarkup(
      <ContentHeader
        view={{
          autopilot: true,
          site: { name: "Acme", host: "acme.test" },
          autopilotRun: { state: "stalled", message: "5 days of the next 14 have no article: no topic was left to schedule.", lastRun: null },
        }}
      />
    );
    expect(text(stalled)).toContain("Autopilot: 5 days of the next 14 have no article: no topic was left to schedule.");
    expect(stalled).toContain('role="status"');
    const working = renderToStaticMarkup(
      <ContentHeader
        view={{ autopilot: true, site: { name: "Acme", host: "acme.test" }, autopilotRun: { state: "working", message: "Last run scheduled 1 article.", lastRun: null } }}
      />
    );
    expect(text(working)).toContain("Last run scheduled 1 article.");
    expect(working).not.toContain('role="status"');
  });

  it("says articles go out without images until the image style is chosen, with the link to choose it", () => {
    const waiting = renderToStaticMarkup(
      <ContentHeader
        view={{
          autopilot: true,
          site: { name: "Acme", host: "acme.test" },
          imageStyle: { chosen: false, message: NO_IMAGE_STYLE_LINE, href: IMAGE_STYLE_PATH },
        }}
      />
    );
    expect(waiting).toContain('data-testid="image-style-line"');
    expect(text(waiting)).toContain("Articles go out without images until you choose an image style.");
    expect(text(waiting)).toContain("Choose a style");
    expect(waiting).toContain('href="/settings/automation#images"');
    const chosen = renderToStaticMarkup(
      <ContentHeader view={{ autopilot: true, site: { name: "Acme", host: "acme.test" }, imageStyle: VIEW.imageStyle }} />
    );
    expect(chosen).not.toContain("image-style-line");
    expect(text(chosen)).not.toContain("without images");
  });
});

describe("the page", () => {
  it("is the calendar, under the title", () => {
    const html = renderToStaticMarkup(<ContentPage />);
    expect(html).toContain('data-testid="calendar-view"');
    expect(html.indexOf(">Content</h1>")).toBeGreaterThan(-1);
    expect(html.indexOf(">Content</h1>")).toBeLessThan(html.indexOf('data-testid="calendar-view"'));
    // Nothing of the old first view: no week strip, no today card, no board of its own.
    expect(html).not.toContain("This week");
    expect(html).not.toContain("All articles");
  });

  it("puts the Autopilot state and its last run above the calendar, and nothing to pick or resolve", () => {
    const html = renderToStaticMarkup(<ContentTop view={VIEW} failed={false} onRetry={noop} />);
    const shown = text(html);
    expect(shown).toContain("Autopilot on");
    expect(shown).toContain("Autopilot: 5 days of the next 14 have no article: no topic was left to schedule.");
    expect(html).toContain('role="status"');
    // Autopilot picks the next topics and merges overlapping ones itself:
    // no chip asks the person to do either (2026-12-01).
    expect(shown).not.toContain("Next topics");
    expect(shown).not.toContain("to pick from");
    expect(shown).not.toMatch(/overlap/i);
    expect(html).not.toContain("#overlapping-topics");
  });

  it("shows the title alone while loading, and a way to read again when it failed", () => {
    expect(text(renderToStaticMarkup(<ContentTop view={null} failed={false} onRetry={noop} />))).toBe("Content");
    const failed = renderToStaticMarkup(<ContentTop view={null} failed onRetry={noop} />);
    expect(failed).toContain('role="alert"');
    expect(text(failed)).toContain("Try again");
  });
});

describe("next topics", () => {
  const topics = [
    { id: "t1", keyword: "rfm analysis", source: "autopilot" as const, sourceUrl: null, starred: false, intent: "product_adjacent" as const },
    { id: "t2", keyword: "Is SMS marketing worth it?", source: "question" as const, sourceUrl: "https://www.reddit.com/r/shops/1/", starred: false, intent: "product_adjacent" as const },
    { id: "t3", keyword: "loyalty ideas", source: "manual" as const, sourceUrl: null, starred: false, intent: "product_adjacent" as const },
    { id: "t4", keyword: "web push", source: "unknown" as const, sourceUrl: null, starred: false, intent: "product_adjacent" as const },
    { id: "t5", keyword: "Klaviyo alternatives", source: "autopilot" as const, sourceUrl: null, starred: false, intent: "comparison" as const },
    { id: "t6", keyword: "why do my emails get no clicks", source: "manual" as const, sourceUrl: null, starred: false, intent: "problem" as const },
    { id: "t7", keyword: "how to connect Shopify to Klaviyo", source: "autopilot" as const, sourceUrl: null, starred: false, intent: "platform_howto" as const },
  ];
  const html = renderToStaticMarkup(<NextTopicsList topics={topics} total={12} onRemove={noop} />);

  it("says where each came from, and an old one that it was not recorded", () => {
    const shown = text(html);
    expect(shown).toContain("rfm analysis Autopilot");
    expect(shown).toContain("Is SMS marketing worth it? Asked in a public thread · reddit.com");
    expect(shown).toContain("loyalty ideas Added by you");
    expect(shown).toContain("web push Source not recorded");
  });

  it("tags each with the kind of search it answers, next to the source", () => {
    const shown = text(html);
    expect(shown).toContain("rfm analysis Autopilot Core topic");
    expect(shown).toContain("Klaviyo alternatives Autopilot Comparison");
    expect(shown).toContain("why do my emails get no clicks Added by you Problem");
    expect(shown).toContain("how to connect Shopify to Klaviyo Autopilot How-to");
  });

  it("shows no number for a topic: nothing about one is measured", () => {
    const rows = text(html).replace("All topics · 12 to pick from", "");
    expect(rows).not.toMatch(/\d/);
  });

  it("removes a topic from a 44px control, and links to every topic", () => {
    expect(html).toContain('aria-label="Remove rfm analysis"');
    expect(html).toContain("h-11 w-11");
    expect(html).toContain(`href="${CONTENT_PATHS.topics}"`);
    expect(text(renderToStaticMarkup(<NextTopicsList topics={[]} total={0} onRemove={noop} />))).toBe(
      "No topics to write about yet. All topics"
    );
  });
});

describe("the questions link, for a site with Autopilot off", () => {
  it("appears only when questions wait for a person", () => {
    expect(renderToStaticMarkup(<QuestionsWaitingLink view={{ questionsWaiting: null }} />)).toBe("");
    expect(renderToStaticMarkup(<QuestionsWaitingLink view={{ questionsWaiting: 0 }} />)).toBe("");
    const html = renderToStaticMarkup(<QuestionsWaitingLink view={{ questionsWaiting: 5 }} />);
    expect(text(html)).toBe("Questions people ask · 5");
    expect(html).toContain('href="/content/topics#questions-people-ask"');
    expect(html).toContain("min-h-11");
  });
});

describe("overlapping topics, while any are left", () => {
  it("says GetTrafficFast is fixing them and what it did, with nothing to press and nothing to do on the site", () => {
    const html = renderToStaticMarkup(<OverlapStatusLine view={VIEW} />);
    const said = text(html);
    expect(said).toContain("Fixing 2 overlapping groups");
    expect(said).toContain("Nothing to do on your site.");
    expect(said.replaceAll("&quot;", '"')).toContain('"garden hose reels" was folded into "best garden hose reel"');
    expect(html).not.toMatch(/<button|<a /);
    expect(said).not.toMatch(/redirect|hosting/i);
  });

  it("shows nothing once no group is left", () => {
    expect(renderToStaticMarkup(<OverlapStatusLine view={{ overlapStatus: { ...VIEW.overlapStatus, groups: 0 } }} />)).toBe("");
  });
});
