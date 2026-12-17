import { describe, expect, it } from "vitest";
import { decorateArticleBody } from "@/lib/blog/anatomy";
import { toPost } from "@/lib/blog/posts";

/**
 * How the blog shows the anatomy: the short version marked for its box, the
 * Read next block inside a <nav>, no word changed, and a body without
 * either part returned as it was.
 */

describe("the blog's article body", () => {
  const body =
    '<figure class="gtf-hero"><img src="https://cdn/hero.png" alt="Hero"></figure>' +
    "<p><strong>The short version:</strong> Feed it daily.</p><p>Intro.</p>" +
    '<h2 id="why">Why?</h2><p>Because.</p>' +
    '<h2 id="read-next">Read next</h2><ul><li><a href="https://gettrafficfa.st/blog/a">A</a></li></ul>';

  it("marks the short version and puts Read next in a nav", () => {
    expect(decorateArticleBody(body)).toBe(
      '<figure class="gtf-hero"><img src="https://cdn/hero.png" alt="Hero"></figure>' +
        '<p class="gtf-short-version"><strong>The short version:</strong> Feed it daily.</p><p>Intro.</p>' +
        '<h2 id="why">Why?</h2><p>Because.</p>' +
        '<nav class="gtf-read-next" aria-labelledby="read-next"><h2 id="read-next">Read next</h2><ul><li><a href="https://gettrafficfa.st/blog/a">A</a></li></ul></nav>'
    );
  });

  it("returns a body without either part as it was", () => {
    const plain = '<p>Intro with <strong>bold</strong>.</p><h2 id="why">Why?</h2><p>Because.</p>';
    expect(decorateArticleBody(plain)).toBe(plain);
  });
});

describe("a video on the blog (2026-12-17)", () => {
  const ROW = {
    slug: "fixing-drafts",
    title: "Fixing drafts",
    body_html: '<h2 id="free">Free ways</h2><p>Steps.</p><h2 id="paid">Paid ways</h2><p>More.</p>',
    excerpt: null,
    meta_description: null,
    hero: null,
    published_on: "2026-12-17",
    updated_at: null,
    videos: [
      {
        url: "https://www.youtube.com/watch?v=abcdefghijk",
        title: "Fix drafts &amp; edits",
        thumbnail_url: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
        slot: "free",
      },
    ],
  };

  it("puts a stored video in the body of a post delivered before payload v8, once", () => {
    const body = toPost(ROW).bodyHtml;
    expect(body.split('class="gtf-video"')).toHaveLength(2);
    expect(body.indexOf("gtf-video")).toBeLessThan(body.indexOf('id="paid"'));
    // A delivery that already carries the figure is not given a second one.
    expect(toPost({ ...ROW, body_html: body }).bodyHtml.split('class="gtf-video"')).toHaveLength(2);
  });

  it("plays it: the linked thumbnail becomes a youtube-nocookie player", () => {
    const html = decorateArticleBody(toPost(ROW).bodyHtml);
    expect(html).toContain('<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk" title="Fix drafts &amp; edits"');
    expect(html).toContain("<figcaption>Video: ");
    expect(html).not.toContain("<img");
  });

  it("never turns a link that is not a YouTube watch URL into a player", () => {
    const forged =
      '<figure class="gtf-video"><a href="https://evil.example/watch?v=abcdefghijk"><img src="x.png" alt="x"></a></figure>';
    expect(decorateArticleBody(forged)).not.toContain("<iframe");
    expect(toPost({ ...ROW, videos: [{ ...ROW.videos[0], url: "javascript:alert(1)" }] }).bodyHtml).not.toContain("gtf-video");
  });
});
