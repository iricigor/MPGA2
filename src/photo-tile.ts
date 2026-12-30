import { el } from "./dom";
import type { Child } from "./dom";
import { icon } from "./icons";
import { hasPicture, loadMedia, loadUrl } from "./media";
import { responsesBadge } from "./photo-responses";
import type { MediaLink, Photo } from "./store";
import { uploaderBadge } from "./uploader";

/** Loads a thumbnail once it comes near the visible area. */
export type LoadThumbnail = (image: HTMLImageElement, link: MediaLink, failed: (message: string) => void) => void;

/** What to call a photo, also before its details are loaded. */
export const photoName = ({ name }: Photo): string => name || "Photo";

/** One photo in a list of photos: its thumbnail, its marks, and a way to try again when it cannot be loaded. */
export function photoTile(photo: Photo, { load, onclick, onShape, note }: {
  load: LoadThumbnail;
  onclick: (event: MouseEvent) => void;
  /** Reports the size of the loaded image. */
  onShape?: (width: number, height: number) => void;
  /** Something to say about the photo in this list. */
  note?: string;
}, ...marks: Child[]) {
  const star = el("span", { className: "photo-star", hidden: !photo.favorite }, icon("star"),
    el("span", { className: "visually-hidden" }, "Favorite"));
  const photoMarks = el("span", { className: "photo-marks" },
    ...(note ? [el("span", { className: "photo-note" }, note)] : []), star, ...responsesBadge(photo));
  const button = el("button", { type: "button", className: "photo-button", onclick }, ...marks, ...uploaderBadge(photo), photoMarks);
  button.dataset.photoId = photo.id;
  const item = el("li", {}, button);
  let picture: HTMLImageElement;

  function place(link: MediaLink | undefined, retry: boolean): void {
    const image = picture = el("img", { alt: photoName(photo) });
    image.onload = () => onShape?.(image.naturalWidth, image.naturalHeight);
    button.querySelector(".photo-missing")?.remove();
    button.prepend(image);
    const failed = (message: string) => {
      image.replaceWith(el("span", { className: "photo-missing" }, photoName(photo), el("span", {}, message)));
      const again = el("button", {
        type: "button", className: "button photo-retry",
        onclick: () => {
          button.focus();
          again.remove();
          place(link, true);
        },
      }, "Retry");
      again.setAttribute("aria-label", `Retry ${photoName(photo)}`);
      item.append(again);
    };
    if (!link) loadUrl(image, photo.url, failed);
    else if (retry) void loadMedia(image, link, "thumbnail", failed, true);
    else load(image, link, failed);
  }
  place(photo.media, false);

  function showName(): void {
    picture.alt = photoName(photo);
    const missing = button.querySelector(".photo-missing");
    if (missing?.firstChild) missing.firstChild.textContent = photoName(photo);
    item.querySelector(".photo-retry")?.setAttribute("aria-label", `Retry ${photoName(photo)}`);
  }

  return {
    item, button, star,
    /** Shows what changed about the photo, and leaves everything else as it is. */
    update(next: Photo): void {
      const before = photo;
      photo = next;
      if (next.name !== before.name) showName();
      if (JSON.stringify(next.uploader) !== JSON.stringify(before.uploader)) {
        button.querySelector(".photo-uploader")?.remove();
        photoMarks.before(...uploaderBadge(next));
      }
      star.hidden = !next.favorite;
      if (next.reactionCount !== before.reactionCount || next.commentCount !== before.commentCount) {
        photoMarks.querySelector(".photo-counts")?.remove();
        photoMarks.append(...responsesBadge(next));
      }
    },
    /** Whether the picture is loaded or on its way, so that the tile can leave the page and come back with it. */
    hasImage: () => button.contains(picture) && hasPicture(picture),
  };
}
