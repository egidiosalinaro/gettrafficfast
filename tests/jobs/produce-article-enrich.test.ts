import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { JobRow } from "@/lib/jobs/types";
import { produceArticleWorkflow } from "@/lib/jobs/workflows/produce-article";
import { readSkipNotes } from "@/lib/media/skips";
import { setImageProvider } from "@/lib/providers/images/registry";
import { ImageProvider, ImageProviderError, ImageRequest } from "@/lib/providers/images/types";
import { setLlmProvider } from "@/lib/providers/llm/registry";
import type { LLMProvider, LlmStructuredResult, LlmTextResult } from "@/lib/providers/llm/types";
import { setVideoProvider } from "@/lib/providers/video/registry";
import { FakeSupabase } from "../support/fake-supabase";

/**
 * The enrich step when media cannot be produced. In production 16 articles
 * were published with no image because the image account could not pay, and
 * nothing said so. What is pinned here: the article is still written, the
 * reason is on its document for the owner and on the step output for the
 * operator, the operator is told once, and after a billing refusal the next
 * article does not call the provider (or pay for a brief) for an hour.
 */

const sentry = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("@sentry/nextjs", () => ({
  captureMessage: (message: string) => {
    sentry.messages.push(message);
  },
  captureException: () => {},
}));

const emails = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string }> }));
vi.mock("@/lib/notifications/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications/email")>()),
  operatorEmailAddress: () => "operator@example.test",
  sendNotificationEmail: async (input: { to: string; subject: string }) => {
    emails.sent.push(input);
    return true;
  },
}));

const usage = { model: "stub", inputTokens: 50, outputTokens: 100, costUsd: 0.001 };

const HERO = {
  scene: "A baker sliding a tray of loaves into a stone oven in a small bakery at dawn",
  alt: "A baker sliding loaves into a stone oven",
  caption: null,
};
const INLINE = {
  scene: "Hands shaping a round of dough on a floured wooden counter",
  alt: "Hands shaping dough on a floured counter",
  caption: null,
  headingId: "one",
};

function llm(plan: unknown): { provider: LLMProvider; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
      name: "stub",
      async generateText(): Promise<LlmTextResult> {
        return { text: "", usage };
      },
      async generateStructured<T>(_prompt: string, schema: z.ZodType<T>): Promise<LlmStructuredResult<T>> {
        calls += 1;
        return { value: schema.parse(plan), usage, raw: "" };
      },
    },
  };
}

async function picture(): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 1920, height: 1080, channels: 3, background: "#884422" } }).jpeg().toBuffer()
  );
}

function imageProvider(generate: (request: ImageRequest, call: number) => Promise<Uint8Array>) {
  const requests: ImageRequest[] = [];
  const provider: ImageProvider = {
    name: "imagen",
    async generate(request) {
      requests.push(request);
      const bytes = await generate(request, requests.length);
      return { bytes, mimeType: "image/jpeg", provider: "imagen", model: "some-image-model", costUsd: 0.039 };
    },
  };
  return { provider, requests };
}

const refuse402 = async (): Promise<Uint8Array> => {
  throw new ImageProviderError(
    'Image generation failed — some-image-model (402): {"error":{"message":"Your prepayment credits are depleted."}}',
    "imagen",
    undefined,
    { status: 402 }
  );
};

const BODY =
  '<p>Intro.</p><h2 id="one">Shaping</h2><p>Shape the dough by hand.</p>' +
  '<h2 id="two">Baking</h2><p>Bake it hot.</p>' +
  '<h2 id="three">Cooling</h2><p>Let it rest.</p><h2 id="four">Storing</h2><p>Keep it dry.</p>';

function canonical(articleId: string) {
  return {
    schemaVersion: 1,
    articleId,
    title: "How to bake sourdough",
    bodyHtml: BODY,
    headings: ["one", "two", "three", "four"].map((id) => ({ level: 2, id, text: id })),
    excerpt: "Intro.",
    metaDescription: "Intro.",
    wordCount: 20,
    slug: "how-to-bake-sourdough",
    keyword: "sourdough",
    language: "en",
    scheduledDate: null,
  };
}

function article(id: string) {
  return {
    id,
    user_id: "user-1",
    business_id: "biz-1",
    keyword_id: "kw-1",
    scheduled_date: "2026-11-10",
    status: "generating",
    keywords: { keyword: "sourdough" },
    canonical: canonical(id),
  };
}

function job(articleId: string): JobRow {
  return {
    id: `job-${articleId}`,
    user_id: "user-1",
    article_id: articleId,
    type: "produce-article",
    input: { articleId },
    status: "running",
    current_step: "enrich",
    attempts: 1,
    max_attempts: 3,
    last_error: null,
  };
}

const enrich = produceArticleWorkflow.steps.find((step) => step.name === "enrich")!;

/** A site whose owner chose how its images look: images are rendered. */
const CHOSEN = { style: "photographic", styleChosen: true, styleChosenAt: "2026-11-24T09:00:00.000Z" };

describe("produce-article enrich", () => {
  let db: FakeSupabase;
  let uploads: string[];

  function seed(mediaSettings: Record<string, unknown>) {
    uploads = [];
    db = new FakeSupabase({
      articles: [article("article-1"), article("article-2")],
      businesses: [
        {
          id: "biz-1",
          name: "Crumb",
          niche: "Bakery",
          description: "A neighbourhood sourdough bakery",
          website_url: "https://crumb.example",
          content_language: "en",
          media_settings: mediaSettings,
        },
      ],
      media_assets: [],
      provider_pauses: [],
      operator_alerts: [],
    });
    (db as unknown as { storage: unknown }).storage = {
      from: () => ({
        upload: async (path: string) => {
          uploads.push(path);
          return { error: null };
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://storage.example.com/${path}` } }),
      }),
    };
  }

  const run = (articleId: string) =>
    enrich.run({
      job: job(articleId),
      supabase: db as unknown as SupabaseClient,
      input: { articleId },
      outputs: {},
    }) as Promise<Record<string, unknown>>;

  const stored = (articleId: string) =>
    db.tables.articles.find((a) => a.id === articleId)!.canonical as {
      bodyHtml: string;
      media?: { hero: Record<string, unknown> | null; images: unknown[]; videos: unknown[] };
    };

  beforeEach(() => {
    sentry.messages.length = 0;
    emails.sent.length = 0;
    setVideoProvider(null);
    // The deployment has opted in to images (lib/providers/images/registry.ts).
    vi.stubEnv("IMAGES_ENABLED", "1");
  });

  afterEach(() => {
    setLlmProvider(null);
    setImageProvider("imagen", null);
    setVideoProvider(undefined);
    vi.unstubAllEnvs();
  });

  it("renders the hero only by default, as WebP with its size in the markup data", async () => {
    seed({ ...CHOSEN, videosEnabled: false });
    // The model offers an in-article image anyway; the default cap is zero.
    const model = llm({ subject: "physical", hero: HERO, inline: [INLINE] });
    setLlmProvider(model.provider);
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);

    const output = await run("article-1");

    expect(images.requests).toHaveLength(1);
    expect(output).toMatchObject({ hero: true, inline: 0, videos: 0, skips: [] });
    expect(uploads).toEqual(["user-1/article-1/hero.webp"]);

    const doc = stored("article-1");
    expect(doc.media?.hero).toMatchObject({
      url: "https://storage.example.com/user-1/article-1/hero.webp",
      alt: HERO.alt,
      width: 1600,
      height: 900,
    });
    expect(doc.media?.images).toEqual([]);
    expect(doc.bodyHtml).not.toContain("<figure");
    expect(readSkipNotes(doc)).toEqual([]);
    expect(db.tables.media_assets[0]).toMatchObject({ kind: "hero", width: 1600, height: 900 });
    // A physical business set to photography gets a photograph.
    expect(images.requests[0].prompt).toContain("Realistic professional photograph");
  });

  it("renders in-article images when the business set a cap, with width and height on the figure", async () => {
    seed({ ...CHOSEN, videosEnabled: false, inlineImagesPerArticle: 2 });
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [INLINE] }).provider);
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);

    const output = await run("article-1");

    expect(output).toMatchObject({ hero: true, inline: 1 });
    expect(uploads).toEqual(["user-1/article-1/hero.webp", "user-1/article-1/inline-0.webp"]);
    expect(stored("article-1").bodyHtml).toContain(
      '<figure><img src="https://storage.example.com/user-1/article-1/inline-0.webp" alt="Hands shaping dough on a floured counter" width="1600" height="900" loading="lazy"'
    );
  });

  it("gives a business with nothing physical an editorial illustration, not a photograph", async () => {
    seed({ ...CHOSEN, videosEnabled: false, style: "photographic" });
    setLlmProvider(llm({ subject: "digital", hero: HERO, inline: [] }).provider);
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);

    await run("article-1");

    expect(images.requests[0].prompt).toContain("Clean editorial illustration");
    expect(images.requests[0].prompt).not.toContain("Realistic professional photograph");
  });

  it("on a billing refusal: the article keeps going, the owner and the operator are told, images pause", async () => {
    seed({ ...CHOSEN, videosEnabled: false, inlineImagesPerArticle: 2 });
    const model = llm({ subject: "physical", hero: HERO, inline: [INLINE] });
    setLlmProvider(model.provider);
    const images = imageProvider(refuse402);
    setImageProvider("imagen", images.provider);

    // It does not throw: media never fails an article.
    const output = await run("article-1");

    // One refused call, not one per planned image.
    expect(images.requests).toHaveLength(1);
    // The featured image is the title card, drawn without the provider.
    expect(output).toMatchObject({ hero: true, inline: 0 });
    expect(db.tables.media_assets).toEqual([
      expect.objectContaining({ kind: "hero", provider: "title-card", width: 1600, height: 900 }),
    ]);
    expect(output.skips).toEqual([
      expect.objectContaining({ media: "images", reason: "billing", count: 2 }),
    ]);
    expect(JSON.stringify(output.skips)).toContain("prepayment credits are depleted");

    // The owner's note is on the document the calendar already loads, in our words.
    const notes = readSkipNotes(stored("article-1"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ media: "images", reason: "billing", count: 2 });
    expect(notes[0].message).toContain("Images were not generated");
    expect(JSON.stringify(stored("article-1").media)).not.toContain("prepayment");

    // The operator hears once.
    expect(sentry.messages).toEqual(["Image generation refused: the image account cannot pay"]);
    expect(emails.sent).toHaveLength(1);

    // The pause: the next article pays for no brief and makes no call.
    expect(db.tables.provider_pauses).toHaveLength(1);
    expect(db.tables.provider_pauses[0].kind).toBe("image");
    const briefsBefore = model.calls();

    const second = await run("article-2");

    expect(images.requests).toHaveLength(1);
    expect(model.calls()).toBe(briefsBefore);
    expect(second.skips).toEqual([expect.objectContaining({ media: "images", reason: "paused" })]);
    expect(readSkipNotes(stored("article-2"))[0].message).toContain("on hold for up to an hour");
    // Still one alert: the pause is the refusal's consequence, not a new fault.
    expect(sentry.messages).toHaveLength(1);
    expect(emails.sent).toHaveLength(1);
  });

  it("keeps the images that rendered when a later one fails for another reason", async () => {
    seed({ ...CHOSEN, videosEnabled: false, inlineImagesPerArticle: 2 });
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [INLINE] }).provider);
    const images = imageProvider(async (_request, call) => {
      if (call === 2) throw new ImageProviderError("some-image-model returned no image: safety", "imagen");
      return picture();
    });
    setImageProvider("imagen", images.provider);

    const output = await run("article-1");

    expect(output).toMatchObject({ hero: true, inline: 0 });
    expect(output.skips).toEqual([expect.objectContaining({ media: "images", reason: "provider_error", count: 1 })]);
    expect(db.tables.provider_pauses).toHaveLength(0);
    expect(stored("article-1").media?.hero).not.toBeNull();
    expect(readSkipNotes(stored("article-1"))[0].reason).toBe("provider_error");
  });

  it("does not render a hero scene the check refused twice: the title card stands in, and the operator hears", async () => {
    // A look that forbids the desk scene and every word of the title, so
    // neither fallback is left to render.
    seed({
      ...CHOSEN,
      style: "custom",
      styleInstructions: "Bright flat colours. No people, no office scenes, no sourdough, no bake.",
      videosEnabled: false,
    });
    setLlmProvider(
      llm({
        subject: "digital",
        hero: {
          scene: "A futuristic, holographic sourdough loaf projected from a stylized, glowing AI brain",
          alt: "Abstract representation of scheduling",
          caption: null,
        },
        inline: [],
      }).provider
    );
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);

    const output = await run("article-1");

    // Nothing was paid to an image provider for it.
    expect(images.requests).toHaveLength(0);
    expect(output.skips).toEqual([expect.objectContaining({ media: "images", reason: "hero_rejected" })]);
    expect(readSkipNotes(stored("article-1"))[0].message).toContain("title card");
    // The article is never shipped without a featured image.
    expect(output.hero).toBe(true);
    expect(stored("article-1").media?.hero).toMatchObject({
      url: "https://storage.example.com/user-1/article-1/hero.webp",
      alt: "How to bake sourdough",
    });
    expect(db.tables.media_assets[0]).toMatchObject({ provider: "title-card", prompt: "title card: How to bake sourdough" });
    // Every article is asked for a featured image: losing the picture is the operator's to know.
    expect(sentry.messages).toEqual(["Featured image fell back to the title card: no scene fit both the article and the image style"]);
  });

  it("leaves out an in-article scene refused twice without telling the operator", async () => {
    seed({ ...CHOSEN, videosEnabled: false, inlineImagesPerArticle: 2 });
    setLlmProvider(
      llm({
        subject: "physical",
        hero: HERO,
        inline: [{ ...INLINE, scene: "A glowing holographic dough ball floating above the counter" }],
      }).provider
    );
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);

    const output = await run("article-1");

    expect(images.requests).toHaveLength(1);
    expect(output).toMatchObject({ hero: true, inline: 0 });
    expect(output.skips).toEqual([expect.objectContaining({ media: "images", reason: "brief_rejected" })]);
    expect(db.tables.media_assets[0]).toMatchObject({ provider: "imagen" });
    expect(sentry.messages).toHaveLength(0);
  });

  it("gives a custom style whose motif scenes stay off-topic a picture of its own motifs on the article's words (2026-12-15)", async () => {
    // The production case, fictional: the style forbids people and offices, so
    // the desk scene is not allowed, and both scenes were the style's motifs alone.
    seed({
      ...CHOSEN,
      style: "custom",
      styleInstructions:
        "Dark backdrop, frosted glass panels, one bright accent. Abstract interface motifs: cards, flow nodes. No people, no office stock scenes, no text.",
      brandPalette: ["#3355ee", "#0a0c10", "#eef1f4"],
      videosEnabled: false,
    });
    const model = llm({
      subject: "digital",
      hero: {
        scene: "Stacked frosted glass panels on a dark backdrop lit by a single accent light along the top edge",
        alt: "Frosted glass panels on a dark backdrop",
        caption: null,
      },
      inline: [],
    });
    setLlmProvider(model.provider);
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);

    const output = await run("article-1");

    // Until 2026-12-15 this was the title card and an operator alert; now
    // the style's own fallback is rendered, and nobody is alerted.
    expect(model.calls()).toBe(2);
    expect(images.requests).toHaveLength(1);
    expect(output.hero).toBe(true);
    expect(output.skips).toEqual([]);
    expect(db.tables.media_assets[0]).toMatchObject({ kind: "hero" });
    expect(db.tables.media_assets[0].provider).not.toBe("title-card");
    expect(sentry.messages).toEqual([]);
  });

  it("draws no title card when the platform has no image provider", async () => {
    seed({ ...CHOSEN, videosEnabled: false });
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [] }).provider);
    setImageProvider("imagen", null);
    vi.stubEnv("IMAGES_ENABLED", "false");

    const output = await run("article-1");

    expect(output.hero).toBe(false);
    expect(output.skips).toEqual([expect.objectContaining({ media: "images", reason: "not_configured" })]);
    expect(uploads).toEqual([]);
  });

  it("keeps the hero a document already has instead of drawing a card over it", async () => {
    seed({ ...CHOSEN, videosEnabled: false });
    const existing = { url: "https://storage.example.com/user-1/article-1/hero.webp", alt: "A loaf", caption: null, slot: null };
    const row = db.tables.articles.find((a) => a.id === "article-1")!;
    row.canonical = { ...(row.canonical as object), media: { hero: existing, images: [], videos: [] } };
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [] }).provider);
    setImageProvider("imagen", imageProvider(refuse402).provider);

    await run("article-1");

    expect(uploads).toEqual([]);
    expect(stored("article-1").media?.hero).toMatchObject({ alt: "A loaf" });
  });

  it("searches videos by the article's title, fifteen at a time (2026-12-15)", async () => {
    seed({ ...CHOSEN, videosEnabled: true });
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [] }).provider);
    setImageProvider("imagen", imageProvider(() => picture()).provider);
    const requests: Array<{ query: string; maxResults?: number }> = [];
    setVideoProvider({
      name: "youtube",
      async search(request) {
        requests.push(request);
        return [];
      },
    });

    await run("article-1");

    expect(requests[0]).toEqual(expect.objectContaining({ query: "How to bake sourdough", maxResults: 15 }));
  });

  it("searches the title, the keyword, then the sections, at most four times (2026-12-17)", async () => {
    seed({ ...CHOSEN, videosEnabled: true });
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [] }).provider);
    setImageProvider("imagen", imageProvider(() => picture()).provider);
    const queries: string[] = [];
    setVideoProvider({
      name: "youtube",
      async search(request) {
        queries.push(request.query);
        return [];
      },
    });

    const output = (await run("article-1")) as unknown as { notes?: string[] };

    expect(queries).toEqual(["How to bake sourdough", "sourdough", "one", "two"]);
    expect(output.notes).toContain("video: the search found no candidates for the title, the keyword or the sections");
  });

  const CANDIDATE = {
    provider: "youtube",
    videoId: "abcdefghijk",
    url: "https://www.youtube.com/watch?v=abcdefghijk",
    embedUrl: "https://www.youtube-nocookie.com/embed/abcdefghijk",
    title: "Shaping a sourdough loaf",
    channel: "Home Baker",
    description: "Step by step",
    thumbnailUrl: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
    publishedAt: "2025-01-01T00:00:00Z",
  };

  it("never embeds a video the judge says shows a competitor's product, whoever made it (2026-12-17)", async () => {
    seed({ ...CHOSEN, videosEnabled: true });
    setLlmProvider(
      llm({
        subject: "physical",
        hero: HERO,
        inline: [],
        selections: [
          { videoId: CANDIDATE.videoId, headingId: "one", reason: "Shows the shaping step", confidence: 0.9, product: "RivalBake", rival: true },
        ],
      }).provider
    );
    setImageProvider("imagen", imageProvider(() => picture()).provider);
    setVideoProvider({ name: "youtube", search: async () => [CANDIDATE] });

    const output = (await run("article-1")) as unknown as { videos: number; notes?: string[] };

    expect(output.videos).toBe(0);
    expect(stored("article-1").media?.videos).toEqual([]);
    expect(output.notes).toContain(`video ${CANDIDATE.videoId} refused: it shows a competitor's product (RivalBake)`);
    expect(output.notes).toContain("video: none of 1 candidates from 4 searches fit the article without a competitor");
  });

  it("goes on searching until a video passes, then stops (2026-12-17)", async () => {
    seed({ ...CHOSEN, videosEnabled: true });
    setLlmProvider(
      llm({
        subject: "physical",
        hero: HERO,
        inline: [],
        selections: [
          { videoId: CANDIDATE.videoId, headingId: "two", reason: "Shows the shaping step", confidence: 0.8, product: "", rival: false },
        ],
      }).provider
    );
    setImageProvider("imagen", imageProvider(() => picture()).provider);
    const queries: string[] = [];
    setVideoProvider({
      name: "youtube",
      async search(request) {
        queries.push(request.query);
        return request.query === "sourdough" ? [CANDIDATE] : [];
      },
    });

    const output = (await run("article-1")) as unknown as { videos: number };

    expect(queries).toEqual(["How to bake sourdough", "sourdough"]);
    expect(output.videos).toBe(1);
    expect(stored("article-1").media?.videos).toEqual([expect.objectContaining({ videoId: CANDIDATE.videoId, slot: "two" })]);
  });

  it("says videos were skipped because no provider is configured, once to the operator", async () => {
    seed({ ...CHOSEN, videosEnabled: true });
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [] }).provider);
    setImageProvider("imagen", imageProvider(() => picture()).provider);

    const first = await run("article-1");
    const second = await run("article-2");

    for (const output of [first, second]) {
      expect(output.skips).toEqual([expect.objectContaining({ media: "videos", reason: "not_configured" })]);
    }
    expect(readSkipNotes(stored("article-1"))[0]).toMatchObject({ media: "videos", reason: "not_configured" });
    expect(stored("article-1").media).toMatchObject({ images: [], videos: [] });
    expect(sentry.messages).toEqual(["Video search is not configured, and businesses have videos turned on"]);
    expect(emails.sent).toHaveLength(1);
  });

  it("writes the article without images while no image style is chosen, and says so on it", async () => {
    seed({ videosEnabled: false });
    const model = llm({ subject: "physical", hero: HERO, inline: [] });
    setLlmProvider(model.provider);
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);

    const output = await run("article-1");

    // Nothing briefed, nothing rendered, nothing paid.
    expect(model.calls()).toBe(0);
    expect(images.requests).toHaveLength(0);
    expect(uploads).toEqual([]);
    expect(output).toMatchObject({ hero: false, inline: 0, videos: 0 });
    expect(output.skips).toEqual([
      expect.objectContaining({ media: "images", reason: "no_style", detail: "no image style chosen yet" }),
    ]);
    const notes = readSkipNotes(stored("article-1"));
    expect(notes).toEqual([expect.objectContaining({ media: "images", reason: "no_style", count: 1 })]);
    expect(notes[0].message).toContain("no image style chosen yet");
    expect(stored("article-1").media).toMatchObject({ hero: null, images: [] });
    // The person's to do, not the operator's.
    expect(sentry.messages).toHaveLength(0);
    expect(emails.sent).toHaveLength(0);
  });

  it("ignores an old images switch: a stored imagesEnabled false with a chosen style still renders", async () => {
    seed({ ...CHOSEN, imagesEnabled: false, videosEnabled: false });
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [] }).provider);
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);
    const out = await run("article-1");
    expect(out.hero).toBe(true);
    expect(images.requests).toHaveLength(1);
  });

  it("renders for a site whose look was configured before the choice was recorded", async () => {
    seed({ imagesEnabled: true, style: "photographic", brandPalette: ["#2a6f97"], videosEnabled: false });
    setLlmProvider(llm({ subject: "physical", hero: HERO, inline: [] }).provider);
    const images = imageProvider(() => picture());
    setImageProvider("imagen", images.provider);
    expect((await run("article-1")).hero).toBe(true);
  });
});
