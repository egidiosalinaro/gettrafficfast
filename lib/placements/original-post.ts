/**
 * An original Reddit post, as distinct from a reply.
 *
 * Reddit removes replies from profiles that have not published. The post is
 * still about the thread discovery found — that community is where answer
 * engines already read — but it is a new text submission, not a comment.
 * The stored body is the title, a blank line, then the text, so the gate,
 * the editor and the submit page share one string.
 *
 * Nothing here posts. The URL only opens Reddit's own submit form.
 */

const SUBREDDIT = /^[A-Za-z0-9_]{2,21}$/;

/** Title on the first line, the post after it. Null when that shape is missing. */
export function splitOriginalPost(body: string): { title: string; text: string } | null {
  const match = body.trim().match(/^([^\n]+)\n+([\s\S]+)$/);
  if (!match) return null;
  const title = match[1].trim();
  const text = match[2].trim();
  if (!title || !text) return null;
  return { title, text };
}

/** `r/SEO`, `SEO` or a URL-ish community, reduced to the subreddit name. */
export function subredditName(community: string | null | undefined): string | null {
  const raw = (community ?? "").trim().replace(/^\/?r\//i, "").split("/")[0] ?? "";
  if (!SUBREDDIT.test(raw) || raw.toLowerCase() === "reddit") return null;
  return raw;
}

/**
 * Reddit's text-post form, with the title filled in.
 * A community that is not a subreddit name opens the generic form: guessing
 * a subreddit would send the person to the wrong one.
 */
export function redditSubmitUrl(community: string | null | undefined, title: string): string {
  const sub = subredditName(community);
  const params = new URLSearchParams({ type: "TEXT" });
  const trimmed = title.trim().slice(0, 300);
  if (trimmed) params.set("title", trimmed);
  const base = sub ? `https://www.reddit.com/r/${sub}/submit` : "https://www.reddit.com/submit";
  return `${base}?${params.toString()}`;
}
