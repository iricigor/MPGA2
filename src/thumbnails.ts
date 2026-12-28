import { el } from "./dom.ts";
import { loadMedia } from "./media.ts";
import type { MediaLink, Photo } from "./store.ts";

export type LoadThumbnail = (image: HTMLImageElement, link: MediaLink, failed: (message: string) => void) => void;

/** A small picture in a list that names the photo itself. */
export function listThumbnail(photo: Pick<Photo, "media" | "url">, load: LoadThumbnail): HTMLElement {
  const image = el("img", { alt: "" });
  const frame = el("span", { className: "list-thumbnail" }, image);
  if (photo.media) load(image, photo.media, () => image.remove());
  else image.src = photo.url;
  return frame;
}

/** Loads images only as they come near the visible area. */
export function createThumbnails() {
  const waiting = new Map<HTMLImageElement, { link: MediaLink; failed: (message: string) => void }>();
  const observer = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting || !(target instanceof HTMLImageElement)) continue;
      const item = waiting.get(target);
      observer.unobserve(target);
      waiting.delete(target);
      if (item) void loadMedia(target, item.link, "thumbnail", item.failed);
    }
  }, { rootMargin: "300px" });
  return {
    add(image: HTMLImageElement, link: MediaLink, failed: (message: string) => void): void {
      waiting.set(image, { link, failed });
      observer.observe(image);
    },
    /** Forgets images that have left the page. */
    prune(): void {
      for (const image of waiting.keys()) {
        if (image.isConnected) continue;
        observer.unobserve(image);
        waiting.delete(image);
      }
    },
    clear(): void {
      observer.disconnect();
      waiting.clear();
    },
  };
}