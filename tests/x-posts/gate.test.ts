import { describe, expect, it } from "vitest";
import { auditProblem, auditXPost, prepareXPost, type XPostSource } from "@/lib/x-posts/gate";

/**
 * The check of a post of the site's own (lib/x-posts/gate.ts): nothing
 * invented (every figure in the material, every claim sourced), no hype, no
 * @handle, the article's link alone on an announcement and no link
 * elsewhere, X's 280. The site may name its own product. Fictional sites.
 */

const ARTICLE: XPostSource = {
  id: "s1",
  type: "article",
  label: "How long a changelog entry should be",
  text: "Keep each entry under 3 lines. Teams that tried it cut review time by 40%.",
  url: "https://postwren.example/blog/changelog-length",
};
const ctx = { kind: "fact" as const, sources: [ARTICLE], aboutYou: "", articleFacts: "", linkUrl: null };

describe("auditXPost", () => {
  it("passes a plain point that states only what the material says, naming the site's own product", () => {
    const audit = auditXPost("A changelog entry reads best under 3 lines. Postwren keeps ours that short.", [{ claim: "under 3 lines", source: "s1" }], ctx);
    expect(audit.status).toBe("passed");
  });

  it("stops a figure nothing on the draft says", () => {
    const audit = auditXPost("Short changelog entries cut review time by 60%.", [], ctx);
    expect(audit.status).toBe("blocked");
    expect(auditProblem(audit)).toContain("60");
  });

  it("stops a claim whose source is not on the draft", () => {
    expect(auditXPost("Short entries help.", [{ claim: "short entries help", source: "s9" }], ctx).status).toBe("blocked");
  });

  it("stops hype, a @handle, and a link on a post that is not an announcement", () => {
    expect(auditXPost("Postwren is the #1 changelog tool.", [], ctx).checks.find((c) => c.id === "hype")?.status).toBe("fail");
    expect(auditXPost("Thanks to @samrivdev for this one.", [], ctx).checks.find((c) => c.id === "handles")?.status).toBe("fail");
    expect(auditXPost("Read this: https://postwren.example/x", [], ctx).checks.find((c) => c.id === "links")?.status).toBe("fail");
  });

  it("wants the article's own link, alone, on an announcement", () => {
    const announce = { ...ctx, kind: "article" as const, linkUrl: ARTICLE.url };
    expect(auditXPost(`Keep changelog entries under 3 lines.\n\n${ARTICLE.url}`, [], announce).status).toBe("passed");
    expect(auditXPost("Keep changelog entries under 3 lines.", [], announce).checks.find((c) => c.id === "links")?.status).toBe("fail");
    expect(auditXPost(`Under 3 lines. https://elsewhere.example/a\n\n${ARTICLE.url}`, [], announce).checks.find((c) => c.id === "links")?.status).toBe("fail");
  });

  it("stops a post over X's 280 characters", () => {
    expect(auditXPost("word ".repeat(70).trim(), [], ctx).checks.find((c) => c.id === "length")?.status).toBe("fail");
  });
});

describe("prepareXPost", () => {
  it("drops any link the writer typed, fits X's count, and adds the article's link once at the end", () => {
    const { body } = prepareXPost(`${"Keep changelog entries short. ".repeat(12)}https://typed.example/x`, { linkUrl: ARTICLE.url });
    expect(body.endsWith(`\n\n${ARTICLE.url}`)).toBe(true);
    expect(body).not.toContain("typed.example");
    expect(auditXPost(body, [], { ...ctx, kind: "article", linkUrl: ARTICLE.url }).checks.find((c) => c.id === "length")?.status).toBe("pass");
  });

  it("takes out the sentences a model writes, and says which", () => {
    const { body, removedTells } = prepareXPost("Keep entries under 3 lines. In today's fast-paced world, every second counts. It's not just about speed, it's about clarity.", { linkUrl: null });
    expect(body).toBe("Keep entries under 3 lines.");
    expect(removedTells.length).toBe(2);
    // A post that was only those sentences is stopped, and says why.
    const empty = prepareXPost("In today's fast-paced world, every second counts.", { linkUrl: null });
    const audit = auditXPost(empty.body, [], ctx, empty.removedTells);
    expect(audit.checks.find((c) => c.id === "empty")).toMatchObject({ status: "fail" });
  });
});
