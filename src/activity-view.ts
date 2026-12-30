import { describeActivity } from "./activity";
import type { AlbumActivity } from "./activity";
import { el } from "./dom";
import { formatMoment } from "./photo-dates";
import type { Album, MediaLink, Photo } from "./store";
import { listThumbnail } from "./thumbnails";
import { avatar } from "./uploader";

function timeOf(at: string): HTMLElement {
  return el("time", { className: "muted", dateTime: at }, formatMoment(at));
}

/** What happened in one album. The caller supplies the page heading. */
export function activityView({ album, activity, load, loadPhotos, onOpen, onOlder }: {
  album: Album;
  activity: AlbumActivity;
  load: (image: HTMLImageElement, link: MediaLink, failed: (message: string) => void) => void;
  /** Completes photos of the album, without those that are gone. */
  loadPhotos: (photoIds: readonly string[]) => Promise<readonly Photo[]>;
  onOpen: (photoId: string) => void;
  /** Loads older entries and shows the page again. */
  onOlder: () => Promise<void>;
}): Node[] {
  const photos = new Map(album.photos.map((photo) => [photo.id, photo]));
  const openers: HTMLButtonElement[] = [];

  function opener(photo: Photo): HTMLElement {
    const button = el("button", { type: "button", className: "activity-photo", onclick: () => onOpen(photo.id) },
      listThumbnail(photo, load));
    button.dataset.photoId = photo.id;
    button.setAttribute("aria-label", `Open ${photo.name || "a photo"}`);
    openers.push(button);
    return button;
  }

  /** Only screen readers use the names of the photos, so the page does not wait for them. */
  async function nameOpeners(): Promise<void> {
    const known = await loadPhotos([...new Set(openers.map(({ dataset }) => dataset.photoId!))]).catch(() => undefined);
    if (!known) return;
    const names = new Map(known.map(({ id, name }) => [id, name]));
    for (const button of openers) {
      const name = names.get(button.dataset.photoId!);
      if (name !== undefined) button.setAttribute("aria-label", `Open ${name}`);
      else {
        if (button === document.activeElement) button.closest("li")?.focus();
        button.remove();
      }
    }
  }

  const rows = activity.entries.flatMap((entry) => {
    const text = describeActivity(entry);
    if (!text) return [];
    const shown = entry.photoIds?.flatMap((id) => photos.get(id) ?? []) ?? [];
    return [el("li", { tabIndex: -1 }, avatar(entry.actor),
      el("div", { className: "activity-text" }, el("p", {}, text), timeOf(entry.at),
        ...(shown.length ? [el("div", { className: "activity-photos" }, ...shown.map(opener))] : [])))];
  });
  void nameOpeners();
  const older = el("button", {
    type: "button", className: "button",
    onclick: async () => {
      older.disabled = true;
      await onOlder();
      older.disabled = false;
    },
  }, "Show older activity");
  return [
    el("p", { className: "muted" }, `What happened in this album in the last ${album.activityDays} days.`),
    rows.length ? el("ul", { className: "activity-list" }, ...rows)
      : el("div", { className: "empty-state" }, el("p", {}, "No activity yet.")),
    ...(activity.hasOlder ? [older] : []),
  ];
}

/** A small mark for albums where others did something since this person last looked. */
export const activityMark = ({ newActivity }: Album): HTMLElement[] => newActivity
  ? [el("span", { className: "activity-mark", title: "New activity" }, el("span", { className: "visually-hidden" }, "New activity"))] : [];
