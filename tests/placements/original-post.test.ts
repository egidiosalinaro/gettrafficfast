import { describe, expect, it } from "vitest";
import { redditSubmitUrl, splitOriginalPost, subredditName } from "@/lib/placements/original-post";

describe("splitOriginalPost", () => {
  it("reads a title and the text under it", () => {
    expect(splitOriginalPost("How do you get cited?\n\nPut the answer in the first two sentences.")).toEqual({
      title: "How do you get cited?",
      text: "Put the answer in the first two sentences.",
    });
    expect(splitOriginalPost("Title only")).toBeNull();
  });
});

describe("redditSubmitUrl", () => {
  it("opens the subreddit's text form with the title filled in", () => {
    expect(subredditName("r/SEO")).toBe("SEO");
    expect(subredditName("reddit")).toBeNull();
    const url = new URL(redditSubmitUrl("r/SEO", "How do you get a page cited?"));
    expect(url.origin + url.pathname).toBe("https://www.reddit.com/r/SEO/submit");
    expect(url.searchParams.get("type")).toBe("TEXT");
    expect(url.searchParams.get("title")).toBe("How do you get a page cited?");
  });
});
