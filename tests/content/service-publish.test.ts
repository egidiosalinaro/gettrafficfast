import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { publishArticle } from "@/lib/content/service";
import type { CanonicalArticle } from "@/lib/content/types";
import type { IntegrationRow } from "@/lib/integrations/types";
import type { ResolvedLiveUrl } from "@/lib/lifecycle/live-url";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * What publishArticle stores after a delivery: the address the site serves
 * and declares canonical (lib/lifecycle/live-url.ts), the delivered one kept
 * as an alias, and never a step back from an address already resolved.
 */

const delivered = vi.hoisted(() => ({ url: "https://acme.test/blog/garden-sheds" }));
vi.mock("@sentry/nextjs", () => ({ captureException: () => {}, captureMessage: () => {} }));
vi.mock("@/lib/publishing/registry", () => ({
  resolveAdapter: () => ({
    type: "webhook",
    deliver: async () => ({ url: delivered.url, externalId: delivered.url, payload: {}, response: { url: delivered.url } }),
  }),
}));

const DELIVERED = "https://acme.test/blog/garden-sheds";
const LIVE = "https://www.acme.test/en/blog/garden-sheds";

const integration = { id: "int-1", user_id: "user-1", business_id: "biz-1", type: "webhook", config: {}, status: "connected" } as unknown as IntegrationRow;
const canonical = { articleId: "art-1", title: "Garden sheds" } as unknown as CanonicalArticle;

function db(article: Record<string, unknown> = {}, articleUrls: Array<Record<string, unknown>> = []) {
  return new FakeSupabase({
    articles: [{ id: "art-1", user_id: "user-1", business_id: "biz-1", status: "generated", published_url: null, ...article }],
    article_urls: articleUrls,
    integrations: [{ id: "int-1", status: "connected" }],
    keywords: [{ id: "kw-1", status: "scheduled" }],
    publish_attempts: [],
  });
}

const publish = (fake: FakeSupabase, resolved: ResolvedLiveUrl) =>
  publishArticle({
    supabase: fake as unknown as SupabaseClient,
    articleId: "art-1",
    userId: "user-1",
    businessId: "biz-1",
    keywordId: "kw-1",
    canonical,
    integration,
    resolveUrl: async (url) => {
      expect(url).toBe(DELIVERED);
      return resolved;
    },
  });

beforeEach(() => {
  delivered.url = DELIVERED;
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("publishArticle stores the live address", () => {
  it("stores the resolved address, keeps the delivered one as an alias, and answers with the live one", async () => {
    const fake = db();
    const outcome = await publish(fake, { url: LIVE, source: "redirect", httpStatus: 200 });
    expect(outcome).toEqual({ ok: true, url: LIVE, externalId: DELIVERED });
    expect(fake.tables.articles[0]).toMatchObject({ status: "published", published_url: LIVE, external_post_id: DELIVERED });
    expect(fake.tables.publish_attempts[0]).toMatchObject({ ok: true, published_url: LIVE });
    expect(fake.tables.article_urls.find((r) => r.url === DELIVERED)).toMatchObject({ source: "published", normalized_url: "acme.test/blog/garden-sheds" });
    expect(fake.tables.article_urls.find((r) => r.url === LIVE)).toMatchObject({ source: "redirect", check_result: "ok", http_status: 200, normalized_url: "acme.test/en/blog/garden-sheds" });
  });

  it("records a canonical as a canonical", async () => {
    const fake = db();
    await publish(fake, { url: LIVE, source: "canonical", httpStatus: 200 });
    expect(fake.tables.article_urls.find((r) => r.url === LIVE)).toMatchObject({ source: "canonical" });
  });

  it("stores the delivered address as before when it is already the live one or cannot be checked", async () => {
    const same = db();
    await publish(same, { url: DELIVERED, source: "delivered", httpStatus: 200 });
    expect(same.tables.articles[0].published_url).toBe(DELIVERED);
    expect(same.tables.article_urls).toEqual([]);

    const unreachable = db();
    const outcome = await publish(unreachable, { url: DELIVERED, source: "delivered", httpStatus: null });
    expect(outcome).toMatchObject({ ok: true, url: DELIVERED });
    expect(unreachable.tables.articles[0].published_url).toBe(DELIVERED);
  });

  it("keeps an address resolved before when a republish cannot reach the page", async () => {
    const fake = db({ status: "published", published_url: LIVE }, [
      { article_id: "art-1", business_id: "biz-1", user_id: "user-1", url: LIVE, source: "redirect" },
    ]);
    const outcome = await publish(fake, { url: DELIVERED, source: "delivered", httpStatus: null });
    expect(outcome).toMatchObject({ ok: true, url: LIVE });
    expect(fake.tables.articles[0].published_url).toBe(LIVE);
  });

  it("does not keep an older address nobody resolved: the destination's answer wins", async () => {
    const previous = "https://acme.test/blog/old-slug";
    const fake = db({ status: "published", published_url: previous }, [
      { article_id: "art-1", business_id: "biz-1", user_id: "user-1", url: previous, source: "published" },
    ]);
    await publish(fake, { url: DELIVERED, source: "delivered", httpStatus: null });
    expect(fake.tables.articles[0].published_url).toBe(DELIVERED);
  });
});
