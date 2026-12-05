import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkSiteArticleUrls, registrableDomain, traceUrl, URL_CHECK_DAILY_CAP } from "@/lib/lifecycle/url-check";
import type { FetchHop, HopAnswer } from "@/lib/providers/http-status";
import { FakeSupabase } from "../support/fake-supabase";

/** A site that answers from a table: url → answer; anything else 200. */
function site(answers: Record<string, HopAnswer | Error>): FetchHop & { asked: string[] } {
  const asked: string[] = [];
  const fn = (async (url: string) => {
    asked.push(url);
    const answer = answers[url];
    if (answer instanceof Error) throw answer;
    return answer ?? { status: 200, location: null };
  }) as FetchHop & { asked: string[] };
  fn.asked = asked;
  return fn;
}

const OLD = "https://acme.test/blog/garden-sheds";
const NEW = "https://acme.test/en/blog/garden-sheds";

describe("registrableDomain", () => {
  it("keeps subdomains of one site together and shared hosting apart", () => {
    expect(registrableDomain("blog.acme.test")).toBe("acme.test");
    expect(registrableDomain("www.acme.test")).toBe("acme.test");
    expect(registrableDomain("shop.acme.co.uk")).toBe("acme.co.uk");
    expect(registrableDomain("acme.github.io")).toBe("acme.github.io");
    expect(registrableDomain("bravo.github.io")).not.toBe(registrableDomain("acme.github.io"));
  });
});

describe("traceUrl", () => {
  it("follows 301 and 308 on the same site to a 200: moved", async () => {
    const fetchHop = site({
      [OLD]: { status: 308, location: "/en/blog/garden-sheds" },
    });
    expect(await traceUrl(OLD, fetchHop)).toEqual({ result: "moved", httpStatus: 200, redirectTo: NEW });
    const twoHops = site({
      "http://acme.test/blog/x": { status: 301, location: "https://www.acme.test/blog/x" },
      "https://www.acme.test/blog/x": { status: 308, location: "https://acme.test/en/blog/x" },
    });
    expect(await traceUrl("http://acme.test/blog/x", twoHops)).toEqual({ result: "moved", httpStatus: 200, redirectTo: "https://acme.test/en/blog/x" });
  });

  it("does not move on a temporary redirect", async () => {
    for (const status of [302, 303, 307]) {
      const fetchHop = site({ [OLD]: { status, location: NEW } });
      expect(await traceUrl(OLD, fetchHop)).toEqual({ result: "temporary_redirect", httpStatus: status, redirectTo: NEW });
    }
    // A permanent hop followed by a temporary one is still temporary.
    const mixed = site({ [OLD]: { status: 301, location: NEW }, [NEW]: { status: 302, location: "https://acme.test/x" } });
    expect((await traceUrl(OLD, mixed)).result).toBe("temporary_redirect");
  });

  it("does not move to another site", async () => {
    const fetchHop = site({ [OLD]: { status: 301, location: "https://bravo.test/garden-sheds" } });
    expect(await traceUrl(OLD, fetchHop)).toEqual({ result: "other_domain", httpStatus: 301, redirectTo: "https://bravo.test/garden-sheds" });
  });

  it("records 404 and 410, and more than three hops", async () => {
    expect((await traceUrl(OLD, site({ [OLD]: { status: 404, location: null } }))).result).toBe("not_found");
    expect((await traceUrl(OLD, site({ [OLD]: { status: 410, location: null } }))).result).toBe("gone");
    const loop = site({
      "https://acme.test/1": { status: 301, location: "/2" },
      "https://acme.test/2": { status: 301, location: "/3" },
      "https://acme.test/3": { status: 301, location: "/4" },
      "https://acme.test/4": { status: 301, location: "/5" },
    });
    expect((await traceUrl("https://acme.test/1", loop)).result).toBe("too_many_redirects");
    expect(loop.asked).toHaveLength(4);
  });

  it("reports a network failure or a 5xx as an error, never as missing", async () => {
    expect((await traceUrl(OLD, site({ [OLD]: new Error("Timed out") }))).result).toBe("error");
    expect(await traceUrl(OLD, site({ [OLD]: { status: 503, location: null } }))).toMatchObject({ result: "error", httpStatus: 503 });
  });
});

function db(articles: Array<{ id: string; url: string }>, articleUrls: Array<Record<string, unknown>> = []) {
  return new FakeSupabase({
    articles: articles.map((a) => ({ id: a.id, user_id: "user-1", business_id: "biz-1", status: "published", published_url: a.url })),
    article_urls: articleUrls,
  });
}

describe("checkSiteArticleUrls", () => {
  const now = new Date("2026-12-05T06:50:00Z");

  it("switches published_url on a 308 and keeps the old address as an alias", async () => {
    const fake = db([{ id: "a1", url: OLD }]);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const result = await checkSiteArticleUrls({
      admin: fake as unknown as SupabaseClient,
      businessId: "biz-1",
      now,
      fetchHop: site({ [OLD]: { status: 308, location: NEW } }),
    });
    info.mockRestore();
    expect(result).toMatchObject({ status: "checked", checked: 1, moved: 1 });
    expect(fake.tables.articles[0].published_url).toBe(NEW);
    const rows = fake.tables.article_urls;
    expect(rows.find((r) => r.url === OLD)).toMatchObject({ source: "published", check_result: "moved", http_status: 200, redirect_to: NEW });
    expect(rows.find((r) => r.url === NEW)).toMatchObject({ source: "redirect", check_result: "ok", normalized_url: "acme.test/en/blog/garden-sheds" });
  });

  it("leaves published_url alone on a 302, another domain or a 404, and records each", async () => {
    const fake = db([
      { id: "a1", url: "https://acme.test/blog/a" },
      { id: "a2", url: "https://acme.test/blog/b" },
      { id: "a3", url: "https://acme.test/blog/c" },
    ]);
    const result = await checkSiteArticleUrls({
      admin: fake as unknown as SupabaseClient,
      businessId: "biz-1",
      now,
      fetchHop: site({
        "https://acme.test/blog/a": { status: 302, location: "/en/blog/a" },
        "https://acme.test/blog/b": { status: 301, location: "https://bravo.test/b" },
        "https://acme.test/blog/c": { status: 404, location: null },
      }),
    });
    expect(result).toMatchObject({ checked: 3, moved: 0, notFound: 1, redirecting: 2 });
    expect(fake.tables.articles.map((a) => a.published_url)).toEqual([
      "https://acme.test/blog/a",
      "https://acme.test/blog/b",
      "https://acme.test/blog/c",
    ]);
    expect(fake.tables.article_urls.map((r) => r.check_result).sort()).toEqual(["not_found", "other_domain", "temporary_redirect"]);
    // The article is never deleted or unpublished for a 404.
    expect(fake.tables.articles.every((a) => a.status === "published")).toBe(true);
  });

  it("stops at the daily cap, counting checks already made today, and goes oldest first", async () => {
    const articles = Array.from({ length: 30 }, (_, i) => ({ id: `a${String(i).padStart(2, "0")}`, url: `https://acme.test/blog/${i}` }));
    const already = [
      // Checked today: counts against the cap, not re-asked.
      ...Array.from({ length: 5 }, (_, i) => ({ article_id: `a${String(i).padStart(2, "0")}`, business_id: "biz-1", user_id: "user-1", url: `https://acme.test/blog/${i}`, source: "published", checked_at: "2026-12-05T01:00:00.000Z", check_result: "ok" })),
      // Checked 10 days ago: due, after the never-checked.
      { article_id: "a05", business_id: "biz-1", user_id: "user-1", url: "https://acme.test/blog/5", source: "published", checked_at: "2026-11-25T01:00:00.000Z", check_result: "ok" },
      // Checked 2 days ago: not due.
      { article_id: "a06", business_id: "biz-1", user_id: "user-1", url: "https://acme.test/blog/6", source: "published", checked_at: "2026-12-03T01:00:00.000Z", check_result: "ok" },
    ];
    const fake = db(articles, already);
    const fetchHop = site({});
    const result = await checkSiteArticleUrls({ admin: fake as unknown as SupabaseClient, businessId: "biz-1", now, fetchHop });
    expect(result.checked).toBe(URL_CHECK_DAILY_CAP - 5);
    expect(fetchHop.asked).not.toContain("https://acme.test/blog/0");
    expect(fetchHop.asked).not.toContain("https://acme.test/blog/6");
    // 23 never checked compete for 20 places: a05 (checked before) waits.
    expect(fetchHop.asked).not.toContain("https://acme.test/blog/5");

    const again = await checkSiteArticleUrls({ admin: fake as unknown as SupabaseClient, businessId: "biz-1", now, fetchHop });
    expect(again).toMatchObject({ status: "skipped", reason: "daily_cap_reached", checked: 0 });
  });

  it("narrows to the articles it is given, with its own re-check interval", async () => {
    const fake = db(
      [{ id: "a1", url: OLD }, { id: "a2", url: "https://acme.test/blog/other" }],
      [{ article_id: "a1", business_id: "biz-1", user_id: "user-1", url: OLD, source: "published", checked_at: "2026-12-01T00:00:00.000Z", check_result: "ok" }]
    );
    const fetchHop = site({});
    await checkSiteArticleUrls({ admin: fake as unknown as SupabaseClient, businessId: "biz-1", now, fetchHop, articleIds: ["a1"], recheckDays: 3 });
    expect(fetchHop.asked).toEqual([OLD]);
  });

  it("does nothing when the alias table cannot be read: a move would lose the old address", async () => {
    const fake = db([{ id: "a1", url: OLD }]);
    const from = fake.from.bind(fake);
    (fake as unknown as { from: (t: string) => unknown }).from = (table: string) => {
      if (table !== "article_urls") return from(table);
      const failing = { select: () => failing, eq: () => failing, in: () => failing, order: () => failing, range: async () => ({ data: null, error: { message: "relation does not exist" } }) };
      return failing;
    };
    const fetchHop = site({ [OLD]: { status: 308, location: NEW } });
    const result = await checkSiteArticleUrls({ admin: fake as unknown as SupabaseClient, businessId: "biz-1", now, fetchHop });
    expect(result).toMatchObject({ status: "skipped", reason: "alias_table_unreadable" });
    expect(fetchHop.asked).toEqual([]);
    expect(fake.tables.articles[0].published_url).toBe(OLD);
  });
});
