import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultImageProvider, getImageProvider, imagesEnabled, setImageProvider } from "@/lib/providers/images/registry";
import { imageFailureKind } from "@/lib/providers/images/types";

/**
 * Images are on when the provider's key is set, like every provider
 * (lib/providers/switch.ts). IMAGES_ENABLED=false is the deployment's kill
 * switch; a missing key is a skip as not configured, never a paid call.
 */
function failureOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (err) {
    return imageFailureKind(err);
  }
}

describe("the deployment's image switch", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setImageProvider("imagen", null);
    setImageProvider("openai", null);
  });

  it("is on with the key alone: no IMAGES_ENABLED needed", () => {
    vi.stubEnv("IMAGES_ENABLED", "");
    vi.stubEnv("IMAGE_PROVIDER", "");
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    expect(imagesEnabled()).toBe(true);
    expect(getImageProvider()).toBeDefined();
  });

  it("refuses as not configured, before any provider is built, when IMAGES_ENABLED turns it off", () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    for (const off of ["false", "0", "off"]) {
      vi.stubEnv("IMAGES_ENABLED", off);
      expect(imagesEnabled(), off).toBe(false);
      expect(failureOf(() => getImageProvider()), off).toBe("not_configured");
    }
  });

  it("defaults to the provider whose key is set, IMAGE_PROVIDER first", () => {
    vi.stubEnv("IMAGE_PROVIDER", "");
    vi.stubEnv("GEMINI_API_KEY", "g");
    vi.stubEnv("OPENAI_API_KEY", "o");
    expect(defaultImageProvider()).toBe("imagen");
    vi.stubEnv("GEMINI_API_KEY", "");
    expect(defaultImageProvider()).toBe("openai");
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(defaultImageProvider()).toBe("imagen");
    vi.stubEnv("IMAGE_PROVIDER", "OpenAI");
    expect(defaultImageProvider()).toBe("openai");
  });

  it("a provider without its key is a skip as not configured, before anything is called", () => {
    vi.stubEnv("IMAGES_ENABLED", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("IMAGE_PROVIDER", "");
    expect(failureOf(() => getImageProvider())).toBe("not_configured");
    expect(failureOf(() => getImageProvider("openai"))).toBe("not_configured");
  });
});
