import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saveVoiceSettings } from "@/lib/business/save-settings";
import { DEFAULT_VOICE_SETTINGS, type VoiceSettings } from "@/lib/voice/settings";
import { confirmWritten, factAnchor, factKey, factRange, staleFacts } from "@/lib/voice/staleness";
import { factEditHref, factItems } from "@/lib/today/also-today";
import { renderToStaticMarkup } from "react-dom/server";
import { AboutYouField, focusFact, type FactField } from "@/components/settings/voice-settings-form";

const NOW = new Date("2026-11-30T10:00:00Z");
const OLD = "Since late September a small team writes and publishes the Lumen Bakery blog.";
const EDITED = "Since late September a small team writes and publishes the Lumen Bakery blog, twice a week.";
const OTHER = "Left Lisbon on Oct 27 2026, working from Hanoi.";

/** Just enough of the client for one select and one update of `businesses`. */
function fakeClient(stored: Partial<VoiceSettings>) {
  const writes: Array<Record<string, unknown>> = [];
  const chain = (result: unknown) => {
    const link = { eq: () => link, maybeSingle: async () => result, then: (resolve: (v: unknown) => void) => resolve(result) };
    return link;
  };
  const supabase = {
    from: () => ({
      select: () => chain({ data: { id: "b1", voice_settings: { ...DEFAULT_VOICE_SETTINGS, ...stored } } }),
      update: (row: Record<string, unknown>) => {
        writes.push(row);
        return chain({ error: null });
      },
    }),
  } as unknown as SupabaseClient;
  return { supabase, writes };
}

describe("a fact edited in Settings is not asked about again", () => {
  it("confirms today each dated sentence that was not there word for word, and leaves the rest as they were", () => {
    const confirmed = confirmWritten(`${OLD} ${OTHER}`, `${EDITED} ${OTHER}`, { [factKey(OTHER)]: "2026-11-02" }, NOW);
    expect(confirmed).toEqual({ [factKey(EDITED)]: "2026-11-30", [factKey(OTHER)]: "2026-11-02" });
    // Untouched text confirms nothing; an undated new sentence is never asked about, so it is not stored.
    expect(confirmWritten(OLD, OLD, {}, NOW)).toEqual({});
    expect(confirmWritten(OLD, `${OLD} I bake on weekends.`, {}, NOW)).toEqual({});
  });

  it("removes Today's card for the fact once Settings saves the edit", async () => {
    expect(staleFacts(OLD, NOW)).toHaveLength(1);
    const { supabase, writes } = fakeClient({ aboutYou: OLD });
    const saved = await saveVoiceSettings({
      supabase,
      userId: "u1",
      businessId: "b1",
      settings: { ...DEFAULT_VOICE_SETTINGS, aboutYou: EDITED },
      now: NOW,
    });
    expect(saved.ok).toBe(true);
    const stored = writes[0]?.voice_settings as VoiceSettings;
    expect(stored.confirmedFacts).toEqual({ [factKey(EDITED)]: "2026-11-30" });
    expect(staleFacts(stored.aboutYou, NOW, { confirmations: stored.confirmedFacts })).toEqual([]);
    // The words stay exactly as written.
    expect(stored.aboutYou).toBe(EDITED);
  });

  it("keeps asking when the save left the fact as it was", async () => {
    const { supabase, writes } = fakeClient({ aboutYou: OLD });
    await saveVoiceSettings({ supabase, userId: "u1", businessId: "b1", settings: { ...DEFAULT_VOICE_SETTINGS, aboutYou: OLD }, now: NOW });
    const stored = writes[0]?.voice_settings as VoiceSettings;
    expect(staleFacts(stored.aboutYou, NOW, { confirmations: stored.confirmedFacts })).toHaveLength(1);
  });
});

describe("Update it opens Settings at that fact", () => {
  const aboutYou = `I bake sourdough. ${OTHER} 40 orders a week since September 2026.`;

  it("links each card to its own fact by a stable anchor", () => {
    const [card] = factItems(staleFacts(aboutYou, NOW).filter((fact) => fact.sentence === OTHER));
    expect(card?.href).toBe(`/settings/voice?fact=${factAnchor(OTHER)}`);
    expect(card?.href).toBe(factEditHref(OTHER));
    expect(card?.id).toBe(`fact:${factAnchor(OTHER)}`);
    expect(factAnchor(OTHER)).not.toBe(factAnchor(OLD));
  });

  it("finds the sentence in About you, and nothing once it has been edited away", () => {
    const range = factRange(aboutYou, factAnchor(OTHER));
    expect(range && aboutYou.slice(range.start, range.end)).toBe(OTHER);
    expect(factRange(aboutYou.replace("Hanoi", "Da Nang"), factAnchor(OTHER))).toBeNull();
  });

  it("scrolls the box into view, focuses it and selects the fact, scrolled inside a long box", () => {
    const calls: string[] = [];
    const long = `${"I bake sourdough. ".repeat(80)}${OTHER}`;
    const field: FactField = {
      scrollHeight: 2000,
      clientHeight: 200,
      scrollTop: 0,
      scrollIntoView: () => calls.push("scrollIntoView"),
      focus: () => calls.push("focus"),
      setSelectionRange: (start: number, end: number) => calls.push(`select:${long.slice(start, end)}`),
    };
    expect(focusFact(field, long, factAnchor(OTHER))).toBe(true);
    expect(calls).toEqual(["scrollIntoView", "focus", `select:${OTHER}`]);
    expect(field.scrollTop).toBeGreaterThan(1000);

    const gone: string[] = [];
    const stillThere = { ...field, scrollIntoView: () => gone.push("scrollIntoView"), focus: () => gone.push("focus"), setSelectionRange: () => gone.push("select") };
    expect(focusFact(stillThere, "I bake sourdough.", factAnchor(OTHER))).toBe(false);
    expect(gone).toEqual(["scrollIntoView", "focus"]);
  });

  it("marks the box visibly while it holds the fact from Today, and not otherwise", () => {
    const marked = renderToStaticMarkup(<AboutYouField value={aboutYou} onChange={() => {}} now={NOW} highlighted />);
    expect(marked).toContain("data-highlighted=\"true\"");
    expect(marked).toContain("ring-primary");
    expect(marked).toContain("The fact from Today is selected below");
    expect(marked).toContain('aria-describedby="voice-about-you-from-today voice-about-you-hint"');
    const plain = renderToStaticMarkup(<AboutYouField value={aboutYou} onChange={() => {}} now={NOW} />);
    expect(plain).not.toContain("data-highlighted");
    expect(plain).not.toContain("ring-primary");
  });
});
