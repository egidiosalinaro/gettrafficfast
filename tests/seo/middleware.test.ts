import { readdirSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveRobots } from "next/dist/build/webpack/loaders/metadata/resolve-route-data";

/**
 * Who is sent to sign-up (2026-12-05): only a signed-out visitor on the
 * signed-in product. An unknown public path reaches the router and answers
 * 404, instead of a 307 to the sign-up form; /llms.txt stays open; a
 * subscriber on /pricing goes into the app. And robots.txt lets crawlers
 * read the removed Citation Index's redirect.
 */

const m = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fictional.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "fictional-publishable-key";
  return { claims: null as null | { sub: string }, subscribed: false, subscriptionReads: 0 };
});

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getClaims: async () => ({ data: m.claims ? { claims: m.claims } : null }) },
  }),
}));
vi.mock("@/lib/subscription-live", () => ({
  readLiveSubscription: async () => {
    m.subscriptionReads += 1;
    return m.subscribed;
  },
}));

import { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { APP_PREFIXES, isAppPath, isPublicPath, requiresSignIn } from "@/lib/public-paths";
import robots from "@/app/robots";

const request = (pathname: string) => new NextRequest(new URL(pathname, "https://gettrafficfa.st"));

beforeEach(() => {
  m.claims = null;
  m.subscribed = false;
  m.subscriptionReads = 0;
});

describe("the middleware, signed out", () => {
  it.each(["/ai.txt", "/llms-full.txt", "/xyz-not-existing-page", "/blog/zzz-not-existing", "/calendar"])(
    "lets %s through to the router, which answers 404",
    async (pathname) => {
      const response = await updateSession(request(pathname));
      expect(response.headers.get("location")).toBeNull();
      expect(response.status).toBe(200);
    }
  );

  it.each(["/", "/llms.txt", "/sitemap.xml", "/robots.txt", "/pricing", "/blog", "/docs/mcp"])("serves %s", async (pathname) => {
    const response = await updateSession(request(pathname));
    expect(response.headers.get("location")).toBeNull();
  });

  it.each(["/today", "/settings/billing", "/content/articles", "/growth/ai", "/dashboard", "/keywords", "/placements"])(
    "sends %s to sign-up, as before",
    async (pathname) => {
      const response = await updateSession(request(pathname));
      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location")!).pathname).toBe("/auth/sign-up");
    }
  );
});

describe("the middleware, signed in", () => {
  it("opens the product", async () => {
    m.claims = { sub: "user-1" };
    expect((await updateSession(request("/today"))).headers.get("location")).toBeNull();
  });

  it("sends a subscriber from /pricing into the app, which the page no longer does itself", async () => {
    m.claims = { sub: "user-1" };
    m.subscribed = true;
    const response = await updateSession(request("/pricing"));
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).pathname).toBe("/today");
  });

  it("leaves /pricing to someone without a plan, and reads no plan anywhere else", async () => {
    m.claims = { sub: "user-1" };
    expect((await updateSession(request("/pricing"))).headers.get("location")).toBeNull();
    expect(m.subscriptionReads).toBe(1);
    await updateSession(request("/blog"));
    await updateSession(request("/"));
    expect(m.subscriptionReads).toBe(1);
  });
});

describe("requiresSignIn", () => {
  it("is true only on the product", () => {
    expect(requiresSignIn("/settings")).toBe(true);
    expect(requiresSignIn("/settings/api-keys")).toBe(true);
    expect(requiresSignIn("/settingsx")).toBe(false);
    expect(requiresSignIn("/ai.txt")).toBe(false);
    expect(requiresSignIn("/pricing/success")).toBe(false);
    expect(requiresSignIn("/oauth/authorize")).toBe(false);
  });

  it("covers every section of app/(app), and every other top-level route is public", () => {
    const appDir = path.resolve(__dirname, "../../app");
    const dirs = (dir: string) =>
      readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    for (const section of dirs(path.join(appDir, "(app)"))) {
      expect(isAppPath(`/${section}`), `/${section} is in app/(app) but not in APP_PREFIXES`).toBe(true);
    }
    // Every other top-level route either serves strangers or is a machine route.
    const others = dirs(appDir).filter((name) => !name.startsWith("(") && name !== "api");
    for (const name of others) {
      const pathname = `/${name}`;
      const probe = name === "auth" ? "/auth/sign-up" : name === "oauth" ? "/oauth/token" : name === ".well-known" ? "/.well-known/x" : pathname;
      expect(isPublicPath(probe), `${pathname} is neither public nor in APP_PREFIXES`).toBe(true);
    }
    expect(APP_PREFIXES.length).toBeGreaterThan(0);
  });
});

describe("robots.txt and the removed Citation Index (temporary, 2026-12-05)", () => {
  it("allows both Citation Index paths in every group, so the redirect can be read", () => {
    const text = resolveRobots(robots());
    const blocks = text.trim().split("\n\n");
    for (const block of blocks.slice(0, 3)) {
      expect(block).toContain("Allow: /citation-index\n");
      expect(block).toContain("Allow: /citation-index/methodology\n");
      expect(block).toContain("Disallow: /\n");
    }
  });

  it("still closes the product and keeps the AI crawler groups as they were", () => {
    const body = robots();
    const rules = Array.isArray(body.rules) ? body.rules : [body.rules];
    expect(rules).toHaveLength(3);
    for (const rule of rules) {
      expect(rule.allow).toEqual(rules[0].allow);
      expect(rule.disallow).toEqual(["/", "/pricing/success", "/pricing/cancel"]);
      expect(rule.allow).toEqual(expect.arrayContaining(["/$", "/blog", "/llms.txt", "/sitemap.xml"]));
    }
  });
});
