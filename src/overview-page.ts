import { el } from "./dom";
import { openedAtOnce } from "./overview";
import type { OverviewPhoto, PhotoPlace } from "./overview";
import { byPeriod } from "./photo-dates";
import type { BestDate } from "./photo-dates";
import { createPhotoGrid } from "./photo-grid";
import type { TimelineEntry } from "./shell";
import type { FavoritePhoto } from "./store";
import type { LoadThumbnail } from "./thumbnails";

export const counted = (total: number, noun: string): string => `${total.toLocaleString()} ${noun}${total === 1 ? "" : "s"}`;

/** What the map and the calendar need from the gallery around them. */
export interface OverviewPageOptions<Query> {
  readonly query: Query;
  /** Set when the page is about one album. */
  readonly album: { readonly title: string; readonly onLeave: () => void } | undefined;
  /** What is known about the photos, more complete each time. */
  readonly read: () => Iterable<readonly OverviewPhoto[]> | AsyncIterable<readonly OverviewPhoto[]>;
  readonly openPhotos: (places: readonly PhotoPlace[]) => Promise<readonly FavoritePhoto[]>;
  readonly dateOf: (photo: FavoritePhoto) => BestDate | undefined;
  readonly load: LoadThumbnail;
  /** Forgets thumbnails that left the page. */
  readonly prune: () => void;
  /** A photo that was open in the viewer. */
  readonly photoId: string | undefined;
  /** The person went to other photos of this page, or the address turned out to be outdated. */
  readonly onQuery: (query: Query, replace?: boolean) => void;
  readonly onOpen: (photoId: string, slideshow?: boolean) => void;
  readonly onPeriod: (key: string) => void;
  /** The months for the sidebar changed. */
  readonly onChange: () => void;
}

export interface OverviewPage<Query> {
  readonly nodes: readonly HTMLElement[];
  /** Begins once the page is in the document. */
  begin(): void;
  /** Shows other photos after a step through the history of the browser. */
  change(query: Query): void;
  /** The photos to go through in the viewer. */
  photos(): readonly FavoritePhoto[];
  /** Loads more before the viewer runs out of photos. */
  follow(photoId: string): void;
  markFavorite(photoId: string, favorite: boolean): void;
  /** The button of a photo, which is built for this if necessary. */
  buttonOf(photoId: string): HTMLElement | undefined;
  /** Its months for the sidebar, or nothing when it has none of its own. */
  timeline(): readonly TimelineEntry[] | undefined;
  /** Goes to a month of the timeline, if it has one. */
  jump(key: string): boolean;
  dispose(): void;
}

/** The top of the page: a way back, the title, and what is in sight. */
export function createOverviewHeader() {
  const back = el("button", { type: "button", className: "back-link" });
  const title = el("h1", { tabIndex: -1 });
  const actions = el("div", { className: "page-actions" });
  const facts = el("p", { className: "muted album-facts" });
  return {
    nodes: [back, el("div", { className: "page-header" }, title, actions), facts] as const,
    title,
    show({ backTo, heading, about, buttons = [] }: {
      backTo: { label: string; run: () => void } | undefined; heading: string; about: string; buttons?: readonly HTMLElement[];
    }): void {
      back.hidden = !backTo;
      if (backTo) {
        back.textContent = `← ${backTo.label}`;
        back.onclick = backTo.run;
      }
      if (title.textContent !== heading) title.textContent = heading;
      facts.hidden = !about;
      facts.textContent = about;
      if (actions.children.length !== buttons.length || buttons.some((button, index) => actions.children[index] !== button)) {
        actions.replaceChildren(...buttons);
      }
    },
  };
}

/** Reads what is known about the photos, and says how that goes. */
export function createOverviewReader(read: OverviewPageOptions<unknown>["read"], onChange: () => void) {
  let photos: readonly OverviewPhoto[] = [];
  let state: "reading" | "complete" | "stopped" = "reading";
  let latestRun = 0;
  const status = el("p", { tabIndex: -1 });
  status.setAttribute("role", "status");
  const retry = el("button", {
    type: "button", className: "button", hidden: true, onclick: () => { status.focus(); void run(); },
  }, "Retry");
  const element = el("div", { className: "overview-status" }, status, retry);

  function show(message: string): void {
    status.textContent = message;
    status.classList.toggle("is-error", state === "stopped");
    retry.hidden = state !== "stopped";
    element.hidden = !message;
  }

  async function run(): Promise<void> {
    const current = ++latestRun;
    state = "reading";
    show("Looking through the photos…");
    try {
      for await (const known of read()) {
        if (current !== latestRun) return;
        photos = known;
        show(`Looking through the photos… ${counted(photos.length, "photo")} so far`);
        onChange();
      }
      if (current !== latestRun) return;
      state = "complete";
      show("");
    } catch (reason) {
      if (current !== latestRun) return;
      state = "stopped";
      show(`Not all photos could be read. ${reason instanceof Error ? reason.message : "Please retry."}`);
    }
    onChange();
  }

  return {
    element,
    photos: () => photos,
    isComplete: () => state === "complete",
    run,
    stop: () => { latestRun++; },
  };
}

/** The photos of a group or day: loaded some at a time, and shown like the photos of an album. */
export function createOpenedPhotos({ openPhotos, dateOf, load, prune, photoId, onOpen, onPeriod, onChange }:
Omit<OverviewPageOptions<unknown>, "query" | "read" | "album" | "onQuery">) {
  /** Those that are gone meanwhile have no photo. */
  const known = new Map<string, FavoritePhoto | undefined>();
  let places: readonly OverviewPhoto[] = [];
  let goal = openedAtOnce;
  let photos: readonly FavoritePhoto[] = [];
  let shown = "";
  let wanted = photoId;
  let running = false;
  let problem = "";
  let latestRun = 0;
  let grid: ReturnType<typeof createPhotoGrid> | undefined;

  const results = el("div");
  const status = el("p", { tabIndex: -1 });
  status.setAttribute("role", "status");
  const retry = el("button", {
    type: "button", className: "button", hidden: true, onclick: () => { status.focus(); void run(); },
  }, "Retry");
  const more = el("button", {
    type: "button", className: "button", hidden: true, onclick: () => { if (!running) findMore(); },
  }, "Show more photos");
  const element = el("div", { className: "opened-photos" }, results, el("div", { className: "overview-status" }, status, retry), more);
  const slideshow = el("button", {
    type: "button", className: "button", hidden: true, onclick: () => { if (photos.length) onOpen(photos[0].id, true); },
  }, "Slideshow");

  const missing = () => places.slice(0, goal).filter(({ id }) => !known.has(id)).slice(0, openedAtOnce);

  function findMore(): void {
    goal += openedAtOnce;
    void run();
  }

  async function run(): Promise<void> {
    const current = ++latestRun;
    running = true;
    problem = "";
    try {
      for (let next = missing(); next.length; next = missing()) {
        showProgress();
        const found = new Map((await openPhotos(next.map(({ albumId, id }) => ({ albumId, photoId: id })))).map((photo) => [photo.id, photo]));
        if (current !== latestRun) return;
        for (const { id } of next) known.set(id, found.get(id));
        if (wanted && !known.has(wanted) && goal < places.length && places.some(({ id }) => id === wanted)) goal += openedAtOnce;
      }
    } catch (reason) {
      if (current !== latestRun) return;
      problem = reason instanceof Error ? reason.message : "Please retry.";
    }
    running = false;
    showPhotos();
    showProgress();
    if (wanted && known.get(wanted)) {
      const id = wanted;
      wanted = undefined;
      onOpen(id);
    }
  }

  function showPhotos(): void {
    photos = byPeriod(places.slice(0, goal).flatMap(({ id }) => known.get(id) ?? []), dateOf).flatMap(({ items }) => items);
    slideshow.hidden = photos.length < 2;
    const next = photos.map(({ id }) => id).join();
    if (next === shown && grid) return;
    shown = next;
    const focused = document.activeElement instanceof HTMLElement && results.contains(document.activeElement)
      ? document.activeElement.dataset.photoId : undefined;
    const position = window.scrollY;
    grid?.dispose();
    grid = undefined;
    if (photos.length) {
      const dates = new Map(photos.map((photo) => [photo.id, dateOf(photo)]));
      grid = createPhotoGrid({
        photos, dateOf: ({ id }) => dates.get(id), canEdit: false,
        selection: { active: false, ids: new Set(), promptDismissed: true },
        load, prune, onOpen, onChangeDate: () => {}, onPeriod,
      });
      results.replaceChildren(grid.element);
      grid.layOut();
      window.scrollTo({ top: position, behavior: "instant" });
      if (focused) grid.buttonOf(focused)?.focus({ preventScroll: true });
    } else results.replaceChildren();
    prune();
    onChange();
  }

  function showProgress(): void {
    const message = problem ? `The photos could not be loaded. ${problem}` : running ? "Loading photos…"
      : places.length && !photos.length ? "These photos are no longer here." : "";
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("is-error", problem !== "");
    retry.hidden = !problem;
    more.hidden = !photos.length || problem !== "" || goal >= places.length;
    more.setAttribute("aria-disabled", String(running));
  }

  return {
    element,
    slideshow,
    /** Shows these photos. More can join them while the albums are still being read. */
    show(next: readonly OverviewPhoto[], isSame: boolean): void {
      if (isSame && next.length === places.length && next.every(({ id }, index) => id === places[index].id)) return;
      if (!isSame) {
        goal = openedAtOnce;
        grid?.dispose();
        grid = undefined;
        photos = [];
        results.replaceChildren();
      }
      // Oldest first, as the grid shows them, so that further photos follow the first ones.
      places = [...next].sort((a, b) => a.date === b.date ? 0 : a.date < b.date ? -1 : 1);
      if (missing().length) void run();
      else {
        latestRun++;
        running = false;
        problem = "";
        showPhotos();
        showProgress();
      }
    },
    photos: () => photos,
    timeline: (): TimelineEntry[] => byPeriod(photos, dateOf).map(({ key, items }) => ({ key, total: items.length })),
    jump: (key: string): void => grid?.jump(key),
    buttonOf: (id: string) => grid?.buttonOf(id),
    markFavorite(id: string, favorite: boolean): void {
      const photo = known.get(id);
      if (photo) known.set(id, { ...photo, favorite });
      photos = photos.map((shownPhoto) => shownPhoto.id === id ? { ...shownPhoto, favorite } : shownPhoto);
      grid?.markFavorite(id, favorite);
    },
    follow(id: string): void {
      if (!running && !problem && goal < places.length && photos.findIndex((photo) => photo.id === id) >= photos.length - 5) findMore();
    },
    dispose(): void {
      latestRun++;
      grid?.dispose();
    },
  };
}

/** A picture that shows how many photos are behind it. */
export const countBadge = (total: number): HTMLElement => {
  const badge = el("span", { className: "count-badge" }, total.toLocaleString());
  badge.setAttribute("aria-hidden", "true");
  return badge;
};
