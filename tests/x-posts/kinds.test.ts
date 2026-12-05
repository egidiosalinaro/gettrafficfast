import { describe, expect, it } from "vitest";
import { X_POST_KINDS, kindOrder, type XPostKind } from "@/lib/x-posts/kinds";

/**
 * The order a day's post takes its kind in (lib/x-posts/kinds.ts):
 * consecutive days differ, a new article goes first unless yesterday was an
 * announcement, a kind with no material passes to the next, and yesterday's
 * kind is the last resort.
 */

const all = new Set<XPostKind>(X_POST_KINDS);
const none = new Set<XPostKind>();

describe("kindOrder", () => {
  it("starts after yesterday's kind and never repeats it while another has material", () => {
    expect(kindOrder({ previous: "fact", usedToday: none, available: new Set<XPostKind>(["fact", "question", "lesson"]) })).toEqual(["question", "lesson", "fact"]);
    expect(kindOrder({ previous: "lesson", usedToday: none, available: new Set<XPostKind>(["fact", "question", "lesson"]) })[0]).toBe("fact");
  });

  it("puts a new article first, unless yesterday announced one", () => {
    expect(kindOrder({ previous: "question", usedToday: none, available: all })[0]).toBe("article");
    expect(kindOrder({ previous: "article", usedToday: none, available: all })[0]).toBe("fact");
  });

  it("falls back to the next kind with material, and to yesterday's as the last resort", () => {
    expect(kindOrder({ previous: "fact", usedToday: none, available: new Set<XPostKind>(["lesson"]) })).toEqual(["lesson"]);
    expect(kindOrder({ previous: "fact", usedToday: none, available: new Set<XPostKind>(["fact"]) })).toEqual(["fact"]);
    expect(kindOrder({ previous: null, usedToday: none, available: none })).toEqual([]);
  });

  it("never gives two drafts of the same day the same kind", () => {
    expect(kindOrder({ previous: null, usedToday: new Set<XPostKind>(["article", "fact"]), available: all })).toEqual(["question", "lesson"]);
  });
});
