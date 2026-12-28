import { el } from "./dom";
import { localToday } from "./overview";
import type { OverviewPhoto, PhotoOverview } from "./overview";
import { countBadge, counted } from "./overview-page";
import { formatDate } from "./photo-dates";
import { preference } from "./preferences";
import { listThumbnail } from "./thumbnails";
import type { LoadThumbnail } from "./thumbnails";

const sectionChoice = preference("on-this-day", ["shown", "hidden"], "shown");

/** Photos of the same day in earlier years, for the start page. It takes no space while there are none. */
export function createOnThisDay({ onThisDay, load, onOpen, onHide }: {
  onThisDay: PhotoOverview["onThisDay"];
  load: LoadThumbnail;
  onOpen: (date: string) => void;
  /** The person does not want to see it. */
  onHide: () => void;
}) {
  const years = el("ul", { className: "memories" });
  const element = el("section", { className: "on-this-day", hidden: true },
    el("div", { className: "section-header" }, el("h2", { id: "on-this-day" }, "On this day"),
      el("button", {
        type: "button", className: "button quiet",
        onclick: () => {
          sectionChoice.value = "hidden";
          element.remove();
          onHide();
        },
      }, "Hide")),
    years);
  element.setAttribute("aria-labelledby", "on-this-day");

  function card(date: string, photos: readonly OverviewPhoto[], today: string): HTMLElement {
    const ago = Number(today.slice(0, 4)) - Number(date.slice(0, 4));
    return el("li", {}, el("button", { type: "button", className: "memory", onclick: () => onOpen(date) },
      listThumbnail(photos[0], load),
      el("span", {},
        el("span", { className: "memory-year" }, ago === 1 ? "1 year ago" : `${ago} years ago`),
        el("span", { className: "muted" }, `${formatDate(date)} · ${counted(photos.length, "photo")}`)),
      ...(photos.length > 1 ? [countBadge(photos.length)] : [])));
  }

  return {
    element,
    /** Looks for the photos. Without an answer the start page is complete too. */
    async begin(): Promise<void> {
      if (sectionChoice.value === "hidden") return;
      const today = localToday();
      const photos = await onThisDay(today).catch(() => []);
      if (!element.isConnected || !photos.length) return;
      const byDate = new Map<string, OverviewPhoto[]>();
      for (const photo of photos) byDate.set(photo.date, [...byDate.get(photo.date) ?? [], photo]);
      years.replaceChildren(...[...byDate].sort(([a], [b]) => a < b ? 1 : -1).map(([date, ofDate]) => card(date, ofDate, today)));
      element.hidden = false;
    },
  };
}

/** Brings the section back after it was hidden. */
export function onThisDaySettings(): HTMLElement {
  const isShown = el("input", {
    type: "checkbox", checked: sectionChoice.value === "shown",
    onchange: () => { sectionChoice.value = isShown.checked ? "shown" : "hidden"; },
  });
  return el("section", { className: "account-section" },
    el("h2", {}, "On this day"),
    el("label", { className: "check-field" }, isShown, "Show photos from the same day in earlier years on the start page"),
    el("p", { className: "muted" }, "Saved in this browser only."));
}