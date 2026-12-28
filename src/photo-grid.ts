import { el } from "./dom";
import { field, segmented } from "./forms";
import { icon } from "./icons";
import type { IconName } from "./icons";
import { loadMedia } from "./media";
import { periodJump, showPeriod } from "./period-jump";
import { byPeriod, dateSources } from "./photo-dates";
import type { BestDate, DateSource } from "./photo-dates";
import { responsesBadge } from "./photo-responses";
import { photoRows } from "./photo-rows";
import { preference } from "./preferences";
import type { MediaLink, Photo } from "./store";
import { uploaderBadge } from "./uploader";

const sizes = ["120", "160", "200", "240", "280", "320"] as const;
const estimates: readonly (DateSource | undefined)[] = [undefined, "file", "uploaded", "created"];

/** Kept by the caller, so a refresh after an upload does not lose the choice. */
export interface PhotoSelection {
  active: boolean;
  readonly ids: Set<string>;
  promptDismissed: boolean;
}

/** Something to do with the selected photos. */
export interface SelectionAction {
  readonly label: string;
  readonly icon: IconName;
  /** Receives the photos in the order shown. */
  readonly run: (photoIds: readonly string[]) => void;
}

/** Photos by month or year, with display options and a selection. */
export function createPhotoGrid({
  photos, dateOf, byYear = false, canEdit, actions = [], selection, load, ratios = new Map(), onOpen, onChangeDate, onPeriod,
}: {
  photos: readonly Photo[];
  dateOf: (photo: Photo) => BestDate | undefined;
  /** For photos that span many years. */
  byYear?: boolean;
  /** Whether dates can be corrected. */
  canEdit: boolean;
  /** What else can be done with selected photos. */
  actions?: readonly SelectionAction[];
  selection: PhotoSelection;
  /** Loads a thumbnail once it comes near the visible area. */
  load: (image: HTMLImageElement, link: MediaLink, failed: (message: string) => void) => void;
  /** Shapes known from their images, for a page that builds its grid more than once. */
  ratios?: Map<string, number>;
  onOpen: (photoId: string) => void;
  onChangeDate: (photoIds: readonly string[]) => void;
  /** Reports the period being looked at. */
  onPeriod: (key: string) => void;
}) {
  const size = preference("photo-size", sizes, "200");
  const shape = preference("photo-shape", ["fit", "fill"], "fit");
  const unit = byYear ? "year" : "month";
  const periods = byPeriod(photos, dateOf, false, unit);
  const buttons = new Map<string, HTMLButtonElement>();
  const known = new Set(photos.map(({ id }) => id));
  for (const id of selection.ids) if (!known.has(id)) selection.ids.delete(id);
  const canSelect = canEdit || actions.length > 0;
  if (!canSelect) selection.active = false;
  const order = periods.flatMap(({ items }) => items.map(({ id }) => id));
  let anchor: string | undefined;
  let shiftHeld = false;

  const groups = el("div", { className: "photo-groups" });
  const stars = new Map<string, HTMLElement>();
  let layoutFrame = 0;

  function layOut(): void {
    layoutFrame = 0;
    const width = groups.clientWidth;
    if (!width || shape.value === "fill") return;
    const wanted = Number(size.value) * (Number(getComputedStyle(groups).getPropertyValue("--scale")) || 1);
    for (const { items } of periods) {
      const shapes = items.map(({ id }) => ratios.get(id) ?? 4 / 3);
      // One pixel less, so that rounding cannot push the last photo of a row to the next one.
      photoRows(shapes, width - 1, wanted, 6).forEach((height, index) => {
        const item = buttons.get(items[index].id)!.parentElement!;
        item.style.width = `${height * shapes[index]}px`;
        item.style.height = `${height}px`;
      });
    }
  }
  const layOutSoon = () => { layoutFrame ||= requestAnimationFrame(layOut); };
  const resized = new ResizeObserver(layOut);
  resized.observe(groups);

  const display = () => {
    groups.style.setProperty("--size", `${size.value}px`);
    groups.classList.toggle("is-fill", shape.value === "fill");
    layOutSoon();
  };

  function photoItem(photo: Photo): HTMLElement {
    const mark = el("span", { className: "photo-check" }, icon("check"));
    const star = el("span", { className: "photo-star", hidden: !photo.favorite }, icon("star"),
      el("span", { className: "visually-hidden" }, "Favorite"));
    stars.set(photo.id, star);
    const button = el("button", {
      type: "button", className: "photo-button",
      onclick: (event) => {
        if (!selection.active) return onOpen(photo.id);
        choose(photo.id, event.shiftKey || (event.detail === 0 && shiftHeld));
      },
    }, mark, ...uploaderBadge(photo), el("span", { className: "photo-marks" }, star, ...responsesBadge(photo)));
    button.dataset.photoId = photo.id;
    buttons.set(photo.id, button);
    const item = el("li", {}, button);
    const setRatio = (width: number, height: number) => {
      // Very long panoramas and scrolls would leave no usable thumbnail.
      const ratio = Math.min(3, Math.max(0.5, width / height));
      if (!ratio || Math.abs(ratio - (ratios.get(photo.id) ?? 0)) < 0.01) return;
      ratios.set(photo.id, ratio);
      layOutSoon();
    };
    const [width, height] = [photo.shownWidth ?? photo.width, photo.shownHeight ?? photo.height];
    if (width && height) setRatio(width, height);

    function place(link: MediaLink | undefined, retry: boolean): void {
      const image = el("img", { alt: photo.name });
      image.onload = () => setRatio(image.naturalWidth, image.naturalHeight);
      button.querySelector(".photo-missing")?.remove();
      button.prepend(image);
      if (!link) {
        image.src = photo.url;
        return;
      }
      const failed = (message: string) => {
        image.replaceWith(el("span", { className: "photo-missing" }, photo.name, el("span", {}, message)));
        const again = el("button", {
          type: "button", className: "button photo-retry",
          onclick: () => {
            button.focus();
            again.remove();
            place(link, true);
          },
        }, "Retry");
        again.setAttribute("aria-label", `Retry ${photo.name}`);
        item.append(again);
      };
      if (retry) void loadMedia(image, link, "thumbnail", failed, true);
      else load(image, link, failed);
    }
    place(photo.media, false);
    return item;
  }

  function dateHint(photos: readonly Photo[]): string {
    const sources = photos.map((photo) => dateOf(photo)?.source);
    const uncertain = sources.filter((source) => estimates.includes(source));
    const [first] = uncertain;
    if (!uncertain.length) return "";
    if (uncertain.length < photos.length) return "Some dates are estimates";
    return first && uncertain.every((source) => source === first) ? dateSources[first] : "Estimated dates";
  }

  const sections = periods.map(({ key, label, items }) => {
    const all = el("button", {
      type: "button", className: "button quiet period-select",
      onclick: () => {
        const complete = items.every(({ id }) => selection.ids.has(id));
        for (const { id } of items) {
          if (complete) selection.ids.delete(id);
          else selection.ids.add(id);
        }
        showSelection();
      },
    }, `Select ${unit}`);
    all.setAttribute("aria-label", `Select ${unit}: ${label}`);
    const hint = key ? dateHint(items) : "";
    const section = el("section", { className: "photo-period" },
      el("div", { className: "period-header" },
        el("h2", { tabIndex: -1 }, label),
        el("span", { className: "muted" }, String(items.length), ...(hint ? [` · ${hint}`] : [])),
        ...(canSelect ? [all] : [])),
      el("ul", { className: "photo-grid" }, ...items.map(photoItem)));
    section.dataset.period = key;
    return section;
  });
  groups.append(...sections);
  display();

  const total = el("p", { className: "selection-count" });
  total.setAttribute("aria-live", "polite");
  const rangeHint = el("span", { className: "selection-hint muted" }, "Hold Shift for a range");
  const actionButtons = [
    ...(canEdit ? [{ label: "Change date", icon: "calendar", run: onChangeDate } as const] : []), ...actions,
  ].map(({ label, icon: glyph, run }) => el("button", {
    type: "button", className: "button", onclick: () => run(order.filter((id) => selection.ids.has(id))),
  }, icon(glyph), el("span", {}, label)));
  const bar = el("div", { className: "selection-bar" },
    el("div", { className: "selection-choice" },
      el("div", {}, total, rangeHint),
      el("button", { type: "button", className: "button quiet", onclick: selectAll }, "Select all"),
      el("button", { type: "button", className: "button quiet", onclick: () => select(false) }, "Done")),
    el("div", { className: "selection-actions" }, ...actionButtons));
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Selected photos");

  const start = el("button", {
    type: "button", className: "button select-photos", onclick: () => select(!selection.active),
  }, "Select");

  const uncertain = photos.filter((photo) => estimates.includes(dateOf(photo)?.source));
  const prompt = el("div", { className: "date-prompt" },
    el("p", {}, el("strong", {}, "When were these taken?"),
      ` ${uncertain.length === 1 ? "1 photo has" : `${uncertain.length} photos have`} no date from the camera, so the order is a best guess.`),
    el("button", {
      type: "button", className: "button",
      onclick: () => {
        for (const { id } of uncertain) selection.ids.add(id);
        select(true);
        actionButtons[0].focus();
      },
    }, "Set a date"),
    el("button", {
      type: "button", className: "button quiet",
      onclick: () => {
        selection.promptDismissed = true;
        showSelection();
        start.focus();
      },
    }, "Not now"));

  /** Chooses or clears one photo, or everything from the last one to it. */
  function choose(id: string, range: boolean): void {
    const from = range && anchor ? anchor : id;
    const wanted = from === id ? !selection.ids.has(id) : selection.ids.has(from);
    const [first, last] = [order.indexOf(from), order.indexOf(id)].sort((a, b) => a - b);
    for (const each of order.slice(first, last + 1)) {
      if (wanted) selection.ids.add(each);
      else selection.ids.delete(each);
    }
    anchor = id;
    showSelection();
  }

  function selectAll(): void {
    for (const id of order) selection.ids.add(id);
    showSelection();
  }

  function select(active: boolean): void {
    selection.active = active;
    anchor = undefined;
    if (!active) selection.ids.clear();
    showSelection();
    if (!active) start.focus({ preventScroll: true });
  }

  function showSelection(): void {
    groups.classList.toggle("is-selecting", selection.active);
    start.setAttribute("aria-pressed", String(selection.active));
    for (const [id, button] of buttons) {
      if (selection.active) button.setAttribute("aria-pressed", String(selection.ids.has(id)));
      else button.removeAttribute("aria-pressed");
    }
    bar.hidden = !selection.active;
    total.textContent = selection.ids.size ? `${selection.ids.size} selected` : "Choose photos";
    rangeHint.hidden = selection.ids.size > 0;
    for (const button of actionButtons) button.disabled = selection.ids.size === 0;
    prompt.hidden = !canEdit || selection.active || selection.promptDismissed || uncertain.length === 0;
  }
  showSelection();

  const range = el("input", {
    type: "range", min: sizes[0], max: sizes[sizes.length - 1], step: "40", value: size.value,
    oninput: () => { size.value = range.value as typeof size.value; display(); },
  });
  const toolbar = el("div", { className: "toolbar" },
    field("Thumbnail size", range),
    ...periodJump(groups, periods, unit),
    segmented("Photo shape", [["fit", "Whole photo"], ["fill", "Square"]], shape.value,
      (next) => { shape.value = next; display(); }),
    ...(canSelect ? [start] : []));

  let frame = 0;
  let jumping = 0;
  function reportPeriod(): void {
    frame = 0;
    if (performance.now() < jumping) return;
    const passed = sections.filter((section) => section.getBoundingClientRect().top <= 160);
    onPeriod((passed[passed.length - 1] ?? sections[0])?.dataset.period ?? "");
  }
  const onScroll = () => { frame ||= requestAnimationFrame(reportPeriod); };
  window.addEventListener("scroll", onScroll, { passive: true });

  return {
    element: el("div", {
      className: "photos-view",
      onkeydown: (event) => {
        shiftHeld = event.shiftKey;
        if (!selection.active) return;
        if (event.key === "Escape") select(false);
        else if (event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey)) selectAll();
        else return;
        event.preventDefault();
      },
      // The space bar presses a button when it is released.
      onkeyup: (event) => { if (event.key === "Shift") shiftHeld = false; },
    }, prompt, toolbar, groups, bar),
    reportPeriod,
    /** Gives the photos their places at once, for a page that then scrolls to one of them. */
    layOut,
    jump(key: string): void {
      // The last months may be too short to reach the top, so say which one was chosen.
      jumping = performance.now() + 1000;
      showPeriod(groups, key);
      onPeriod(key);
    },
    /** Follows a star that was set in the viewer above the grid. */
    markFavorite(photoId: string, favorite: boolean): void {
      const star = stars.get(photoId);
      if (star) star.hidden = !favorite;
    },
    /** Shows the counts of a photo again, without building the grid. */
    showResponses(photo: Photo): void {
      const marks = buttons.get(photo.id)?.querySelector(".photo-marks");
      marks?.querySelector(".photo-counts")?.remove();
      marks?.append(...responsesBadge(photo));
    },
    /** The chosen photos are taken care of. */
    endSelection: () => select(false),
    /** Keeps the focus here after an action ended the selection; the grid is new by then. */
    focusStart: () => start.focus({ preventScroll: true }),
    dispose(): void {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(layoutFrame);
      resized.disconnect();
      window.removeEventListener("scroll", onScroll);
    },
  };
}