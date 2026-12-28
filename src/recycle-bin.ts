import { el } from "./dom";
import { formatDate, localDay } from "./photo-dates";
import type { BinnedPhoto, MediaLink } from "./store";
import { listThumbnail } from "./thumbnails";

const day = 86_400_000;

function timeLeft(expiresAt: string, now: number): string {
  const days = Math.ceil((Date.parse(expiresAt) - now) / day);
  return days > 1 ? `in ${days} days` : "within a day";
}

/** The deleted photos of one album. The caller supplies the page heading and confirmations. */
export function binView({ photos, days, load, onRestore, onDelete }: {
  photos: readonly BinnedPhoto[];
  days: number;
  load: (image: HTMLImageElement, link: MediaLink, failed: (message: string) => void) => void;
  onRestore: (photo: BinnedPhoto) => Promise<void>;
  onDelete: (photo: BinnedPhoto) => void;
}): Node[] {
  const now = Date.now();
  const rows = photos.map((photo) => {
    const restore = el("button", {
      type: "button", className: "button",
      onclick: async () => {
        restore.disabled = true;
        await onRestore(photo);
        restore.disabled = false;
      },
    }, "Restore");
    const remove = el("button", { type: "button", className: "button danger", onclick: () => onDelete(photo) }, "Delete permanently");
    restore.setAttribute("aria-label", `Restore ${photo.name}`);
    remove.setAttribute("aria-label", `Delete ${photo.name} permanently`);
    return el("li", {}, listThumbnail(photo, load),
      el("div", { className: "user-details" },
        el("strong", {}, photo.name),
        el("span", { className: "muted" }, `Deleted${photo.deletedBy && ` by ${photo.deletedBy}`} on ${formatDate(localDay(photo.deletedAt))}`),
        el("span", { className: "muted" }, `Removed for good on ${formatDate(localDay(photo.expiresAt))}, ${timeLeft(photo.expiresAt, now)}`)),
      el("div", { className: "row-actions" }, restore, remove));
  });
  return [
    el("p", { className: "muted" },
      `Deleted photos stay here for ${days} days and are then removed for good. Until then they still use storage.`),
    photos.length ? el("ul", { className: "photo-list" }, ...rows)
      : el("div", { className: "empty-state" }, el("p", {}, "The recycle bin is empty.")),
  ];
}
