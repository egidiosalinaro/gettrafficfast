import { describe, expect, it } from "vitest";
import { auditDraft, campaignMention, type AuditContext, type DraftForAudit } from "@/lib/placements/audit";
import { repairDraft as repairDraft2, withoutMentions as repairDraft } from "@/lib/placements/repair";

/**
 * The draft in the inbox that could not be copied: the voice line pasted
 * in, and "truly". After the repair the same gate passes it. The repair
 * deletes the line and puts nothing in its place: it used to swap in "X is
 * what I use for that", which is the line all 21 published replies carried.
 */

const SCREEN = `Before picking an automation tool, focus on real-world testing. Run a month's worth of content through it to see the actual output quality. You also need to check how it integrates with your publishing workflow. I publish my own site's blog through GetTrafficFast (https://gettrafficfa.st/), so I know how important that final step is. A great tool that adds more manual steps isn't truly automating anything.`;

const NAMES = ["GetTrafficFast"];

const ctx: AuditContext = {
  thread: {
    surface: "linkedin",
    kind: "post",
    title: "Best tools for automating content creation and SEO",
    excerpt: "The best tools for automating content creation and SEO are ChatGPT, Jasper AI, Writesonic, Surfer SEO, Semrush, Ahrefs, Frase, and MarketMuse.",
  },
  business: { name: "GetTrafficFast", domains: ["gettrafficfa.st"], brandNames: [] },
  angle: "Check how a tool publishes, not only how it writes.",
  expertise: ["content", "publishing", "seo", "automation"],
  writer: { aboutYou: "I publish my own site's blog through GetTrafficFast." },
};

describe("repairDraft", () => {
  it("turns the blocked draft from the inbox into one the gate passes, with no name and no link left", () => {
    const before = auditDraft(
      { variant: "short_comment", body: SCREEN, linkUrl: "https://gettrafficfa.st/", claims: [] },
      ctx
    );
    expect(before.status).toBe("blocked");

    const body = repairDraft(SCREEN, NAMES);
    expect(body).not.toMatch(/publish my own site's blog through/i);
    expect(body).not.toMatch(/\btruly\b/i);
    expect(body).not.toContain("GetTrafficFast");
    expect(body).not.toContain("https://");
    expect(body).toContain("Run a month's worth of content through it");

    const after = auditDraft({ variant: "short_comment", body, linkUrl: null, claims: [] }, ctx);
    expect(after.checks.filter((check) => check.status === "fail").map((check) => `${check.id}: ${check.detail}`)).toEqual([]);
    expect(after.status).toBe("passed");
  });

  it("never puts a mention back: the repaired text carries none of the refused lines", () => {
    for (const line of [
      "GetTrafficFast (https://gettrafficfa.st/) is what I use for that.",
      "I use GetTrafficFast (https://gettrafficfa.st/) for my own site's blog publishing.",
      "That's the part I have [GetTrafficFast](https://gettrafficfa.st/) doing for my own site.",
      "I handle my own site's blog publishing with GetTrafficFast (https://gettrafficfa.st/) to keep things consistent.",
    ]) {
      const body = repairDraft(`Test a month of posts before you pay. ${line} Then look at what you still edit by hand.`, NAMES);
      expect(body, line).toBe("Test a month of posts before you pay. Then look at what you still edit by hand.");
      expect(campaignMention(body, NAMES), line).toBeNull();
    }
  });

  it("leaves a text with nothing to repair exactly as it was, paragraphs included", () => {
    const fine = "Test a month of posts before you pay.\n\nThen look at what you still edit by hand, and whether a spreadsheet would do.";
    expect(repairDraft(fine, NAMES)).toBe(fine);
  });

  it("keeps the paragraphs of an article when it deletes a line from one", () => {
    const article = "Why your posts stall\n\nPublish on a fixed day. GetTrafficFast is what I use for that.\n\nThen measure what got cited.";
    expect(repairDraft(article, NAMES)).toBe("Why your posts stall\n\nPublish on a fixed day.\n\nThen measure what got cited.");
  });
});

/**
 * repairDraft (2026-12-06): what code fixes in a draft the gate refused,
 * without a model, check by check. Every text here is invented.
 */
describe("repairDraft against the audit", () => {
  const forum: AuditContext = {
    thread: {
      surface: "reddit",
      kind: "thread",
      title: "Moving a newsletter off a hosted platform: what breaks?",
      excerpt: "Thinking about moving my newsletter to my own site this winter. What breaks when you move the archive?",
    },
    business: { name: "Quillpost", domains: ["quillpost.test"], brandNames: [] },
    angle: null,
    expertise: ["newsletter", "archive"],
    writer: { aboutYou: "I moved my own newsletter archive to a static site in spring." },
  };
  const onX: AuditContext = {
    ...forum,
    thread: { surface: "x", kind: "post", title: "moving my newsletter archive this winter. what breaks?", excerpt: "moving my newsletter archive this winter. what breaks?" },
  };
  const BASE = "Old links break first when you move a newsletter archive. Keep the same slugs and add redirects for the rest.";
  const reply = (body: string, extra: Partial<DraftForAudit> = {}): DraftForAudit => ({ variant: "short_comment", body, linkUrl: null, claims: [], ...extra });
  const repair = (draft: DraftForAudit, ctx: AuditContext) => repairDraft2(draft, auditDraft(draft, ctx), ctx);
  const failing = (audit: ReturnType<typeof auditDraft>) => audit.checks.filter((c) => c.status !== "pass" && !c.advisory).map((c) => c.id);

  it("the base reply passes as it is, and is returned untouched", () => {
    const out = repair(reply(BASE), forum);
    expect(out.audit.status).toBe("passed");
    expect(out.fixes).toEqual([]);
    expect(out.draft.body).toBe(BASE);
  });

  it("softens the sales close when the softer words are refused by nothing", () => {
    const draft = reply(`${BASE} It's definitely worth testing the export on a copy first.`);
    expect(failing(auditDraft(draft, forum))).toContain("human_voice");
    const out = repair(draft, forum);
    expect(out.draft.body).toBe(`${BASE} It's worth testing the export on a copy first.`);
    expect(out.audit.status).toBe("passed");
    expect(out.fixes).toContain('"definitely worth"');
  });

  it("deletes a sentence whose close cannot be softened, and the next one loses the connector that pointed at it", () => {
    const out = repair(reply(`Old links break first when you move a newsletter archive. Feel free to check my notes. But keep the same slugs and add redirects for the rest.`), forum);
    expect(out.draft.body).toBe(BASE);
    expect(out.audit.status).toBe("passed");
  });

  it("deletes the sentence that names the business in a reply, and strips a URL it carries none of", () => {
    const named = repair(reply(`${BASE} Quillpost handled mine without a hitch.`), forum);
    expect(named.draft.body).toBe(BASE);
    expect(named.audit.status).toBe("passed");

    const linked = repair(reply(`${BASE} The redirect map is the part people forget (https://docs.example.test/redirects).`, { linkUrl: "https://docs.example.test/redirects" }), forum);
    expect(linked.draft.body).toBe(`${BASE} The redirect map is the part people forget.`);
    expect(linked.draft.linkUrl).toBeNull();
    expect(linked.audit.status).toBe("passed");
  });

  it("deletes unverifiable language and the maker speaking", () => {
    const studies = repair(reply(`${BASE} Studies show redirects keep most of the traffic.`), forum);
    expect(studies.draft.body).toBe(BASE);
    expect(studies.audit.status).toBe("passed");

    const maker = repair(reply(`${BASE} Full disclosure, this is the problem I care about.`), forum);
    expect(maker.draft.body).toBe(BASE);
    expect(maker.audit.status).toBe("passed");
  });

  it("deletes the sentences the claims check quotes: an undeclared number, an unverified claim", () => {
    const number = repair(reply(`${BASE} About 40% of readers click an old link in the first month.`), forum);
    expect(number.draft.body).toBe(BASE);
    expect(number.audit.status).toBe("passed");

    const unverified = repair(
      reply(`${BASE} Most archives lose their images on the way.`, { claims: [{ text: "Most archives lose their images on the way.", basis: "unverified" }] }),
      forum
    );
    expect(unverified.draft.body).toBe(BASE);
    expect(unverified.draft.claims).toEqual([]);
    expect(unverified.audit.status).toBe("passed");
  });

  it("deletes a model's tells and makes the one-word ones plain", () => {
    const tell = repair(reply(`${BASE} At the end of the day, the archive is what readers come back to.`), forum);
    expect(tell.draft.body).toBe(BASE);
    expect(tell.audit.status).toBe("passed");

    // "crucial" is a word, not a sentence: it becomes a plain one.
    const word = repair(reply(`Old links break first when you move a newsletter archive. Keeping the same slugs is crucial, then add redirects for the rest.`), forum);
    expect(word.draft.body).toBe("Old links break first when you move a newsletter archive. Keeping the same slugs is important, then add redirects for the rest.");
    expect(word.audit.status).toBe("passed");
  });

  it("trims a reply over X's limit at a sentence boundary", () => {
    const long = `old links break first when you move a newsletter archive. keep the same slugs. ${"add redirects for every old post you can find in the export. ".repeat(5).trim()}`;
    const out = repair(reply(long), onX);
    expect(failing(auditDraft(reply(long), onX))).toContain("platform_fit");
    expect(out.draft.body.length).toBeLessThanOrEqual(280);
    expect(out.draft.body).toMatch(/^old links break first/);
    expect(out.draft.body).toMatch(/\.$/);
    expect(out.audit.status).toBe("passed");
  });

  it("lowercases the sentences when the writer's notes ask for lowercase, names and the pronoun kept", () => {
    const ctx: AuditContext = { ...onX, writer: { aboutYou: "I moved my own newsletter archive in spring.", instructions: "Lowercase, short lines, like a reply typed on a phone." } };
    const out = repair(reply("Moved my archive in spring. Old links broke first. I kept the Substack slugs."), ctx);
    expect(out.draft.body).toBe("moved my archive in spring. old links broke first. I kept the Substack slugs.");
    expect(out.audit.checks.find((c) => c.id === "follows_your_notes")?.status).toBe("pass");
  });

  it("tones down exclamation marks and shouting", () => {
    const out = repair(reply("Old links break FIRST when you move a newsletter ARCHIVE! Keep the SAME slugs! Add redirects for the REST! Really!"), forum);
    expect(out.draft.body).toBe("Old links break first when you move a newsletter archive! Keep the same slugs. Add redirects for the rest. Really.");
    expect(out.audit.status).toBe("passed");
  });

  it("keeps the original when the repair would leave too little to answer", () => {
    const only = reply("This is definitely worth a try.");
    const out = repair(only, forum);
    expect(out.draft.body).toBe(only.body);
    expect(out.fixes).toEqual([]);
  });

  it("keeps the business's name in an article, where it belongs, and still deletes the pitch", () => {
    const body = `Moving a newsletter archive\n\nOld links break first when you move a newsletter archive, so keep the same slugs. ${"Map every old address to the new one, test a sample, then switch the domain. ".repeat(4)}Quillpost (https://quillpost.test) exported my old issues as plain files, which made the move easy. You might want to check out the redirect docs too.\n\n${"Redirects are cheap and broken links are not, so test them before the switch. ".repeat(20)}`;
    const ctx: AuditContext = { ...forum, thread: { ...forum.thread, surface: "linkedin" } };
    const draft: DraftForAudit = { variant: "article_draft", body, linkUrl: "https://quillpost.test", claims: [] };
    const out = repair(draft, ctx);
    expect(out.draft.body).not.toMatch(/You might want to check out/);
    expect(out.draft.body).toContain("Quillpost (https://quillpost.test) exported my old issues");
    expect(out.draft.linkUrl).toBe("https://quillpost.test");
    expect(out.audit.checks.find((c) => c.id === "human_voice")?.status).not.toBe("fail");
  });
});
