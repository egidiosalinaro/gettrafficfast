import { z } from "zod";
import { DEFAULT_QUERY_LIMIT, MAX_QUERY_LIMIT, loadSearchQueries } from "@/lib/analytics/search-queries";
import { defineTool } from "./tool";

/**
 * Growth → Google → Top searches, and the article modal's "Searches that
 * show this article", as a tool: the stored snapshot of Google's searches
 * per page, through lib/analytics/search-queries.ts, the function
 * GET /api/search-queries calls. Stored rows only, free: Google is not
 * asked.
 */

const QueryRow = z.object({
  query: z.string().describe("What people typed, lowercased."),
  page: z.string().describe("The page Google showed for it."),
  articleId: z.string().nullable().describe("The published article at that page; null for a page that is not one of the site's articles."),
  articleTitle: z.string().nullable(),
  impressions: z.number(),
  clicks: z.number(),
  ctr: z.number().nullable().describe("clicks / impressions, 0 to 1; null with no impression."),
  position: z.number().nullable().describe("Google's impression-weighted average position (1 is the top); null with no impression."),
});

const PageRow = z.object({
  page: z.string(),
  articleId: z.string().nullable(),
  articleTitle: z.string().nullable(),
  queries: z.number().describe("Listed searches for this page."),
  impressions: z.number().describe("Summed over the listed searches only: lower than the page's own total (anonymised searches are not listed)."),
  clicks: z.number(),
  ctr: z.number().nullable(),
  position: z.number().nullable(),
  topQueries: z.array(z.string()).describe("Its biggest searches by impressions, at most three."),
});

export const getSearchQueries = defineTool({
  name: "get_search_queries",
  title: "Get Google searches",
  description:
    "Which Google searches show the site, and on which page or article: per search and page, the impressions, clicks, CTR and Google's average position over the last 28 (default) or 7 settled days, from Search Console. Without articleId, also `pages`: per page, its listed searches summed and its top searches (which pages get which searches). Filter by `articleId`, part of the `page` URL or part of the `query`; sort by impressions (default), clicks or position (best first); `limit` 50, at most 200 (`matching` says how many rows matched before it). `state` says when there is nothing to list and why: not_connected (Search Console not connected), no_property, no_snapshot (connected, the first report arrives with the next daily sync): those are not zero searches. Google's data: about 2 to 3 days late, and rare searches Google anonymises are never listed, so the searches add up to fewer impressions than the page totals (get_results, get_growth). Stored rows only; asks Google nothing.",
  input: z.object({
    days: z.union([z.literal(7), z.literal(28)]).default(28).describe("The last 28 settled days (default) or 7."),
    articleId: z.string().uuid().optional().describe("Only the searches that show this published article."),
    page: z.string().trim().min(1).max(500).optional().describe("Only pages whose URL contains this, any case."),
    query: z.string().trim().min(1).max(200).optional().describe("Only searches containing this, any case."),
    limit: z.number().int().min(1).max(MAX_QUERY_LIMIT).default(DEFAULT_QUERY_LIMIT),
    sort: z.enum(["impressions", "clicks", "position"]).default("impressions"),
  }),
  output: z.object({
    state: z.enum(["not_connected", "no_property", "no_snapshot", "ready"]),
    message: z.string(),
    connected: z.boolean(),
    siteUrl: z.string().nullable(),
    days: z.number(),
    window: z.object({ from: z.string(), to: z.string() }).nullable().describe("The settled days the report covers; null without one."),
    capturedAt: z.string().nullable().describe("When the report was read from Google."),
    matching: z.number().nullable().describe("Rows matching the filters before limit; null without a report (not 0)."),
    totals: z
      .object({ impressions: z.number(), clicks: z.number(), ctr: z.number().nullable() })
      .nullable()
      .describe("Over the matching listed searches; null without a report."),
    rows: z.array(QueryRow),
    pages: z.array(PageRow).describe("Per page over the matching rows, by impressions, at most limit; [] when articleId is given."),
    note: z.string(),
  }),
  scope: "read",
  paid: false,
  owns: { articleId: "articles" },
  async handler(ctx, input) {
    return loadSearchQueries(ctx.client, ctx.businessId, input);
  },
});

export const SEARCH_QUERY_TOOLS = [getSearchQueries] as const;
