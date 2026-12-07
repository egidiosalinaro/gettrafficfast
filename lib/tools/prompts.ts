import { z } from "zod";
import type { ApiKeyScope } from "@/lib/api-keys";

/**
 * MCP prompts (docs/API.md "Prompts"): the owner's routine as commands a
 * person picks inside Claude, `daily_routine` (Today, emptied) and
 * `weekly_review` (Growth and Content, on Sunday).
 *
 * A prompt is a text template and nothing else: it calls no tool, reads no
 * row and spends nothing. It tells Claude which tools to call, in which
 * order, and the product's rules while it does, the same rules the screens
 * keep: GTF never posts, a reply names no product and carries no link, a
 * number nobody measured is "not measured", AI answers are sampled and per
 * engine, no draft or rewrite unasked, no dollar amounts.
 *
 * Every tool a prompt names is in `uses`, and the test checks each one is
 * in the registry, so a renamed tool fails a test instead of a routine.
 * Arguments arrive as strings (MCP's `prompts/get`); each prompt validates
 * them with its own schema, and an empty string reads as absent, since some
 * clients send every argument they show.
 *
 * Both take an optional `site`: the routine then passes it on every tool
 * call (lib/tools/site.ts). Without it, a connection that covers several
 * sites is told to ask which one first; the prompt itself still reads no
 * row, so a name that matches no site is refused by the first tool call.
 */

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface PromptCaller {
  scopes: readonly ApiKeyScope[];
  /** The sites the connection covers; with more than one, the routine starts by settling which. */
  businessIds?: readonly string[];
}

export interface PromptDefinition<A extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  arguments: readonly PromptArgument[];
  /** Validates the string arguments and gives them their types and defaults. */
  args: A;
  /** The tools the text tells Claude to call: each must be in the registry. */
  uses: readonly string[];
  /** The text, for this caller's grant: what it may not do is said, not attempted. */
  render(args: z.output<A>, caller: PromptCaller): string;
}

/** An empty string is an argument not given. */
const optionalString = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), schema.optional());

const TimeZone = z
  .string()
  .trim()
  .max(64)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }, "not an IANA time zone, e.g. Europe/Berlin");

/** The site the routine is about, as the tools' `site` argument takes it (lib/tools/site.ts). */
const Site = z.string().trim().max(200);

const SITE_ARGUMENT: PromptArgument = {
  name: "site",
  description: "Which site, by name, domain or id, when the connection covers several. The default site when left empty.",
  required: false,
};

/**
 * Which site the routine works on: the one the person named, passed as
 * `site` on every call; else, with several sites (or a caller whose sites
 * are not known), the default the person saved with `set_default_site`, or
 * ask first when none is saved. Nothing with one site and no name: the
 * tools' default is the only site.
 */
function siteLines(site: string | undefined, caller: PromptCaller): string[] {
  if (site) {
    return [
      `- Work on my site "${site}" only: pass site "${site}" on every tool call. If a tool answers that it matches no site or several, call whoami, show me its businesses by name and ask which one.`,
    ];
  }
  const sites = caller.businessIds?.length;
  if (sites === 1 || sites === 0) return [];
  return [
    sites === undefined
      ? "- If this connection covers several sites (whoami lists them in businesses), settle which one before step 1, unless I already named one: when whoami's defaultSource is saved, use its defaultSite and tell me which; otherwise ask me. Then pass that site as site on every tool call."
      : "- This connection covers several sites. Before step 1, unless I already named one, call whoami: when its defaultSource is saved, use its defaultSite and tell me which; otherwise list its businesses by name and ask me which site. Then pass that site as site on every tool call.",
    ...(caller.scopes.includes("write")
      ? ["- If I say to make a site my default, call set_default_site with it: calls that name no site then act on it, in this chat and the next."]
      : []),
  ];
}

const Days = z.enum(["7", "28"], { message: "7 or 28" });

const Topics = z
  .string()
  .trim()
  .regex(/^\d{1,2}$/, "a whole number from 1 to 20")
  .transform(Number)
  .pipe(z.number().int().min(1, "at least 1").max(20, "at most 20"));

/** The rules every routine keeps, as the screens keep them. */
const RULES = [
  "- GTF never posts on its own, and you never post without my yes: you give me the link, I post it myself. The one exception is Post on X, only where the step below offers it, and only after I say yes to that exact reply.",
  "- A reply names no product and carries no link. Never add either.",
  "- Say only what the tools return. A null is \"not measured\", never 0. No guessed numbers, no dollar amounts.",
  "- Overlapping topics (two articles competing for one search) are GTF's to fix: its daily run keeps the stronger article and retargets the weaker one on another search, or folds it into the stronger one with a link. When a tool returns overlapStatus, say its summary and what it did, as it is. Never tell me to create redirects, edit my site or its code by hand, or change hosting settings for an overlap. If I want a title changed now, offer update_article and call it only after my yes.",
  "- Regenerating a published article (generate_article) writes a new version for me to review; my live page does not change until I say yes to apply_article_revision. A text I or you have corrected goes on with update_article and bodyMarkdown, after my yes; a live article changed for the worse comes back with restore_article_version. Never tell me to edit my site by hand.",
];

function grantLines(caller: PromptCaller): string[] {
  const lines: string[] = [];
  if (!caller.scopes.includes("write")) {
    lines.push(
      "- This connection can only read. Approving, skipping, marking as posted and saving links need the Write permission: say so, and point me to Today (/today) or to reconnecting with Write."
    );
  }
  return lines;
}

const dailyArgs = z.object({ timeZone: optionalString(TimeZone), site: optionalString(Site) });

export const DAILY_ROUTINE: PromptDefinition<typeof dailyArgs> = {
  name: "daily_routine",
  title: "Run my day",
  description:
    "Today, emptied with you: progress toward the daily goal, then each reply in To do (approve, fix or skip; you post it on X yourself, or, for a post that mentions you, GTF posts it from your connected X account once you say yes), the post of the day GTF drafted for your own X account (post, edit or skip, posted only on your yes), then the other things that need a tap today. With nothing to answer, it says what GTF did today and does next. GTF and Claude never post on their own.",
  arguments: [
    {
      name: "timeZone",
      description: "Your IANA time zone, e.g. Europe/Berlin, so \"today\" is your day. UTC when left empty.",
      required: false,
    },
    SITE_ARGUMENT,
  ],
  args: dailyArgs,
  uses: [
    "whoami",
    "set_default_site",
    "update_article",
    "generate_article",
    "apply_article_revision",
    "restore_article_version",
    "get_today",
    "list_reply_inbox",
    "get_reply_intent_url",
    "post_on_x",
    "list_x_post_drafts",
    "edit_x_post_draft",
    "skip_x_post_draft",
    "mark_reply_posted",
    "mark_original_post_published",
    "correct_reply_draft",
    "edit_reply_draft",
    "dismiss_reply_target",
    "snooze_reply_target",
    "draft_reply",
    "write_own_reply",
    "set_reply_link",
    "paste_reply_links",
    "confirm_about_you_fact",
    "update_about_you_fact",
    "update_voice_settings",
  ],
  render({ timeZone, site }, caller) {
    const zone = timeZone ?? "UTC";
    return [
      `Run my day in GetTrafficFast (GTF) with me, one step at a time. My time zone: ${zone}.`,
      "",
      "Rules for the whole routine:",
      ...RULES,
      ...siteLines(site, caller),
      ...grantLines(caller),
      "",
      `1. Call get_today with timeZone "${zone}". In two or three lines: replies posted today against the goal (progress.posted of progress.goal; with no goal, just the count), where their links stand (progress.links.line), and how many wait in To do (counts.todo). Name the site you read (site.name): the web app's Today shows the site chosen in its site picker, so say which one this is. When expired.line is set, say it as given: those replies left To do because their window ended, never say they are still waiting. When an item of otherSites has todo above 0, say in one line how many replies wait there and offer to work on it next with the site argument. When counts.todo is 0, do not say "nothing urgent" or anything like it: say gtfToday.line and gtfToday.next as given, in one or two lines (what GTF did today and what it does next), add no number they do not hold, and go on to step 3.`,
      "",
      `2. Call list_reply_inbox with status "open" and timeZone "${zone}". Take the targets one at a time, in exactly the order list_reply_inbox returns them: it is the order of To do on the Today screen, so the person and you are on the same reply. Never reorder them by score, relevance or anything else, and count them as the screen does ("1 of N"). For each, show the platform and the author, the post (title or excerpt, and its url) and the draft (the first in drafts whose auditStatus is passed, else warning, else blocked, as the screen picks it; if it is not passed, say what the gate flagged). Then ask me: approve, fix or skip. Wait for my answer before the next one.`,
      "   - Approve, when the target's xPostAllowed is true (its post mentions or quotes the X account this site connected) and this connection has the Write permission: offer to post it on X now. Only on my yes to that reply, call post_on_x with the targetId, the draftId and confirm true; it is recorded as posted with its link. If its answer has posted false, give me its intentUrl and go on as below from \"Tell me to post it myself\".",
      "   - Approve, any other target: call get_reply_intent_url with the targetId and the draftId. Give me its url: it opens X with the reply typed in. If url is null, give me body to copy and threadUrl to open. Tell me to post it myself. When I say I posted it, call mark_reply_posted with the targetId and draftId, and my reply's link if I paste one (without it, GTF looks for the link on X by itself). If its answer has xHandleNeeded true, GTF does not know this site's X account yet: ask me for my X username once (the @ is optional) and save it with update_voice_settings, xHandle; if I would rather not, go on without it.",
      "   - When a draft is an original Reddit post (variant original post, not a reply), the first line is the title and the rest is the text. I submit it on the subreddit myself. Reddit removes replies from a profile that has not published, so this post goes first, and it names no product. When I say I posted it, call mark_original_post_published with the targetId and draftId. The thread stays open for the reply.",
      "   - Fix: ask me what is wrong, in my words, then call correct_reply_draft with the draftId and that reason (rewritten until it passes the checks, two calls at most, capped daily). Show the new draft and ask again. If I would rather change the words myself, use edit_reply_draft.",
      "   - Skip: call dismiss_reply_target, with my reason if I give one. \"Not now\" is snooze_reply_target (7 days unless I say otherwise).",
      "   - No draft yet: call draft_reply right away, without asking (it is included in the plan; when the day's cap is reached it says so, and you tell me), then show the draft. If I give you my own words instead, use write_own_reply.",
      "   Stop when To do is empty or when I say stop.",
      "",
      "3. Post of the day: if get_today's postOfTheDay has drafts, show each one: its kindLabel, its body exactly as it would go out, and what it was made from (sources). Ask me: post it, edit it or skip it. Only on my yes to that exact text, and only when this connection has the Write permission, call post_on_x with postDraftId and confirm true, and give me the link it returns; without Write, point me to Today (/today) to press Post on X. Edit: ask me for my words and call edit_x_post_draft, then show it and ask again. Skip: skip_x_post_draft. If drafts is empty and note is set, say the note in one line. If I ask what was posted before, list_x_post_drafts with status posted. Never post it without my yes.",
      "",
      "4. Also today: for each item of get_today's alsoToday, say what it is in one line and offer the tools in its tools list, the free one first:",
      "   - reply_link: ask me for the link of my reply and save it with set_reply_link; several links at once go to paste_reply_links.",
      "   - fact_stale: read me the sentence. If I say it is still true, call confirm_about_you_fact with the sentence exactly as quoted. If not, ask me what changed, in my words, and call update_about_you_fact with the sentence and those words (one rewrite of About you, capped daily); read me the new sentence it wrote. If it is refused, or I would rather write it myself, save my wording with update_voice_settings. Never confirm a fact I did not confirm.",
      "",
      "5. End with one line: posted today against the goal, and what is left; with nothing left, gtfToday.next.",
    ].join("\n");
  },
};

const weeklyArgs = z.object({
  days: optionalString(Days).transform((value) => (value === "28" ? 28 : 7)),
  topics: optionalString(Topics),
  site: optionalString(Site),
});

export const WEEKLY_REVIEW: PromptDefinition<typeof weeklyArgs> = {
  name: "weekly_review",
  title: "Review my week",
  description:
    "Growth and Content, on Sunday: replies on X, Google (with the searches behind it and the articles GTF improved for them, with their outcomes) and AI answers (per engine, sampled) against the period before, then the next topics to keep or remove.",
  arguments: [
    { name: "days", description: "The period: 7 (default) or 28 days, compared with the same length before.", required: false },
    { name: "topics", description: "How many next topics to go through, 1 to 20 (default 5).", required: false },
    SITE_ARGUMENT,
  ],
  args: weeklyArgs,
  uses: ["whoami", "set_default_site", "get_growth", "get_search_queries", "list_growth_opportunities", "list_ai_answers", "get_content", "delete_keywords", "update_article", "generate_article", "apply_article_revision", "restore_article_version"],
  render({ days, topics, site }, caller) {
    const topicCount = topics ?? 5;
    return [
      `Review my last ${days} days in GetTrafficFast (GTF) with me, against the ${days} days before.`,
      "",
      "Rules for the whole review:",
      ...RULES,
      "- AI answers are sampled: each question asked once per engine per run, not every answer an engine gives. Say so.",
      "- Per engine, always. Never average engines together and never make one score out of them.",
      ...siteLines(site, caller),
      ...(caller.scopes.includes("write")
        ? []
        : ["- This connection can only read. Removing a topic needs the Write permission: say so, and point me to Content (/content)."]),
      "",
      `1. Call get_growth with days ${days}. Summarize in three short blocks:`,
      "   - X: replies posted this period and the one before; views, likes, replies and reposts over the measured ones, with how many were measured, and their change; followers and their change when read. If replies is null, or its status says X is not read, say that and why.",
      "   - Google: impressions, clicks and average position (lower is better; a positive change moved up the page), and the day the data is settled through. If previous is null, say there is no comparison yet. Pages on Google: indexed of checked, never \"not indexed\" for a page not checked.",
      "   - AI answers: one line per engine, cited of readable answers this period and the period before (e.g. \"perplexity: 2 of 9, before 1 of 8\"). With no readable answer, \"not measured\". Unreadable answers are left out, not \"not cited\".",
      "",
      `2. If Search Console is connected, call get_search_queries with days ${days}. Name the searches that bring the most impressions and clicks, each with its position and the page or article it lands on, and one or two searches with many impressions but few clicks or a position past 10 (room to grow). If its state is not ready, say why in its words (not connected, no report yet), never \"no searches\". Google's data: 2 to 3 days late, rare searches not listed.`,
      "",
      "   Then call list_growth_opportunities: say how many articles GTF improved this period (items whose latest change is in the period) and, for each, the search, what changed (its actions) and its line (the outcome after 21 days, or the day it will be measured); how many wait; and, when cadenceDays is above 1, that Autopilot writes one new article every that many days while they wait. GTF does this itself: nothing for me to do, never a title to change by hand. An outcome not measured yet is not a result.",
      "",
      `3. Call list_ai_answers with days ${days}. Quote at most three answers worth seeing: where the site was cited, or where other pages were cited instead (name them). Give the engine, the question and the day.`,
      "",
      `4. Call get_content with topics ${topicCount}. One line per article of the week, its status in the tool's words (a waiting one says why). Then the next topics, in the order Autopilot picks them, each with its source. For each topic ask me: keep or remove. Remove is delete_keywords with its id, only after my yes (it deletes the topic); keep needs nothing. If overlapStatus.groups is above 0, say overlapStatus.summary and the fixes in overlapStatus.recent in one line each: GTF is fixing them, nothing for me to do.`,
      "",
      "5. End with three lines: what grew, what did not, one thing for next week. No causes the numbers do not show.",
    ].join("\n");
  },
};

export const PROMPTS: readonly PromptDefinition[] = [
  DAILY_ROUTINE as unknown as PromptDefinition,
  WEEKLY_REVIEW as unknown as PromptDefinition,
];

/** A prompt as MCP's `prompts/list` describes it. */
export function describePrompt(prompt: PromptDefinition) {
  return {
    name: prompt.name,
    title: prompt.title,
    description: prompt.description,
    arguments: prompt.arguments.map((arg) => ({ name: arg.name, description: arg.description, required: arg.required })),
  };
}

export type PromptRender =
  | { ok: true; description: string; text: string }
  | { ok: false; message: string };

/** `prompts/get`: the prompt's text for these arguments, or why the arguments are refused. */
export function renderPrompt(name: string, rawArgs: Record<string, string> | undefined, caller: PromptCaller): PromptRender {
  const prompt = PROMPTS.find((p) => p.name === name);
  if (!prompt) {
    return { ok: false, message: `There is no prompt named ${name}. prompts/list lists them: ${PROMPTS.map((p) => p.name).join(", ")}.` };
  }
  const parsed = prompt.args.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.map(String).join(".") || "arguments"}: ${issue.message}`).join("; ");
    return { ok: false, message: `${prompt.name}: ${issues}` };
  }
  return { ok: true, description: prompt.description, text: prompt.render(parsed.data, caller) };
}
