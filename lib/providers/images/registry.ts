import { GoogleImageProvider } from "./google";
import { OpenAiImageProvider } from "./openai";
import { ImageProvider, ImageProviderError } from "./types";
import { switchedOff } from "@/lib/providers/switch";

/**
 * Resolves an image provider. A business may pin one in its media settings;
 * otherwise the platform default applies: IMAGE_PROVIDER when set, else the
 * first provider whose key is set (imagen on GEMINI_API_KEY, then openai on
 * OPENAI_API_KEY). The only place an image vendor is named.
 *
 * Images are on when the provider's key is set, like every provider
 * (lib/providers/switch.ts); IMAGES_ENABLED=false turns them off for the
 * deployment. Without a key, or switched off, every render is skipped as not
 * configured before anything is paid, and the article goes out without it.
 */

/** False only when the deployment turned images off (IMAGES_ENABLED=false). */
export function imagesEnabled(): boolean {
  return !switchedOff(process.env.IMAGES_ENABLED);
}

/** The platform's default image provider name. */
export function defaultImageProvider(): string {
  const named = process.env.IMAGE_PROVIDER?.trim().toLowerCase();
  if (named) return named;
  if (!process.env.GEMINI_API_KEY?.trim() && process.env.OPENAI_API_KEY?.trim()) return "openai";
  return "imagen";
}

const cache = new Map<string, ImageProvider>();

export function getImageProvider(preferred?: string | null): ImageProvider {
  if (!imagesEnabled()) {
    throw new ImageProviderError("Images are off for this deployment (IMAGES_ENABLED=false).", "none", undefined, {
      notConfigured: true,
    });
  }
  const name = (preferred || defaultImageProvider()).toLowerCase();
  const cached = cache.get(name);
  if (cached) return cached;

  let provider: ImageProvider;
  switch (name) {
    case "imagen":
      provider = new GoogleImageProvider(process.env.GEMINI_API_KEY ?? "");
      break;
    case "openai":
      provider = new OpenAiImageProvider(process.env.OPENAI_API_KEY ?? "");
      break;
    default:
      throw new ImageProviderError(`Unknown image provider: ${name}`, name);
  }
  cache.set(name, provider);
  return provider;
}

/** Test seam. */
export function setImageProvider(name: string, provider: ImageProvider | null): void {
  if (provider) cache.set(name, provider);
  else cache.delete(name);
}
