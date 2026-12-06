import { describe, expect, it } from "vitest";
import {
  autopilotCadenceDays,
  checkAnswer,
  checkFaqItem,
  checkGrowDescription,
  checkSearchTitle,
  expectedCtr,
  formatCtr,
  growEligibility,
  growLine,
  growOpportunity,
  planGrowActions,
  selectGrowCandidates,
  type GrowArticleInput,
  type PageQuery,
} from "@/lib/lifecycle/grow";

/**
 * Grow what Google already shows, the rules (docs/LIFECYCLE.md): the
 * expected CTR table, the opportunity and its honest gaps, the daily cap
 * and its order, the cadence, what an article needs, the checks on what
 * the model proposes, and the line Growth prints. Fictional site and
 * searches only.
 */

const NOW = new Date("2026-12-06T07:40:00Z");
const q = (query: string, impressions: number, clicks: number, position: number | null): PageQuery => ({ query, impressions, clicks, position });
const article = (id: string, queries: PageQuery[], over: Partial<GrowArticleInput> = {}): GrowArticleInput => ({
  articleId: id,
  publishedUrl: `https://acme.test/blog/${id}`,
  lastGrowAt: null,
  lastEditedAt: "2026-10-01T00:00:00Z",
  queries,
  ...over,
});

describe("expected click-through rate", () => {
  it("is a table by whole position, and null without a position", () => {
    expect(expectedCtr(1)).toBe(0.3);
    expect(expectedCtr(4.6)).toBe(0.05);
    expect(expectedCtr(12)).toBe(0.01);
    expect(expectedCtr(27)).toBe(0.004);
    expect(expectedCtr(80)).toBe(0.001);
    expect(expectedCtr(null)).toBeNull();
  });
});

describe("the opportunity", () => {
  it("is the main search's impressions times the CTR gap, the main search being the one with most impressions", () => {
    const found = growOpportunity([q("pet grooming prices", 120, 3, 9), q("dog grooming near me", 400, 0, 5.2), q("cat grooming", 400, 1, 12)]);
    expect(found).toMatchObject({
      ok: true,
      opportunity: { query: "cat grooming", impressions: 400, clicks: 1, position: 12, expectedCtr: 0.01, missedClicks: 3, score: 3 },
    });
    // Clicks break the tie: the page's most clicked of its most shown searches.
    expect(growOpportunity([q("dog grooming near me", 400, 0, 5.2)])).toMatchObject({ ok: true, opportunity: { missedClicks: 20, score: 20, ctr: 0 } });
  });

  it("is not measured without a search, never a score of 0", () => {
    expect(growOpportunity([])).toEqual({ ok: false, reason: "not_measured" });
    expect(growOpportunity([q("dog grooming", 0, 0, null)])).toEqual({ ok: false, reason: "not_measured" });
  });

  it("leaves the top 3, the very deep, the thin and the ones already earning their clicks", () => {
    expect(growOpportunity([q("dog grooming", 500, 10, 2.4)])).toMatchObject({ ok: false, reason: "top_three" });
    expect(growOpportunity([q("dog grooming", 500, 0, 55)])).toMatchObject({ ok: false, reason: "too_deep" });
    expect(growOpportunity([q("dog grooming", 12, 0, 6)])).toMatchObject({ ok: false, reason: "too_few_impressions" });
    expect(growOpportunity([q("dog grooming", 200, 30, 6)])).toMatchObject({ ok: false, reason: "earns_expected" });
    // On demand the band does not apply.
    expect(growOpportunity([q("dog grooming", 12, 0, 2)], { ignoreBand: true }).ok).toBe(true);
  });

  it("weights pages 3 and 4 at half", () => {
    const deep = growOpportunity([q("dog grooming", 2000, 0, 25)]);
    expect(deep).toMatchObject({ ok: true, opportunity: { missedClicks: 8, score: 4 } });
  });
});

describe("today's articles", () => {
  it("at most 2 a site a day, largest score first, the rest waiting", () => {
    const { candidates, waiting, excluded } = selectGrowCandidates({
      articles: [
        article("small", [q("cat grooming", 100, 0, 6)]),
        article("big", [q("dog grooming", 400, 0, 5)]),
        article("mid", [q("nail trimming", 300, 0, 7)]),
        article("top", [q("pet spa", 300, 30, 2)]),
        article("unmeasured", []),
      ],
      now: NOW,
    });
    expect(candidates.map((c) => c.articleId)).toEqual(["big", "mid"]);
    expect(waiting).toBe(3);
    expect(Object.fromEntries(excluded.map((e) => [e.articleId, e.reason]))).toEqual({ small: "over_daily_cap", top: "top_three", unmeasured: "not_measured" });
  });

  it("a second run the same day adds nothing", () => {
    const { candidates } = selectGrowCandidates({ articles: [article("big", [q("dog grooming", 400, 0, 5)])], now: NOW, grownToday: 2 });
    expect(candidates).toEqual([]);
  });

  it("leaves an article grown in the last 21 days, changed in the last 14, folded, busy or not live", () => {
    const rule = (over: Partial<GrowArticleInput>) => growEligibility(article("x", [q("dog grooming", 400, 0, 5)], over), { now: NOW });
    expect(rule({ lastGrowAt: "2026-11-20T00:00:00Z" })).toEqual({ ok: false, reason: "grown_recently" });
    expect(rule({ lastGrowAt: "2026-11-10T00:00:00Z" }).ok).toBe(true);
    expect(rule({ lastEditedAt: "2026-11-30T00:00:00Z" })).toEqual({ ok: false, reason: "edited_recently" });
    expect(rule({ folded: true })).toEqual({ ok: false, reason: "folded" });
    expect(rule({ busy: true })).toEqual({ ok: false, reason: "busy" });
    expect(rule({ publishedUrl: null })).toEqual({ ok: false, reason: "not_live" });
  });

  it("slows Autopilot to one article every 2 days from 5 waiting; unmeasured stays daily", () => {
    expect(autopilotCadenceDays(4)).toBe(1);
    expect(autopilotCadenceDays(5)).toBe(2);
    expect(autopilotCadenceDays(null)).toBe(1);
  });
});

describe("what an article needs", () => {
  const base = {
    query: "dog grooming prices",
    ctr: 0.03,
    expectedCtr: 0.05,
    title: "Dog grooming prices in our salon",
    metaTitle: null,
    opening: "Dog grooming prices start with the size of the dog and the coat.",
    headings: ["What a full groom includes"],
    otherQueries: [] as PageQuery[],
  };

  it("only the links when the title says the search and the opening answers it", () => {
    expect(planGrowActions(base).actions).toEqual(["links"]);
  });

  it("a title when it does not say the search, or the CTR is under half the expected", () => {
    expect(planGrowActions({ ...base, title: "Our salon menu" }).actions).toContain("title");
    expect(planGrowActions({ ...base, ctr: 0.01 }).why.title).toMatch(/under half/);
  });

  it("an answer when the opening does not answer, or there is none", () => {
    expect(planGrowActions({ ...base, opening: null }).actions).toEqual(["answer", "links"]);
    expect(planGrowActions({ ...base, opening: "We love pets." }).actions).toContain("answer");
  });

  it("a FAQ from the page's other searches with enough impressions, never a heading's or a one-word one", () => {
    const plan = planGrowActions({
      ...base,
      otherQueries: [q("how often should a dog be groomed", 30, 0, 9), q("full groom includes what", 40, 0, 8), q("grooming", 90, 0, 20), q("dog nail trim cost", 3, 0, 9)],
    });
    expect(plan.actions).toEqual(["links", "faq"]);
    expect(plan.faqQueries).toEqual(["how often should a dog be groomed"]);
  });
});

describe("checks", () => {
  const context = { mainQuery: "dog grooming prices", articleText: "Dog grooming prices depend on size and coat. A full groom takes 2 hours. Updated for 2026.", current: "Old title" };

  it("a search title opens with the search, at most 60 characters, no new year", () => {
    expect(checkSearchTitle("Dog grooming prices: what sets the cost", context)).toMatchObject({ ok: true });
    expect(checkSearchTitle("What sets dog grooming prices", context)).toMatchObject({ ok: false, reason: expect.stringContaining("open with") });
    expect(checkSearchTitle("Dog grooming prices in 2027, explained", context)).toMatchObject({ ok: false });
    expect(checkSearchTitle("Dog grooming prices in 2026, explained", context)).toMatchObject({ ok: true });
  });

  it("a description holds the search, no clickbait, no figure the article lacks", () => {
    expect(checkGrowDescription("Dog grooming prices depend on size and coat; a full groom takes 2 hours. See what changes the cost.", context).ok).toBe(true);
    expect(checkGrowDescription("Dog grooming prices: save 50% with the secret groomers hide from you, guaranteed results.", context).ok).toBe(false);
  });

  it("an answer is 2 or 3 sentences from the article, answering the search", () => {
    expect(checkAnswer("Dog grooming prices depend on size and coat. A full groom takes 2 hours.", { ...context, current: null })).toMatchObject({ ok: true });
    expect(checkAnswer("Dog grooming prices depend on size and coat.", { ...context, current: null })).toMatchObject({ ok: false, reason: expect.stringContaining("2 or 3") });
    expect(checkAnswer("Dog grooming prices fall with our loyalty membership. Members receive vouchers monthly.", { ...context, current: null })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("not taken from it"),
    });
    expect(checkAnswer("Dog grooming prices depend on size. A full groom takes 3 hours.", { ...context, current: null })).toMatchObject({ ok: false, reason: expect.stringContaining("figure") });
    expect(checkAnswer(null, { ...context, current: null })).toMatchObject({ ok: false });
  });

  it("a FAQ item is the search as a question, answered from the article, else skipped", () => {
    const faq = { query: "how long does a full groom take", articleText: context.articleText };
    expect(checkFaqItem({ question: "How long does a full groom take?", answer: "A full groom takes 2 hours." }, faq)).toEqual({
      ok: true,
      question: "How long does a full groom take?",
      answer: "A full groom takes 2 hours.",
    });
    expect(checkFaqItem({ question: "How long does a full groom take?", answer: null }, faq)).toMatchObject({ ok: false, reason: "the article does not answer it" });
    expect(checkFaqItem({ question: "Grooming time", answer: "A full groom takes 2 hours." }, faq)).toMatchObject({ ok: false });
  });
});

describe("the line Growth prints", () => {
  const base = { status: "applied", createdAt: "2026-12-06T07:40:00Z", appliedAt: "2026-12-06T08:00:00Z", before: { ctr: 0, position: 6.8 }, outcome: null };

  it("names the day of the outcome until it is measured, then the CTR and the position", () => {
    expect(growLine(base, NOW)).toBe("Improved Dec 6: outcome on Dec 27");
    const outcome = {
      page: { start: "2026-12-07", end: "2026-12-27", days: 21, position: 6.4, impressions: 900, clicks: 9, ctr: 0.01 },
      query: { start: "2026-12-21", end: "2026-12-27", impressions: 200, clicks: 4, ctr: 0.02, position: 5.6 },
      measuredAt: "2026-12-30T07:00:00Z",
    };
    expect(growLine({ ...base, outcome }, NOW)).toBe("Improved Dec 6: CTR 0% → 2%, position 7 → 6");
    expect(growLine({ ...base, outcome: { ...outcome, query: { ...outcome.query, impressions: 0, clicks: 0, ctr: null, position: null } } }, NOW)).toBe(
      "Improved Dec 6: no impressions since"
    );
  });

  it("a proposal waits; a skip prints nothing", () => {
    expect(growLine({ ...base, status: "proposed" }, NOW)).toBe("Proposed Dec 6: not applied yet");
    expect(growLine({ ...base, status: "skipped" }, NOW)).toBeNull();
  });

  it("formats a rate, and null stays not measured", () => {
    expect(formatCtr(null)).toBe("not measured");
    expect(formatCtr(0)).toBe("0%");
    expect(formatCtr(0.0123)).toBe("1.2%");
  });
});
