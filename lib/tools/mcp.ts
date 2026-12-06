import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type GetPromptResult,
  type Tool as McpTool,
} from "@modelcontextprotocol/sdk/types.js";
import type { Caller } from "@/lib/api-auth";
import { BILLING_URL } from "@/lib/paid-access";
import { describeTool } from "./schema";
import { runTool, type RunToolDeps } from "./runner";
import { registryFor } from "./owner";
import { PROMPTS, describePrompt, renderPrompt } from "./prompts";
import { requiredScopes, type Tool } from "./tool";

/**
 * The MCP face of the tool registry (docs/API.md "MCP").
 *
 * The low-level `Server` rather than `McpServer`, on purpose: McpServer
 * validates input with its own copy of each schema and phrases its own
 * errors, while here the registry is the single source. `tools/list`
 * publishes the same JSON Schemas as `GET /api/v1/tools`, and `tools/call`
 * goes through `runTool`, the REST runner's path: same scopes, ownership
 * checks, paywall, validation and error codes.
 *
 * One server per request, for one caller: the endpoint is stateless (no MCP
 * session id), which is what a serverless function can honour.
 *
 * Prompts (`prompts/list`, `prompts/get`) are the routine as commands a
 * person picks in Claude (lib/tools/prompts.ts): text templates that call
 * no tool themselves.
 */

export const MCP_SERVER_NAME = "gettrafficfast";
export const MCP_SERVER_VERSION = "1.0.0";

export const MCP_INSTRUCTIONS = [
  "GetTrafficFast writes and publishes the articles that make a business findable, and finds conversations worth answering and drafts replies in its owner's voice.",
  "Every tool acts on one site. A connection may cover several: whoami lists them (businesses) and the default one (defaultSite: the one saved for this connection, else the oldest). Every site-scoped tool takes an optional site argument, the site's id, name or domain: when the connection covers several sites, use the site the person names, else the saved default (defaultSource saved), else ask which one, and pass site on every call of that task. Without site, the default site; a connection limited to one site cannot reach another.",
  "When the person says to change their default site (\"use Bravo by default\"), call set_default_site with it: it is saved on this connection and used by every later call that names no site, in this chat and the next; site null goes back to the oldest.",
  "The product never posts on its own, and never on Reddit or any social site but X. get_reply_intent_url gives the link a person opens to post a reply on X themselves, and mark_reply_posted records that they did. The one exception is post_on_x: when the site has an X account connected (get_x_posting_account) and a reply target's xPostAllowed is true (its post mentions or quotes that account), it posts that reply from that account; and with postDraftId it posts one of the post drafts GTF prepares each day for that account (get_today's postOfTheDay, list_x_post_drafts). It needs confirm: true, the person's yes to that exact post, so ask the person before every post. Every other reply is posted by the person.",
  "Four tools write to the owner's own site: publish_article (puts an article on it), update_article (changes a written or published article's title, H1, search title, description or whole body, and updates the live post), apply_article_revision (publishes a rewritten version waiting for review) and restore_article_version (puts an archived version back). Each needs confirm: true, so ask the person before every call.",
  "generate_article on a published article never changes the live page: the rewrite becomes a new version the person reviews (the article's modal shows New version ready, side by side with the live text, with the checks it failed); apply_article_revision publishes it after their yes, discard_article_revision drops it. generate_article takes instructions (what to change, what to keep): guidance, never facts; facts come only from Facts for articles, About you and the business profile, and the fact gate holds a text that says the business offers something those do not state or names a company no source names. When the person or you have a corrected text, apply it with update_article with bodyMarkdown (after their yes): it is applied as written and the checks' findings come back as warnings to tell them. When a live article was changed for the worse, list_article_versions and restore_article_version put an earlier version back. Never tell the person to edit their site by hand.",
  "Overlapping topics (two articles competing for one search) are resolved by GetTrafficFast itself, every day, a few pages at a time: the stronger article (clicks, then impressions, then position, then age) is kept; each weaker page is retargeted on a different search it already gets, or folded into the stronger one with an internal link near its top; a written draft that overlaps is held, an overlapping topic never goes on the calendar. get_content and list_duplicate_keywords return this in overlapStatus (summary, what was done, what is in progress): report it as it is. Never tell the person to create redirects, edit their site or its code by hand, or change hosting settings (Vercel, WordPress, DNS) to fix an overlap: they may have no access, and nothing needs doing. If they want a title changed now, offer update_article and call it after their yes.",
  `Every tool needs an active plan on the GetTrafficFast account. Without one, every tool call answers with the error code subscription_required: do not retry it, and tell the person plainly that this GetTrafficFast account has no active plan, so its tools are unavailable, and that the account owner can manage the plan at ${BILLING_URL}. Listing tools and prompts works without a plan.`,
  "A connection has two permissions: Read, and Write, which covers every change, the AI work (drafts, articles, research, visibility runs) and publishing. What the work costs is included in the plan: never ask the person to approve a cost. Tools marked paid count against daily caps; a key or a connected app may make 60 calls a minute.",
  "draft_reply, run_reply_discovery and generate_article return a jobId; get_job says how it ended.",
  "GetTrafficFast turns the impressions Google already gives into clicks by itself, every day (Grow what Google already shows, which includes what was Push page 3): for up to 2 articles a site a day, those with the most clicks missing against what their position should earn, it aligns the headline, search title and description with the search the page already gets most impressions for, adds a 2 or 3 sentence answer under the headline from the article's own text, links to it from the site's related pages, and adds a short FAQ from the page's other searches; each article at most once in 21 days, then the outcome is measured. list_growth_opportunities lists what waits, what changed and the outcomes; get_article (growth) and list_article_versions (kind grow) show it per article. While 5 or more articles wait, Autopilot writes one new article every 2 days instead of daily. Report what it did and its outcomes as the tools return them; never ask the person to change titles or pages by hand for this, and never call a change a success before its outcome is measured.",
  "Autopilot, images, growing articles (Push page 3) and the weekly visibility run are on by default for every site: never ask the person to turn them on. Images start once the site's image style is chosen (get_onboarding_status, step hasImageStyle): until then articles go out without images; ask the person how their images should look, then update_media_settings with style (and brand colours if they give them) chooses it.",
  "Google (Search Console) is read at three levels: get_growth the site's totals, get_results each article's impressions, clicks and average position, get_search_queries which searches show which page or article (impressions, clicks, CTR, position, 7 or 28 days). It is Google's data, about 2 to 3 days late, and rare searches Google anonymises are never listed.",
  "Two prompts run the routine: daily_routine (Today, one reply at a time) and weekly_review (Growth and Content); both take an optional site.",
].join(" ");

/** A registry tool as MCP's `tools/list` describes it. */
export function toMcpTool(tool: Tool): McpTool {
  const described = describeTool(tool);
  return {
    name: described.name,
    title: described.title,
    // Every customer tool needs a plan (the instructions say so once); a paid one counts against the daily caps.
    description: tool.paid ? `${described.description} Paid: counts against the daily caps.` : described.description,
    inputSchema: described.inputSchema as McpTool["inputSchema"],
    outputSchema: described.outputSchema as McpTool["outputSchema"],
    annotations: {
      title: described.title,
      readOnlyHint: tool.scope === "read",
      // Nothing posts on a social site; the few that delete the customer's data say so.
      destructiveHint: tool.destructive === true,
      // A tool that publishes reaches outside the product: the customer's live site, or X.
      openWorldHint: tool.publishes === true,
    },
    _meta: {
      "gettrafficfast/scopes": described.scopes,
      "gettrafficfast/paid": tool.paid,
      "gettrafficfast/subscription": described.subscription,
    },
  };
}

/**
 * An MCP server for `caller`. `tools/list` shows what the caller's key may
 * call (a read-only key sees the read tools); `tools/call` refuses the rest
 * all the same. A platform owner's caller also sees the owner's tools
 * (`registryFor`, lib/tools/owner.ts) when the connection's site is one of
 * the platform's own; nobody else ever sees them listed.
 */
export function createMcpServer(caller: Caller, deps: RunToolDeps = {}): Server {
  const registry = deps.registry ?? registryFor(caller.userId, caller.businessId);
  const server = new Server(
    { name: MCP_SERVER_NAME, title: "GetTrafficFast", version: MCP_SERVER_VERSION },
    { capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } }, instructions: MCP_INSTRUCTIONS }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: registry
      .list()
      .filter((tool) => requiredScopes(tool).every((scope) => caller.scopes.includes(scope)))
      .map(toMcpTool),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const run = await runTool(caller, request.params.name, request.params.arguments ?? {}, { ...deps, registry });
    if (!run.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: run.error }) }],
      };
    }
    return {
      content: [{ type: "text", text: JSON.stringify(run.output) }],
      structuredContent: run.output,
    };
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: PROMPTS.map(describePrompt) }));

  // An unknown name or a refused argument is a JSON-RPC error -32602, the spec's "Invalid params".
  server.setRequestHandler(GetPromptRequestSchema, async (request): Promise<GetPromptResult> => {
    const rendered = renderPrompt(request.params.name, request.params.arguments, caller);
    if (!rendered.ok) throw new McpError(ErrorCode.InvalidParams, rendered.message);
    return {
      description: rendered.description,
      messages: [{ role: "user", content: { type: "text", text: rendered.text } }],
    };
  });

  return server;
}
