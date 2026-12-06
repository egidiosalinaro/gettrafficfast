import { describe, expect, it } from "vitest";
import { styleConstraintsOf, styleForbids, styleProblems } from "@/lib/media/style-constraints";
import { composeImagePrompt } from "@/lib/media/prompt";
import { MediaSettings } from "@/lib/media/settings";

/**
 * A custom style's own words, read in code (2026-12-06): what it forbids is
 * checked on every scene, what it asks for is lifted from the scene check.
 * The styles are fictional.
 */

const MOTIF_STYLE =
  "Calm product art for a fictional parcel app: dark slate backdrop, frosted glass panels, one teal accent with a soft glow. Abstract interface motifs tied to the topic: route cards, flow nodes, small charts. No people, no office stock scenes, no text.";

describe("styleConstraintsOf", () => {
  it("reads each explicit 'no X' as a rule, with its everyday words", () => {
    const constraints = styleConstraintsOf({ style: "custom", styleInstructions: MOTIF_STYLE });
    expect(styleForbids(constraints, "people")).toBe(true);
    expect(styleForbids(constraints, "office scenes")).toBe(true);
    expect(styleForbids(constraints, "stock scenes")).toBe(true);
    // Text is refused for every style by the scene check, not repeated here.
    expect(constraints.forbidden.map((r) => r.label)).not.toContain("text");
  });

  it("refuses the scene the style forbids, and passes one that fits it", () => {
    const constraints = styleConstraintsOf({ style: "custom", styleInstructions: MOTIF_STYLE });
    const stock =
      "A small team of two people reviewing a printed delivery plan at a wooden desk, with a closed laptop beside them";
    expect(styleProblems(stock, constraints).join(" ")).toMatch(/people/);
    expect(styleProblems(stock, constraints).join(" ")).toMatch(/office scenes/);
    expect(styleProblems("A merchant sits by the window", constraints).join(" ")).toMatch(/people/);
    expect(
      styleProblems("Frosted glass route cards linked by flow nodes around a parcel outline", constraints)
    ).toEqual([]);
  });

  it("allows what the style asks for, never legible text", () => {
    const constraints = styleConstraintsOf({ style: "custom", styleInstructions: MOTIF_STYLE });
    expect(constraints.allowed).toEqual(expect.arrayContaining(["abstract", "nodes", "chart", "dashboard", "glowing"]));
    expect(constraints.allowed).not.toContain("text");
  });

  it("matches an unknown 'no X' by its own nouns", () => {
    const constraints = styleConstraintsOf({ style: "custom", styleInstructions: "Ink sketches. Avoid cars or bicycles." });
    expect(styleProblems("A van parked beside two cars", constraints)).toHaveLength(1);
    expect(styleProblems("A bicycle against a wall", constraints)).toHaveLength(1);
    expect(styleProblems("A parcel on a doorstep", constraints)).toEqual([]);
  });

  it("a preset style or a positive-only custom style sets no rule", () => {
    expect(styleConstraintsOf({ style: "illustration", styleInstructions: "No people" }).forbidden).toEqual([]);
    expect(styleConstraintsOf({ style: "custom", styleInstructions: "Watercolour, soft edges" }).forbidden).toEqual([]);
  });
});

describe("composeImagePrompt with a custom style's rules", () => {
  const settings = MediaSettings.parse({ style: "custom", styleInstructions: MOTIF_STYLE, brandPalette: ["#0f766e"] });

  it("repeats the forbidden concepts and does not contradict the motifs the style asks for", () => {
    const prompt = composeImagePrompt("Route cards linked by flow nodes", settings, "digital");
    expect(prompt).toContain(MOTIF_STYLE);
    expect(prompt).toContain("#0f766e");
    expect(prompt).toMatch(/Strictly none of: people, office scenes, stock scenes\./);
    expect(prompt).not.toContain("no user interfaces");
    expect(prompt).toContain("no legible writing");
    expect(prompt).toContain("No text");
  });
});
