import { z } from "zod";
import { XPostDraftView, editXPostDraft, listXPostDrafts, skipXPostDraft, type XPostDraftRefusal } from "@/lib/x-posts/store";
import { defineTool, ToolError } from "./tool";

/**
 * The site's own X post drafts as tools (docs/X_POSTS.md, docs/API.md
 * "Posts of your own on X"): list them, edit one, skip one. Posting one is
 * `post_on_x` with `postDraftId` (lib/tools/x-posting.ts), publish scope and
 * confirm: true. Each calls the function the Today card's route calls
 * (lib/x-posts/store.ts).
 */

const PostDraftId = z.string().uuid().describe("A post draft's id, from list_x_post_drafts or get_today's postOfTheDay.");

function refusal(result: XPostDraftRefusal): ToolError {
  if (result.code === "not_found") return new ToolError("not_found", result.error, 404);
  if (result.code === "invalid_input") return new ToolError("invalid_input", result.error, 400);
  return new ToolError("invalid_state", result.error, 409);
}

export const listXPostDraftsTool = defineTool({
  name: "list_x_post_drafts",
  title: "List the site's X post drafts",
  description:
    "The posts GTF drafted for this site's own X account (one a day by default when an X account is connected; 0 to 3 a day with update_voice_settings xPostsPerDay), newest first. Each has its kind (article: announces a new article with its link; fact: one point from the site's articles or Facts for articles; question: answers a question people ask; lesson: the idea of a reply that did well), the material it was made from (sources), and its status: ready (waits for post_on_x with postDraftId, edit_x_post_draft or skip_x_post_draft; expires 48 hours after it was written), posted (with its link and X's public numbers of one day, nulls where not measured), skipped or expired. GTF never posts one on its own. Reads only.",
  input: z.object({
    status: z.enum(["ready", "posted", "all"]).default("all").describe("ready: waiting now; posted; all (default)."),
    limit: z.number().int().min(1).max(50).default(20),
  }),
  output: z.object({ drafts: z.array(XPostDraftView) }),
  scope: "read",
  paid: false,
  async handler(ctx, input) {
    const drafts = await listXPostDrafts(ctx.client, ctx.businessId, { status: input.status, limit: input.limit });
    if (drafts === null) throw new ToolError("unavailable", "The post drafts could not be read right now.", 503);
    return { drafts };
  },
});

export const editXPostDraftTool = defineTool({
  name: "edit_x_post_draft",
  title: "Edit an X post draft",
  description:
    "Replaces the text of a ready post draft of the site's own with the person's words, saved as written. Refused when X would refuse it: empty, or over 280 characters as X counts them (a link counts 23). Nothing is posted: post_on_x with postDraftId does that, on the person's yes.",
  input: z.object({
    postDraftId: PostDraftId,
    text: z.string().trim().min(1).max(4000).describe("The post as it should go out."),
  }),
  output: z.object({ draft: XPostDraftView }),
  scope: "write",
  paid: false,
  owns: { postDraftId: "x_post_drafts" },
  async handler(ctx, input) {
    const result = await editXPostDraft({ supabase: ctx.client, businessId: ctx.businessId, draftId: input.postDraftId, text: input.text });
    if (!result.ok) throw refusal(result);
    return { draft: result.draft };
  },
});

export const skipXPostDraftTool = defineTool({
  name: "skip_x_post_draft",
  title: "Skip an X post draft",
  description: "Skips a ready post draft of the site's own: it leaves Today and is never posted. Its material is not used again for 30 days.",
  input: z.object({ postDraftId: PostDraftId }),
  output: z.object({ draft: XPostDraftView }),
  scope: "write",
  paid: false,
  owns: { postDraftId: "x_post_drafts" },
  async handler(ctx, input) {
    const result = await skipXPostDraft({ supabase: ctx.client, businessId: ctx.businessId, draftId: input.postDraftId });
    if (!result.ok) throw refusal(result);
    return { draft: result.draft };
  },
});

export const X_POST_DRAFT_TOOLS = [listXPostDraftsTool, editXPostDraftTool, skipXPostDraftTool] as const;
