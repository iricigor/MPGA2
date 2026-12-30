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

/**
 * How many images ask the API for their address at once. A browser opens at most this many connections to it, and
 * uploads need some of them: more would not be faster, and everything else would have to wait behind them.
 * The requests keep their normal priority, because on a slow connection Chromium doesn't even start those with a low
 * one while photos upload.
 */
const atOnce = 6;
/** The images near the visible area that wait for their turn, in all lists together. */
const queue = new Map<HTMLImageElement, () => Promise<void>>();
let asking = 0;

function askNext(): void {
  for (const [image, load] of queue) {
    if (asking === atOnce) return;
    queue.delete(image);
    asking++;
    void load().finally(() => {
      asking--;
      askNext();
    });
  }
}

/** Loads images only as they come near the visible area. */
export function createThumbnails() {
  const waiting = new Map<HTMLImageElement, { link: MediaLink; failed: (message: string) => void }>();
  const observer = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      const item = target instanceof HTMLImageElement && waiting.get(target);
      if (!item) continue;
      // An image that is passed before its turn comes stays observed, and loads when it is near again.
      if (isIntersecting) queue.set(target, () => {
        forget(target);
        return loadMedia(target, item.link, "thumbnail", item.failed);
      });
      else queue.delete(target);
    }
    askNext();
  }, { rootMargin: "300px" });

  function forget(image: HTMLImageElement): void {
    observer.unobserve(image);
    waiting.delete(image);
    queue.delete(image);
  }

  return {
    add(image: HTMLImageElement, link: MediaLink, failed: (message: string) => void): void {
      waiting.set(image, { link, failed });
      observer.observe(image);
    },
    /** Forgets images that have left the page. */
    prune(): void {
      for (const image of waiting.keys()) if (!image.isConnected) forget(image);
    },
    clear(): void {
      for (const image of waiting.keys()) forget(image);
    },
  };
}
