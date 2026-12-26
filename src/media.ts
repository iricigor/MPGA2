import type { MediaLink } from "./store.ts";

/** A Blob image error does not expose its HTTP status. Reauthorize once. */
export async function loadMedia(
  image: HTMLImageElement, link: MediaLink, variant: Parameters<MediaLink>[0],
  failed: (message: string) => void, refresh = false,
): Promise<void> {
  try {
    const url = await link(variant, refresh);
    if (!image.isConnected) return;
    image.onerror = () => {
      if (!image.isConnected) return;
      if (refresh) failed("Photo could not be displayed.");
      else void loadMedia(image, link, variant, failed, true);
    };
    image.src = url;
  } catch (error) {
    if (image.isConnected) failed(error instanceof Error ? error.message : "Photo access failed.");
  }
}
