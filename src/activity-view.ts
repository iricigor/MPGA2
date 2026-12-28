import { describeActivity } from "./activity";
import type { AlbumActivity } from "./activity";
import { el } from "./dom";
import { formatDate, localDay } from "./photo-dates";
import type { Album, MediaLink, Photo } from "./store";
import { listThumbnail } from "./thumbnails";
import { avatar } from "./uploader";

function timeOf(at: string): HTMLElement {
  const time = new Date(at);
  return el("time", { className: "muted", dateTime: at },
    `${formatDate(localDay(at))}, ${time.toLocaleTimeString(undefined, { timeStyle: "short" })}`);
}

/** What happened in one album. The caller supplies the page heading. */
export function activityView({ album, activity, load, onOpen, onOlder }: {
  album: Album;
  activity: AlbumActivity;
  load: (image: HTMLImageElement, link: MediaLink, failed: (message: string) => void) => void;
  onOpen: (photoId: string) => void;
  /** Loads older entries and shows the page again. */
  onOlder: () => Promise<void>;
}): Node[] {
  const photos = new Map(album.photos.map((photo) => [photo.id, photo]));

  function opener(photo: Photo): HTMLElement {
    const button = el("button", { type: "button", className: "activity-photo", onclick: () => onOpen(photo.id) },
      listThumbnail(photo, load));
    button.dataset.photoId = photo.id;
    button.setAttribute("aria-label", `Open ${photo.name}`);
    return button;
  }

  const rows = activity.entries.flatMap((entry) => {
    const text = describeActivity(entry);
    if (!text) return [];
    const shown = entry.photoIds?.flatMap((id) => photos.get(id) ?? []) ?? [];
    return [el("li", { tabIndex: -1 }, avatar(entry.actor),
      el("div", { className: "activity-text" }, el("p", {}, text), timeOf(entry.at),
        ...(shown.length ? [el("div", { className: "activity-photos" }, ...shown.map(opener))] : [])))];
  });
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
