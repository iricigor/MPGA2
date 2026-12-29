import { el } from "./dom";
import { coverMedia, frameCover } from "./cover-framing";
import type { Album } from "./store";
import type { LoadThumbnail } from "./thumbnails";

/**
 * A faint, blurred copy of the album cover behind the pages of that album.
 * It is decoration only: without a cover, or when that fails, the plain background stays.
 */
export function createAlbumImprint(load: LoadThumbnail) {
  let current: { source: string; element: HTMLElement } | undefined;
  return (album: Album, url?: string): HTMLElement[] => {
    if (!album.cover && !url) return [];
    const source = [album.id, album.coverPhotoId, album.coverVersion, url, JSON.stringify(album.coverFraming)].join();
    if (current?.source !== source) {
      const image = el("img", { alt: "", onload: () => image.classList.add("is-loaded") });
      frameCover(image, album.coverFraming);
      const element = el("div", { className: "album-imprint" }, coverMedia(image));
      element.setAttribute("aria-hidden", "true");
      current = { source, element };
      if (album.cover) load(image, album.cover, () => { element.remove(); current = undefined; });
      else image.src = url!;
    }
    return [current.element];
  };
}
