import { el } from "./dom";
import { GalleryApiError } from "./gallery-api";
import { photoSizes } from "./photo-grid";
import type { GuessQuery, PhotoGuesses } from "./photo-search";
import { photoTile } from "./photo-tile";
import type { LoadThumbnail } from "./photo-tile";
import { preference } from "./preferences";
import { searchAddress, searchQuery } from "./search";
import type { SearchQuery } from "./search";
import type { FavoritePhoto, GalleryStore } from "./store";

/** How often to look further for a photo that was open before the page was reloaded. */
const stepsToWanted = 5;

const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? "" : "s"}`;

/** The part of the search page with photos that may show what was typed. It works apart from the search itself. */
export function createGuesses({ store, wantedId = "", load, prune, onOpen, onWanted, onChange }: {
  store: GalleryStore;
  /** A guess that was open before the page was reloaded. */
  wantedId?: string;
  load: LoadThumbnail;
  /** Forgets thumbnails that have left the page. */
  prune: () => void;
  onOpen: (photoId: string) => void;
  onWanted: (photoId: string) => void;
  onChange: () => void;
}) {
  /** What to look for; undefined when there is nothing to guess. */
  let target: GuessQuery | undefined;
  /** Whether only the filters are in the way of guesses. */
  let isFiltered = false;
  let wanted = wantedId;
  let latestRun = 0;
  let running = false;
  let problem = "";
  /** What to change in a text that cannot be understood. Trying again would not help. */
  let hint = "";
  let timer = 0;
  let shown: readonly string[] = [];
  const tiles = new Map<string, ReturnType<typeof photoTile>>();

  const heading = el("h2", { id: "search-guesses", tabIndex: -1 }, "Photos that may match");
  const status = el("p", { tabIndex: -1 });
  const waiting = el("p", { className: "muted" });
  const understood = el("p");
  const messages = el("div", {}, understood, status, waiting);
  messages.setAttribute("role", "status");
  const retry = el("button", {
    type: "button", className: "button", onclick: () => { status.focus(); void run(found() ? undefined : target); },
  }, "Retry");
  const list = el("ul", { className: "photo-grid" });
  const groups = el("div", { className: "photo-groups is-fill" }, list);
  groups.style.setProperty("--size", `${preference("photo-size", photoSizes, "200").value}px`);
  const more = el("button", { type: "button", className: "button", onclick: () => { if (!running) void run(); } }, "Show more");
  const about = [
    "These are guesses from what is in the photos, so some will be wrong.",
    "Combine words with AND, OR and NOT in capitals, for example (child OR dog) AND NOT cat. A ! is short for NOT.",
  ].map((text) => el("p", { className: "muted" }, text));
  const element = el("section", { className: "search-guesses", hidden: true }, heading, ...about,
    el("div", { className: "search-status" }, messages, retry), groups, more);
  element.setAttribute("aria-labelledby", heading.id);

  function aim(query: SearchQuery): void {
    const { q, album } = query;
    const isPossible = q !== "" && store.guess !== undefined && store.albums().some(({ id, role, photoSearch }) =>
      role !== null && photoSearch?.on && (!album || id === album));
    isFiltered = isPossible && searchAddress(query) !== searchAddress(searchQuery({ q, album }));
    target = isPossible && !isFiltered ? { q, album } : undefined;
  }

  function found(): PhotoGuesses | undefined {
    const guesses = store.guesses?.();
    return target && guesses?.q === target.q && guesses.album === target.album ? guesses : undefined;
  }

  /** Can wait a moment, because each letter would otherwise cost the service a whole search. */
  function start(query: SearchQuery, delay = 0): void {
    stop();
    aim(query);
    problem = hint = "";
    running = target !== undefined;
    show();
    if (target) timer = window.setTimeout(() => void run(target), delay);
  }

  function stop(): void {
    window.clearTimeout(timer);
    latestRun++;
  }

  async function run(first?: GuessQuery): Promise<void> {
    const current = ++latestRun;
    running = true;
    problem = hint = "";
    if (!first) show();
    try {
      await store.guess?.(first);
      for (let step = 1; current === latestRun && wanted && step < stepsToWanted && !hasWanted() && !found()?.isComplete; step++) {
        await store.guess?.();
      }
    } catch (reason) {
      if (current !== latestRun) return;
      if (reason instanceof GalleryApiError && reason.code === "unclear_search") hint = reason.message;
      else problem = reason instanceof Error ? reason.message : "Please retry.";
    }
    if (current !== latestRun) return;
    running = false;
    show();
    openWanted();
  }

  const hasWanted = () => found()?.photos.some(({ id }) => id === wanted) ?? false;

  function openWanted(): void {
    const id = hasWanted() ? wanted : "";
    wanted = "";
    if (id) onWanted(id);
  }

  function show(): void {
    const guesses = found();
    // The previous guesses stay visible until there is something to replace them.
    const isOld = running && !guesses;
    if (!isOld) showPhotos(guesses?.photos ?? []);
    groups.inert = isOld;
    element.hidden = !isFiltered && (!target || (!running && !problem && !hint && !shown.length && !guesses?.waiting));
    for (const line of about) line.hidden = isFiltered;
    const message = isFiltered ? "This works only without filters, or with just the Album filter."
      : running ? "Looking at what is in the photos…"
      : problem ? `Looking at what is in the photos did not work. ${problem}`
      : hint ? hint
      : shown.length ? count(shown.length, "photo") : "No photos found";
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("is-error", problem !== "");
    const meaning = guesses?.understood ? `Looking for: ${guesses.understood}` : "";
    if (understood.textContent !== meaning) understood.textContent = meaning;
    const late = guesses?.waiting ?? 0;
    const note = late ? `${count(late, "photo")} ${late === 1 ? "is" : "are"} still being processed and cannot be found here yet.` : "";
    if (waiting.textContent !== note) waiting.textContent = note;
    retry.hidden = !problem;
    const hadFocus = document.activeElement === more;
    more.hidden = !guesses || guesses.isComplete || problem !== "" || !shown.length || (running && !hadFocus);
    more.setAttribute("aria-disabled", String(running));
    if (hadFocus && more.hidden) status.focus({ preventScroll: true });
    onChange();
  }

  function showPhotos(photos: readonly FavoritePhoto[]): void {
    const ids = photos.map(({ id }) => id);
    const isLonger = shown.every((id, index) => id === ids[index]);
    if (isLonger && ids.length === shown.length) return;
    if (!isLonger) {
      list.replaceChildren();
      tiles.clear();
    }
    for (const photo of photos.slice(tiles.size)) {
      const tile = photoTile(photo, { load, onclick: () => onOpen(photo.id) });
      tiles.set(photo.id, tile);
      list.append(tile.item);
    }
    shown = ids;
    prune();
  }

  return {
    element,
    start,
    stop,
    /** Shows the guesses that the store still has, or looks for them. */
    begin(query: SearchQuery, reuse: boolean): void {
      aim(query);
      if (!reuse || !found()) {
        start(query);
        return;
      }
      show();
      if (wanted && !hasWanted() && !found()?.isComplete) void run();
      else openWanted();
    },
    refresh: show,
    hasPhotos: (): boolean => !element.hidden && !groups.inert && shown.length > 0,
    photos: (): readonly FavoritePhoto[] => found()?.photos ?? [],
    markFavorite(photoId: string, isFavorite: boolean): void {
      const star = tiles.get(photoId)?.star;
      if (star) star.hidden = !isFavorite;
    },
    goTo(): void {
      heading.scrollIntoView({ block: "start" });
      heading.focus({ preventScroll: true });
    },
  };
}
