import { z } from "zod";
import { HINTS } from "@/lib/api-errors";
import { loadSiteSettings } from "@/lib/business/save-settings";
import { ToolError, type ToolContext } from "./tool";

/**
 * What the write tools share: the `confirm` field some of them still take,
 * and the mapping of a lib function's `{ status, error }` refusal to the
 * API's error.
 *
 * Since 2026-12-05 no settings change asks for a second yes or a scope
 * beyond the tool's own: the costs are the platform's, and `write` covers
 * them. `confirm` stays on the settings tools that took it, accepted and
 * not needed, so a caller that still sends it is not refused. The yes that
 * matters, before something goes out in public, is `publish_article`'s and
 * `post_on_x`'s own `confirm: true`.
 */

export const Confirm = z
  .boolean()
  .default(false)
  .describe("Accepted and not needed: kept so a caller that still sends it is not refused.");

/**
 * A lib function's refusal as the API's error. A 500 is thrown as a plain
 * error, so the runner logs the detail and answers its own sentence: a
 * database message never reaches the caller.
 */
export function libRefusal(result: { status: number; error: string }): Error {
  switch (result.status) {
    case 400:
      return new ToolError("invalid_input", result.error, 400);
    case 404:
      return new ToolError("not_found", result.error, 404);
    case 409:
      return new ToolError("invalid_state", result.error, 409);
    case 429:
      return new ToolError("cap_reached", result.error, 429, HINTS.caps);
    case 503:
      return new ToolError("unavailable", result.error, 503);
    default:
      return new Error(result.error);
  }
}

// ── Partial settings changes ─────────────────────────────────────────────────

/**
 * A settings schema's fields, each optional and without its default: what a
 * partial change looks like. The route takes the whole object (a missing
 * field is its default); a tool takes only what changes, so an agent that
 * sends `{ enabled: true }` does not reset the rest.
 */
export function partialOf<S extends z.ZodRawShape>(shape: S) {
  return Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => {
      const inner = schema instanceof z.ZodDefault ? schema.unwrap() : schema;
      return [key, (inner as z.ZodType).optional()];
    })
  ) as unknown as { [K in keyof S]: z.ZodOptional<S[K] extends z.ZodDefault<infer T> ? T : S[K]> };
}

/** The fields a partial input names, without `confirm` and the ones left out. */
export function changesOf(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => key !== "confirm" && value !== undefined));
}

/** The merged settings through the route's strict schema; 400 `invalid_input` when they do not pass. */
export function strictSettings<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ToolError(
      "invalid_input",
      parsed.error.issues.map((i) => `${i.path.join(".") || "settings"}: ${i.message}`).join("; "),
      400
    );
  }
  return parsed.data;
}

/** The site's stored settings, to merge a change onto; 404 when the site is gone. */
export async function storedSettings(ctx: ToolContext) {
  const stored = await loadSiteSettings(ctx.client, ctx.userId, ctx.businessId);
  if (!stored) throw new ToolError("not_found", "This site is no longer on the account.", 404);
  return stored;
}
