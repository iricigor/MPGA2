import { el } from "./dom";
import { field, segmented } from "./forms";
import { icon } from "./icons";
import type { IconName } from "./icons";
import { createNearbyDetails, hasSamePlace } from "./nearby-details";
import { periodJump, showPeriod } from "./period-jump";
import { byPeriod, dateSources } from "./photo-dates";
import type { BestDate, DateSource } from "./photo-dates";
import { photoTile } from "./photo-tile";
import type { LoadThumbnail } from "./photo-tile";
import { createPhotoWindow } from "./photo-window";
import { preference } from "./preferences";
import type { Photo } from "./store";

export const photoSizes = ["120", "160", "200", "240", "280", "320"] as const;
const estimates: readonly (DateSource | undefined)[] = [undefined, "file", "uploaded", "created"];

/** Shapes known from the pictures while the page is open. The stored size of a photo ignores that it may be turned. */
const knownShapes = new Map<string, number>();
const keyOf = ({ id, editVersion = 0 }: Photo) => `${id}:${editVersion}`;
/** Very long panoramas and scrolls would leave no usable thumbnail. */
const limited = (ratio: number) => Math.min(3, Math.max(0.5, ratio));

function shapeOf(photo: Photo): number {
  const [width, height] = [photo.shownWidth ?? photo.width, photo.shownHeight ?? photo.height];
  return knownShapes.get(keyOf(photo)) ?? (width && height ? limited(width / height) : 4 / 3);
}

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
  /** Receives the photos in the order shown. The button looks busy until this is done. */
  readonly run: (photoIds: readonly string[]) => Promise<void> | void;
}

/** Photos by month or year, with display options and a selection. Only those near the visible area are on the page. */
export function createPhotoGrid({
  photos, dateOf, byYear = false, canEdit, actions = [], selection, load, loadDetails, prune, onOpen, onChangeDate, onPeriod,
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
  load: LoadThumbnail;
  /** Loads the details of photos that come near, and shows them with `update`. */
  loadDetails?: (photoIds: readonly string[]) => Promise<unknown>;
  /** Forgets thumbnails that have left the page. */
  prune: () => void;
  onOpen: (photoId: string) => void;
  onChangeDate: (photoIds: readonly string[]) => void;
  /** Reports the period being looked at. */
  onPeriod: (key: string) => void;
}) {
  const size = preference("photo-size", photoSizes, "200");
  const shape = preference("photo-shape", ["fit", "fill"], "fit");
  const unit = byYear ? "year" : "month";
  const periods = byPeriod(photos, dateOf, false, unit);
  /** All photos in their order, as they are now: a tile that is built later shows what is known by then. */
  const shown = periods.flatMap(({ items }) => items);
  const order = shown.map(({ id }) => id);
  const numbers = new Map(order.map((id, number) => [id, number]));
  for (const id of selection.ids) if (!numbers.has(id)) selection.ids.delete(id);
  const canSelect = canEdit || actions.length > 0;
  if (!canSelect) selection.active = false;
  let anchor: string | undefined;
  let shiftHeld = false;

  function buildTile(number: number) {
    const photo = shown[number];
    const tile = photoTile(photo, {
      load,
      onShape: (width, height) => {
        const ratio = limited(width / height);
        if (Math.abs(ratio - shapeOf(photo)) >= 0.01) knownShapes.set(keyOf(photo), ratio);
        // Also if the shape is already known: an image of an earlier page may have got the same picture first.
        view.changeShape(number);
      },
      onclick: (event) => {
        if (!selection.active) return onOpen(photo.id);
        choose(photo.id, event.shiftKey || (event.detail === 0 && shiftHeld));
      },
    }, el("span", { className: "photo-check" }, icon("check")));
    showChoice(photo.id, tile.button);
    return tile;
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
    const header = el("div", { className: "period-header" },
      el("h2", { tabIndex: -1 }, label),
      el("span", { className: "muted" }, String(items.length), ...(hint ? [` · ${hint}`] : [])),
      ...(canSelect ? [all] : []));
    const list = el("ul", { className: "photo-grid" });
    const section = el("section", { className: "photo-period" }, header, list);
    section.dataset.period = key;
    return { section, header, list, photos: items.length };
  });
  const details = loadDetails && createNearbyDetails({ photos: () => shown, load: loadDetails });
  const groups = el("div", { className: "photo-groups" }, ...sections.map(({ section }) => section));
  const view = createPhotoWindow({
    root: groups,
    groups: sections,
    rowSize: () => ({
      wanted: Number(size.value) * (Number(getComputedStyle(groups).getPropertyValue("--scale")) || 1),
      square: shape.value === "fill",
    }),
    keyOf: (number) => keyOf(shown[number]),
    shapeOf: (number) => shapeOf(shown[number]),
    build: buildTile,
    prune,
    onNear: (near) => details?.near(near.flatMap((number) => shown[number].details ? [order[number]] : [])),
    onScroll: reportPeriod,
  });

  const total = el("p", { className: "selection-count" });
  total.setAttribute("aria-live", "polite");
  const rangeHint = el("span", { className: "selection-hint muted" }, "Hold Shift for a range");
  const actionButtons = [
    ...(canEdit ? [{ label: "Change date", icon: "calendar", run: onChangeDate } as const] : []), ...actions,
  ].map(({ label, icon: glyph, run }) => {
    const button = el("button", {
      type: "button", className: "button",
      async onclick() {
        if (button.hasAttribute("aria-busy")) return;
        button.setAttribute("aria-busy", "true");
        try {
          await run(order.filter((id) => selection.ids.has(id)));
        } finally {
          button.removeAttribute("aria-busy");
        }
      },
    }, icon(glyph), el("span", {}, label));
    return button;
  });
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

  function select(active: boolean, moveFocus = !active): void {
    selection.active = active;
    anchor = undefined;
    if (!active) selection.ids.clear();
    showSelection();
    if (moveFocus) start.focus({ preventScroll: true });
  }

  function showChoice(id: string, button: HTMLButtonElement): void {
    if (selection.active) button.setAttribute("aria-pressed", String(selection.ids.has(id)));
    else button.removeAttribute("aria-pressed");
  }

  function showSelection(): void {
    groups.classList.toggle("is-selecting", selection.active);
    start.setAttribute("aria-pressed", String(selection.active));
    for (const [number, { button }] of view.tiles()) showChoice(order[number], button);
    bar.hidden = !selection.active;
    total.textContent = selection.ids.size ? `${selection.ids.size} selected` : "Choose photos";
    rangeHint.hidden = selection.ids.size > 0;
    for (const button of actionButtons) button.disabled = selection.ids.size === 0;
    prompt.hidden = !canEdit || selection.active || selection.promptDismissed || uncertain.length === 0;
  }
  showSelection();

  const range = el("input", {
    type: "range", min: photoSizes[0], max: photoSizes[photoSizes.length - 1], step: "40", value: size.value,
    oninput: () => { size.value = range.value as typeof size.value; view.layOut(); },
  });
  const toolbar = el("div", { className: "toolbar" },
    field("Thumbnail size", range),
    ...periodJump(periods, jump, unit),
    segmented("Photo shape", [["fit", "Whole photo"], ["fill", "Square"]], shape.value,
      (next) => { shape.value = next; view.layOut(); }),
    ...(canSelect ? [start] : []));

  function change(photoId: string, next: (photo: Photo) => Photo): void {
    const number = numbers.get(photoId);
    if (number === undefined) return;
    shown[number] = next(shown[number]);
    view.tileOf(number)?.update(shown[number]);
  }

  function reportPeriod(): void {
    const passed = sections.filter(({ section }) => section.getBoundingClientRect().top <= 160);
    onPeriod((passed[passed.length - 1] ?? sections[0])?.section.dataset.period ?? "");
  }

  function jump(key: string): void {
    view.startJump();
    showPeriod(groups, key);
    // The last months may be too short to reach the top, so say which one was chosen.
    onPeriod(key);
  }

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
    /** How many photos there are, on the page or not. */
    total: shown.length,
    reportPeriod,
    layOut: view.layOut,
    jump,
    /** The button of a photo, which is built for this if necessary. It only stays if it gets the focus or comes into view. */
    buttonOf(photoId: string): HTMLButtonElement | undefined {
      const number = numbers.get(photoId);
      return number === undefined ? undefined : view.buttonOf(number);
    },
    /** Follows a star that was set in the viewer above the grid. */
    markFavorite: (photoId: string, favorite: boolean) => change(photoId, (photo) => ({ ...photo, favorite })),
    /** Shows the counts of a photo again, without building the grid. */
    showResponses: ({ id, reactionCount, commentCount }: Photo) => change(id, (photo) => ({ ...photo, reactionCount, commentCount })),
    /** Shows the photos as they are now. If not all have the place they had, the grid must be built again: that gives false. */
    update(photos: readonly Photo[]): boolean {
      const changed = photos.filter((photo) => photo !== shown[numbers.get(photo.id) ?? -1]);
      const isSame = photos.length === shown.length
        && changed.every((photo) => numbers.has(photo.id) && hasSamePlace(photo, shown[numbers.get(photo.id)!]));
      if (isSame) for (const photo of changed) change(photo.id, () => photo);
      return isSame;
    },
    /** The chosen photos are taken care of. The focus stays if it went to something else that is still there. */
    endSelection(): void {
      select(false, false);
      const focused = document.activeElement;
      if (!focused || focused === document.body || !focused.getClientRects().length) start.focus({ preventScroll: true });
    },
    /** Keeps the focus here after an action ended the selection; the grid is new by then. */
    focusStart: () => start.focus({ preventScroll: true }),
    dispose(): void {
      details?.dispose();
      view.dispose();
    },
  };
}