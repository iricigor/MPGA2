import type { MediaLink } from "./store.ts";

const notDisplayed = "Photo could not be displayed.";

/** Loads a photo that needs no access link. */
export function loadUrl(image: HTMLImageElement, url: string, failed: (message: string) => void): void {
  image.onerror = () => { if (image.isConnected) failed(notDisplayed); };
  image.src = url;
}

/** Whether the picture is loaded or on its way. Its image can then leave the page and come back with it. */
export const hasPicture = (image: HTMLImageElement): boolean =>
  image.hasAttribute("src") && (!image.complete || image.naturalWidth > 0);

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
      if (refresh) failed(notDisplayed);
      else void loadMedia(image, link, variant, failed, true);
    };
    image.src = url;
  } catch (error) {
    if (image.isConnected) failed(error instanceof Error ? error.message : "Photo access failed.");
  }
}
