import { ImageResponse } from "next/og";

/**
 * The featured image of last resort: the article's title on the site's own
 * colours, drawn in code.
 *
 * Every article is asked for a featured image, and until 2026-12-08 one
 * whose scene was refused twice, or whose render failed, went out with
 * none: a site's article comparing email tools by cost reached its blog
 * with an empty image slot because both scenes the model
 * wrote were the style's motifs alone and the relevance check refused them.
 * The card is the floor under the generated picture. It is on topic by
 * construction (it is the title) and on brand (the business's palette and
 * name), costs no model call and no provider, and its text is set by a
 * font, not guessed by an image model, so the "no text in images" rule of
 * the scene check does not apply to it.
 *
 * Pure helpers first (colours, sizes), tested without rendering; then the
 * renderer, which uses the font `next/og` ships.
 */

/** 16:9 like every article image (IMAGE_ASPECT_RATIO), at the width images are stored. */
export const TITLE_CARD_SIZE = { width: 1600, height: 900 } as const;

/** What `media_assets` records as the source of a card. */
export const TITLE_CARD_PROVIDER = "title-card";
export const TITLE_CARD_MODEL = "title-card-v1";

const MAX_TITLE = 140;

/** The site's own defaults (app/globals.css, light theme) when the business picked no colours. */
const DEFAULT_BACKGROUND = "#fafafa";
const DEFAULT_INK = "#171717";

export interface TitleCardColors {
  background: string;
  panel: string;
  ink: string;
  muted: string;
  accent: string;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function parseHex(hex: string): Rgb | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

function toHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

/** WCAG contrast ratio between two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function saturation(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const max = Math.max(rgb.r, rgb.g, rgb.b);
  const min = Math.min(rgb.r, rgb.g, rgb.b);
  return max === 0 ? 0 : (max - min) / max;
}

function mix(a: string, b: string, weightOfB: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return a;
  const w = Math.min(1, Math.max(0, weightOfB));
  return toHex({ r: x.r + (y.r - x.r) * w, g: x.g + (y.g - x.g) * w, b: x.b + (y.b - x.b) * w });
}

/**
 * The card's colours from the business's palette: the darkest colour is the
 * background, the lightest that reads on it is the title, the most saturated
 * of the rest is the accent. A title that would not read (contrast under
 * 4.5) is set in black or white instead. No palette: the site's defaults.
 */
export function titleCardColors(palette: readonly string[]): TitleCardColors {
  const colours = palette.filter((c) => parseHex(c)).map((c) => c.toLowerCase());
  if (colours.length === 0) {
    return {
      background: DEFAULT_BACKGROUND,
      panel: mix(DEFAULT_BACKGROUND, DEFAULT_INK, 0.04),
      ink: DEFAULT_INK,
      muted: mix(DEFAULT_INK, DEFAULT_BACKGROUND, 0.45),
      accent: DEFAULT_INK,
    };
  }
  const byLuminance = [...colours].sort((a, b) => luminance(a) - luminance(b));
  const background = byLuminance[0];
  const lightest = byLuminance[byLuminance.length - 1];
  const fallbackInk = contrast("#111111", background) >= contrast("#ffffff", background) ? "#111111" : "#ffffff";
  const ink = lightest !== background && contrast(lightest, background) >= 4.5 ? lightest : fallbackInk;
  const rest = colours.filter((c) => c !== background && c !== ink);
  const accent = [...rest].sort((a, b) => saturation(b) - saturation(a))[0] ?? ink;
  return {
    background,
    panel: mix(background, ink, 0.06),
    ink,
    muted: mix(ink, background, 0.4),
    accent,
  };
}

/** The title as the card shows it: one line of whitespace, cut past what the smallest size can hold. */
export function titleCardText(title: string): string {
  const clean = title.replace(/\s+/g, " ").trim();
  return clean.length > MAX_TITLE ? `${clean.slice(0, MAX_TITLE - 1).trimEnd()}…` : clean;
}

/** A long title is set smaller rather than cut: the title is the whole card. */
export function titleCardFontSize(title: string): number {
  const length = title.length;
  if (length <= 40) return 104;
  if (length <= 70) return 88;
  if (length <= 110) return 72;
  return 60;
}

export interface TitleCardInput {
  title: string;
  /** The business's name, top left. */
  siteName: string;
  /** The site's host, bottom right; omitted when unknown. */
  host?: string | null;
  palette: readonly string[];
}

export interface TitleCard {
  bytes: Uint8Array;
  mimeType: "image/png";
  width: number;
  height: number;
}

/** Draws the card. Throws only when the renderer itself fails. */
export async function renderTitleCard(input: TitleCardInput): Promise<TitleCard> {
  const colors = titleCardColors(input.palette);
  const title = titleCardText(input.title);
  const response = new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: colors.background,
          color: colors.ink,
          padding: "96px 112px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          <div
            style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: colors.accent, marginRight: 20 }}
          />
          <div style={{ display: "flex", fontSize: 40, fontWeight: 700, color: colors.ink }}>{input.siteName}</div>
        </div>

        <div
          style={{
            display: "flex",
            padding: "56px 64px",
            borderRadius: 32,
            backgroundColor: colors.panel,
            border: `2px solid ${colors.accent}`,
          }}
        >
          <div
            style={{
              display: "flex",
              fontSize: titleCardFontSize(title),
              fontWeight: 700,
              lineHeight: 1.12,
              letterSpacing: "-0.02em",
              color: colors.ink,
            }}
          >
            {title}
          </div>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ width: 200, height: 10, borderRadius: 5, backgroundColor: colors.accent }} />
          <div style={{ display: "flex", fontSize: 32, color: colors.muted }}>{input.host ?? ""}</div>
        </div>
      </div>
    ),
    { width: TITLE_CARD_SIZE.width, height: TITLE_CARD_SIZE.height }
  );
  const buffer = await response.arrayBuffer();
  return {
    bytes: new Uint8Array(buffer),
    mimeType: "image/png",
    width: TITLE_CARD_SIZE.width,
    height: TITLE_CARD_SIZE.height,
  };
}
