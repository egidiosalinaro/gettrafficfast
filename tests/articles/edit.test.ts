import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * A person's edit of an article's title (H1), search title and description
 * (the modal's Edit, `update_article`): the old version archived, the new
 * one stored, the live post updated through the one update path Push page 3
 * uses (lib/articles/live-update.ts), and where the destination cannot take
 * it, the change kept and said so in words. Fictional site and articles.
 */

const mocks = vi.hoisted(() => ({ publishArticle: vi.fn() }));
vi.mock("@/lib/content/service", () => ({
  publishArticle: (...args: unknown[]) => mocks.publishArticle(...args),
  ensureCanonical: vi.fn(),
}));

import { applyEdit, editArticle } from "@/lib/articles/edit";

const USER = "user-1";
const SITE = "site-1";
const NOW = new Date("2026-12-05T10:00:00Z");

const CANONICAL = {
  schemaVersion: 1,
  articleId: "art-1",
  title: "Best Hose Reel for Small Yards",
  bodyHtml: "<p>Wall reels save space.</p>",
  headings: [],
  excerpt: "Wall reels save space.",
  metaDescription: "Wall reels save space in small yards, and here is how to choose one that lasts.",
  metaTitle: "Best Hose Reel for Small Yards",
  wordCount: 4,
  slug: "best-hose-reel",
  keyword: "best hose reel",
  language: "en",
  scheduledDate: "2026-11-01",
};

function seed(over: { article?: Record<string, unknown>; integration?: Record<string, unknown> | null } = {}) {
  return new FakeSupabase({
    articles: [
      {
        id: "art-1",
        user_id: USER,
        business_id: SITE,
        keyword_id: "kw-1",
        status: "published",
        published_url: "https://garden.test/best-hose-reel",
        external_post_id: "42",
        canonical: CANONICAL,
        ...over.article,
      },
      { id: "art-other", user_id: USER, business_id: "site-2", keyword_id: "kw-2", status: "published", published_url: "https://other.test/x", canonical: CANONICAL },
    ],
    integrations:
      over.integration === null
        ? []
        : [{ id: "int-1", user_id: USER, business_id: SITE, type: "webhook", config: {}, status: "connected", created_at: "2026-10-01T00:00:00Z", ...over.integration }],
    article_versions: [{ article_id: "art-1", version: 2, canonical: {} }],
    jobs: [],
  });
}

const edit = (db: FakeSupabase, change: unknown, articleId = "art-1") =>
  editArticle({ admin: db as unknown as SupabaseClient, userId: USER, businessId: SITE, articleId, edit: change, now: NOW });

beforeEach(() => {
  mocks.publishArticle.mockReset();
  mocks.publishArticle.mockResolvedValue({ ok: true, url: "https://garden.test/best-hose-reel", externalId: "42" });
});

describe("applyEdit", () => {
  it("changes only what differs, keeps the slug, and dates a live change", () => {
    const { next, changed } = applyEdit(CANONICAL, { title: "Ecommerce Hose Reel Guide for Small Yards", metaTitle: CANONICAL.metaTitle }, NOW, true);
    expect(changed).toEqual(["title"]);
    expect(next).toMatchObject({ title: "Ecommerce Hose Reel Guide for Small Yards", slug: "best-hose-reel", dateModified: NOW.toISOString() });
  });
});

describe("editArticle", () => {
  it("archives the old version, stores the new one and updates the live post on a webhook site", async () => {
    const db = seed();
    const result = await edit(db, { title: "Hose Reel for Small Yards: How to Choose", metaDescription: "How to choose a hose reel for a small yard: wall, cart or hideaway, and what each one costs to keep." });
    expect(result).toMatchObject({ ok: true, destination: "updated", destinationType: "webhook", changed: ["title", "metaDescription"], message: "Saved and updated on your site." });
    expect(db.tables.article_versions.at(-1)).toMatchObject({ article_id: "art-1", version: 3, canonical: CANONICAL, reason: "edit by the owner: title, metaDescription" });
    const stored = db.tables.articles.find((a) => a.id === "art-1")!;
    expect((stored.canonical as { title: string }).title).toBe("Hose Reel for Small Yards: How to Choose");
    expect(String(stored.content)).toContain("<h1>Hose Reel for Small Yards: How to Choose</h1>");
    expect(mocks.publishArticle).toHaveBeenCalledWith(expect.objectContaining({ articleId: "art-1", externalPostId: "42", canonical: expect.objectContaining({ title: "Hose Reel for Small Yards: How to Choose" }) }));
  });

  it("keeps the change and says so when the site refuses the update", async () => {
    mocks.publishArticle.mockResolvedValue({ ok: false, error: "webhook answered 500" });
    const db = seed();
    const result = await edit(db, { title: "Hose Reel for Small Yards: How to Choose" });
    expect(result).toMatchObject({ ok: true, destination: "not_delivered" });
    expect(result.ok && result.message).toContain("webhook answered 500");
    expect((db.tables.articles[0].canonical as { title: string }).title).toBe("Hose Reel for Small Yards: How to Choose");
  });

  it("stores without delivering when there is no destination, or a WordPress post without its id", async () => {
    const none = await edit(seed({ integration: null }), { title: "Hose Reel for Small Yards: How to Choose" });
    expect(none).toMatchObject({ ok: true, destination: "no_destination" });
    const wp = await edit(seed({ integration: { type: "wordpress" }, article: { external_post_id: null } }), { title: "Hose Reel for Small Yards: How to Choose" });
    expect(wp).toMatchObject({ ok: true, destination: "cannot_update", destinationType: "wordpress" });
    expect(mocks.publishArticle).not.toHaveBeenCalled();
  });

  it("on WordPress updates the headline and says the separate search title stays here", async () => {
    const result = await edit(seed({ integration: { type: "wordpress" } }), { metaTitle: "Ecommerce Hose Reel Platform Guide" });
    expect(result).toMatchObject({ ok: true, destination: "updated" });
    expect(result.ok && result.message).toMatch(/SEO plugin/);
  });

  it("edits a written draft without delivering anything", async () => {
    const result = await edit(seed({ article: { status: "generated", published_url: null } }), { title: "Hose Reel for Small Yards: How to Choose" });
    expect(result).toMatchObject({ ok: true, destination: "not_live" });
    expect(mocks.publishArticle).not.toHaveBeenCalled();
  });

  it("refuses an article of another site, one not written yet, one being rewritten, nothing changed, and markup", async () => {
    expect(await edit(seed(), { title: "Hose Reel for Small Yards: How to Choose" }, "art-other")).toMatchObject({ ok: false, status: 404 });
    expect(await edit(seed({ article: { status: "queued", canonical: null } }), { title: "Hose Reel for Small Yards" })).toMatchObject({ ok: false, status: 409 });
    const busy = seed();
    busy.tables.jobs.push({ id: "job-1", article_id: "art-1", type: "refresh-article", status: "running" });
    expect(await edit(busy, { title: "Hose Reel for Small Yards: How to Choose" })).toMatchObject({ ok: false, status: 409 });
    expect(await edit(seed(), { title: CANONICAL.title })).toMatchObject({ ok: false, status: 400 });
    expect(await edit(seed(), { title: "<b>Hose</b> reels for yards" })).toMatchObject({ ok: false, status: 400 });
    expect(await edit(seed(), { slug: "new-address" })).toMatchObject({ ok: false, status: 400 });
    expect(await edit(seed(), {})).toMatchObject({ ok: false, status: 400 });
    expect(mocks.publishArticle).not.toHaveBeenCalled();
  });
});

describe("editArticle with a pasted body (bodyMarkdown)", () => {
  const BODY = [
    "Wall reels keep a small yard tidy and the hose off the path. A good one mounts on a fence post or a wall and winds without kinks.",
    "",
    "## Which reel fits a small yard?",
    "",
    "A wall reel suits a yard under fifty feet long. Bayhollow also sends SMS reminders when it is time to drain the hose for winter.",
    "",
    "## How do you keep it working?",
    "",
    "Drain it before the first frost and store the nozzle indoors. Compared with Gardenfixx, it is easier to mount.",
  ].join("\n");

  function withBusiness() {
    const db = seed();
    db.tables.businesses = [
      { id: SITE, name: "Bayhollow", niche: "Garden hose reels", description: "Wall-mounted hose reels for small yards", website_url: "https://garden.test", voice_settings: { articleFacts: "We make wall-mounted hose reels." } },
    ];
    return db;
  }

  it("applies the person's text as written, archives the old one, updates the live post, and returns what the checks found as warnings", async () => {
    const db = withBusiness();
    const result = await edit(db, { bodyMarkdown: BODY });
    expect(result).toMatchObject({ ok: true, destination: "updated", changed: ["body"] });
    const stored = db.tables.articles.find((a) => a.id === "art-1")!;
    const body = (stored.canonical as { bodyHtml: string; slug: string; title: string });
    expect(body.bodyHtml).toContain("Which reel fits a small yard?");
    expect(body.bodyHtml).toContain("SMS reminders");
    expect(body.slug).toBe("best-hose-reel");
    expect(body.title).toBe(CANONICAL.title);
    expect(db.tables.article_versions.at(-1)).toMatchObject({ canonical: CANONICAL, reason: "body pasted by the owner: body" });
    const warnings = result.ok ? result.warnings.join(" ") : "";
    expect(warnings).toMatch(/Bayhollow offers what its Facts for articles, About you and business profile do not state: SMS/);
    expect(mocks.publishArticle).toHaveBeenCalled();
  });

  it("takes the headline from a first line '# …' and refuses what is not an article", async () => {
    const db = withBusiness();
    const result = await edit(db, { bodyMarkdown: `# Wall Hose Reels for Small Yards\n\n${BODY}` });
    expect(result).toMatchObject({ ok: true, changed: ["title", "body"], title: "Wall Hose Reels for Small Yards" });
    expect(await edit(withBusiness(), { bodyMarkdown: "too short" })).toMatchObject({ ok: false, status: 400 });
  });
});
