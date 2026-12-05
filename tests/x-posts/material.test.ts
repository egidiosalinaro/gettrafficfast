import { describe, expect, it } from "vitest";
import { buildMaterial, factSentences, lessonMaterial, questionMaterial, withoutHandles, type ArticleRow } from "@/lib/x-posts/material";

/**
 * What a post of the site's own is made from (lib/x-posts/material.ts): a
 * fresh article not announced yet, a fact rotated by day, a question not
 * used in 30 days, a reply that did well with nobody named. Pure builders,
 * fictional rows.
 */

const DAY = "2026-12-05";

function article(id: string, scheduledDate: string, title = "How to write release notes people read"): ArticleRow {
  return {
    id,
    title,
    excerpt: "Lead with what changed for the reader.",
    bodyText: "Lead with what changed for the reader. Keep each entry under 3 lines.",
    publishedUrl: `https://postwren.example/blog/${id}`,
    scheduledDate,
  };
}

describe("buildMaterial", () => {
  it("offers an article published in the last 3 days, once", () => {
    const base = { day: DAY, articleFacts: "", questions: [], replies: [] };
    expect(buildMaterial({ ...base, articles: [article("a1", "2026-12-04")], usedKeys: new Set() }).article).toMatchObject({
      kind: "article",
      sourceKey: "article:a1",
      linkUrl: "https://postwren.example/blog/a1",
    });
    expect(buildMaterial({ ...base, articles: [article("a1", "2026-12-04")], usedKeys: new Set(["article:a1"]) }).article).toBeUndefined();
    expect(buildMaterial({ ...base, articles: [article("old", "2026-11-20")], usedKeys: new Set() }).article).toBeUndefined();
  });

  it("finds no material at all on an empty site", () => {
    expect(buildMaterial({ day: DAY, articles: [], articleFacts: "", questions: [], replies: [], usedKeys: new Set() })).toEqual({});
  });

  it("takes a fact from Facts for articles or an article, and not one used in the last 30 days", () => {
    const facts = "Postwren sends 2 digests a week.\nEvery digest links the full changelog.";
    expect(factSentences(facts)).toHaveLength(2);
    const material = buildMaterial({ day: DAY, articles: [], articleFacts: facts, questions: [], replies: [], usedKeys: new Set() });
    expect(material.fact?.sources[0]).toMatchObject({ type: "article_facts", label: "Facts for articles" });
    const used = new Set([material.fact!.sourceKey]);
    const next = buildMaterial({ day: DAY, articles: [], articleFacts: facts, questions: [], replies: [], usedKeys: used });
    expect(next.fact?.sourceKey).not.toBe(material.fact!.sourceKey);
  });
});

describe("questionMaterial", () => {
  it("hands over the question and the site's articles that share its words", () => {
    const m = questionMaterial(
      {
        questions: [{ question: "How do you write release notes?", threadCount: 2, sourceUrl: "https://forum.example/t/1", host: "forum.example", surface: "web", community: null, postedAt: null }],
        articles: [article("a1", "2026-11-01"), article("a2", "2026-11-02", "Pricing pages that convert")],
        articleFacts: "",
      },
      new Set()
    );
    expect(m?.sources.map((s) => s.type)).toEqual(["question", "article"]);
    expect(m?.linkUrl).toBeNull();
  });
});

describe("lessonMaterial", () => {
  it("takes the reply that did best, its own words only, nobody named", () => {
    const m = lessonMaterial(
      [
        { id: "r1", text: "@hank_ships ship the changelog before the launch post, not after", likes: 9, views: 800 },
        { id: "r2", text: "small one", likes: 0, views: 12 },
      ],
      new Set()
    );
    expect(m?.sourceKey).toBe("lesson:r1");
    expect(m?.sources[0].text).not.toContain("@");
    expect(m?.sources[0].text).toContain("ship the changelog");
  });

  it("offers nothing when no reply did well, or the numbers were not read", () => {
    expect(lessonMaterial([{ id: "r2", text: "a reply with no traction at all", likes: 1, views: null }], new Set())).toBeNull();
    expect(withoutHandles("@a @b hello there")).toBe("hello there");
  });
});
