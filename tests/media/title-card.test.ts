import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  TITLE_CARD_SIZE,
  contrast,
  renderTitleCard,
  titleCardColors,
  titleCardFontSize,
  titleCardText,
} from "@/lib/media/title-card";

/**
 * The featured image of last resort (2026-12-08): the article's title on the
 * business's own colours, drawn in code. On brand means the palette is
 * used and the title still reads; on topic means it is the title.
 */

describe("title card colours", () => {
  it("sets the title in the palette's lightest colour on its darkest, with the most saturated as the accent", () => {
    const colors = titleCardColors(["#3355ee", "#0a0c10", "#1a222c", "#eef1f4", "#8aa4f0"]);
    expect(colors.background).toBe("#0a0c10");
    expect(colors.ink).toBe("#eef1f4");
    expect(colors.accent).toBe("#3355ee");
    expect(contrast(colors.ink, colors.background)).toBeGreaterThan(4.5);
  });

  it("falls back to black or white when no palette colour reads on the background", () => {
    // Two light greys: neither reads on the other.
    const colors = titleCardColors(["#999999", "#a8a8a8"]);
    expect(colors.background).toBe("#999999");
    expect(colors.ink).toBe("#111111");
    expect(contrast(colors.ink, colors.background)).toBeGreaterThanOrEqual(4.5);
  });

  it("uses the site's defaults with no palette, and ignores what is not a colour", () => {
    expect(titleCardColors([])).toMatchObject({ background: "#fafafa", ink: "#171717" });
    expect(titleCardColors(["not-a-colour"])).toMatchObject({ background: "#fafafa" });
  });
});

describe("title card text", () => {
  it("keeps a title whole and sets a long one smaller", () => {
    expect(titleCardText("  Parcelo   Alternatives\nCompared ")).toBe("Parcelo Alternatives Compared");
    expect(titleCardFontSize("Short title")).toBeGreaterThan(titleCardFontSize("x".repeat(120)));
  });

  it("cuts only past what the smallest size can hold", () => {
    const long = "word ".repeat(60);
    expect(titleCardText(long).length).toBeLessThanOrEqual(140);
    expect(titleCardText(long).endsWith("…")).toBe(true);
  });
});

describe("renderTitleCard", () => {
  it("draws a 16:9 PNG in the palette's colours", async () => {
    const card = await renderTitleCard({
      title: "Parcelo Alternatives Compared by Cost",
      siteName: "Parcelo Rivals",
      host: "rivals.example",
      palette: ["#3355ee", "#0a0c10", "#eef1f4"],
    });
    expect(card.mimeType).toBe("image/png");
    const meta = await sharp(card.bytes).metadata();
    expect(meta).toMatchObject({ format: "png", width: TITLE_CARD_SIZE.width, height: TITLE_CARD_SIZE.height });
    // The corner is the background colour.
    const { data } = await sharp(card.bytes).extract({ left: 4, top: 4, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    expect([data[0], data[1], data[2]]).toEqual([0x0a, 0x0c, 0x10]);
  });
});
