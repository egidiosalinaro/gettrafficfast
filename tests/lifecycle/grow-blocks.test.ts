import { describe, expect, it } from "vitest";
import { CANONICAL_SCHEMA_VERSION, type CanonicalArticle } from "@/lib/content/types";
import { openingAnswer, withAnswerBlock, withFaq } from "@/lib/lifecycle/grow-blocks";

/**
 * The two blocks growth writes into an article (docs/LIFECYCLE.md): the
 * answer under the headline as the short version, and the FAQ; on the
 * parsed tree, text escaped, headings kept in sync.
 */

const doc = (bodyHtml: string, over: Partial<CanonicalArticle> = {}): CanonicalArticle => ({
  schemaVersion: CANONICAL_SCHEMA_VERSION,
  articleId: "a1",
  title: "Dog grooming prices",
  bodyHtml,
  headings: [],
  excerpt: "",
  metaDescription: "",
  wordCount: 10,
  slug: "dog-grooming-prices",
  keyword: "dog grooming prices",
  language: "en",
  scheduledDate: null,
  ...over,
});

describe("the answer block", () => {
  it("replaces the short version's text, label kept", () => {
    const next = withAnswerBlock(doc("<p><strong>The short version:</strong> Old text.</p><h2 id=\"cost\">Cost</h2><p>Body.</p>"), "New <answer> & more.");
    expect(next.bodyHtml).toBe('<p><strong>The short version:</strong> New &lt;answer&gt; &amp; more.</p><h2 id="cost">Cost</h2><p>Body.</p>');
    expect(openingAnswer(next.bodyHtml)).toBe("New <answer> & more.");
    expect(next.excerpt).toBe("New <answer> & more.");
  });

  it("adds one first, in the article's language, when there is none", () => {
    const next = withAnswerBlock(doc("<p>Body.</p>", { language: "it" }), "Risposta.");
    expect(next.bodyHtml).toBe("<p><strong>In breve:</strong> Risposta.</p><p>Body.</p>");
  });
});

describe("the FAQ", () => {
  it("appends to an existing FAQ section, skipping a question already asked", () => {
    const body = '<p>Intro.</p><h2 id="faq">FAQ</h2><h3 id="q1">Is it safe?</h3><p>Yes.</p><h2 id="read-next">Read next</h2><ul><li>x</li></ul>';
    const { canonical, added } = withFaq(doc(body), [
      { question: "Is it safe?", answer: "Yes." },
      { question: "How long does it take?", answer: "Two hours." },
    ]);
    expect(added).toBe(1);
    expect(canonical.bodyHtml).toBe(
      '<p>Intro.</p><h2 id="faq">FAQ</h2><h3 id="q1">Is it safe?</h3><p>Yes.</p><h3 id="how-long-does-it-take">How long does it take?</h3><p>Two hours.</p><h2 id="read-next">Read next</h2><ul><li>x</li></ul>'
    );
    expect(canonical.headings.map((h) => h.id)).toEqual(["faq", "q1", "how-long-does-it-take", "read-next"]);
  });

  it("adds a section before Read next when there is none, and changes nothing when nothing is new", () => {
    const body = '<p>Intro.</p><h2 id="read-next">Read next</h2>';
    const { canonical } = withFaq(doc(body), [{ question: "How long?", answer: "Two hours." }]);
    expect(canonical.bodyHtml).toBe(
      '<p>Intro.</p><h2 id="frequently-asked-questions">Frequently asked questions</h2><h3 id="how-long">How long?</h3><p>Two hours.</p><h2 id="read-next">Read next</h2>'
    );
    const same = withFaq(canonical, [{ question: "How long?", answer: "Two hours." }]);
    expect(same).toEqual({ canonical, added: 0 });
  });
});
