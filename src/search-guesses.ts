import { el } from "./dom";
import { GalleryApiError } from "./gallery-api";
import { photoSizes } from "./photo-grid";
import type { GuessedPhoto, GuessQuery, Match, PhotoGuesses } from "./photo-search";
import { photoTile } from "./photo-tile";
import type { LoadThumbnail } from "./photo-tile";
import { preference } from "./preferences";
import { searchAddress, searchQuery } from "./search";
import type { SearchQuery } from "./search";
import type { GalleryStore } from "./store";

/** How often to look further for a photo that was open before the page was reloaded. */
const stepsToWanted = 5;

const count = (total: number, noun: string, nouns = `${noun}s`) => `${total} ${total === 1 ? noun : nouns}`;
const matchNames: Record<Match, string> = { strong: "Strong match", possible: "Possible match", weak: "Weak match" };
const isWeak = ({ match }: GuessedPhoto) => match === "weak";

/** The part of the search page with photos that may show what was typed. It works apart from the search itself. */
export function createGuesses({ store, state, wantedId = "", load, prune, onOpen, onWanted, onChange }: {
  store: GalleryStore;
  /** Outlives the page. */
  state: {
    /** Whether somebody asked for the weak matches too. */
    showsWeak: boolean;
  };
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
  const more = el("button", { type: "button", className: "button", onclick: showMore });
  const about = [
    "These are guesses from what is in the photos. Some will be wrong, and a weak match can still be right.",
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

  function visiblePhotos(): readonly GuessedPhoto[] {
    const photos = found()?.photos ?? [];
    return state.showsWeak ? photos : photos.filter((photo) => !isWeak(photo));
  }

  /** Whether all other matches are on the page. The weak ones come after them. */
  const hasOnlyWeakLeft = (guesses: PhotoGuesses) => guesses.nextMatch === "weak" || guesses.photos.some(isWeak);

  /** Shows more photos, and the weak matches once there are no others. */
  function showMore(): void {
    const guesses = found();
    if (running || !guesses) return;
    const isEnough = !state.showsWeak && guesses.photos.some(isWeak);
    if (hasOnlyWeakLeft(guesses)) state.showsWeak = true;
    if (isEnough) show();
    else void run();
  }

  /** Can wait a moment, because each letter would otherwise cost the service a whole search. */
  function start(query: SearchQuery, delay = 0): void {
    stop();
    aim(query);
    state.showsWeak = false;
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
    if (!id) return;
    if (!visiblePhotos().some((photo) => photo.id === id)) {
      state.showsWeak = true;
      show();
    }
    onWanted(id);
  }

  function show(): void {
    const guesses = found();
    // The previous guesses stay visible until there is something to replace them.
    const isOld = running && !guesses;
    if (!isOld) showPhotos(visiblePhotos());
    groups.inert = isOld;
    element.hidden = !isFiltered && (!target || (!running && !problem && !hint && !guesses?.photos.length && !guesses?.waiting));
    for (const line of about) line.hidden = isFiltered;
    const message = isFiltered ? "This works only without filters, or with just the Album filter."
      : running ? "Looking at what is in the photos…"
      : problem ? `Looking at what is in the photos did not work. ${problem}`
      : hint ? hint
      : guesses?.photos.length ? total(guesses) : "No photos found";
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("is-error", problem !== "");
    const meaning = guesses?.understood ? `Looking for: ${guesses.understood}` : "";
    if (understood.textContent !== meaning) understood.textContent = meaning;
    const late = guesses?.waiting ?? 0;
    const note = late ? `${count(late, "photo")} ${late === 1 ? "is" : "are"} still being processed and cannot be found here yet.` : "";
    if (waiting.textContent !== note) waiting.textContent = note;
    retry.hidden = !problem;
    const hadFocus = document.activeElement === more;
    const hasHidden = !state.showsWeak && guesses?.photos.some(isWeak);
    more.hidden = !guesses?.photos.length || (guesses.isComplete && !hasHidden) || problem !== "" || (running && !hadFocus);
    const label = !guesses || !hasOnlyWeakLeft(guesses) ? "Show more" : state.showsWeak ? "Show more weak matches" : "Show weak matches";
    if (more.textContent !== label) more.textContent = label;
    more.setAttribute("aria-disabled", String(running));
    if (hadFocus && more.hidden) status.focus({ preventScroll: true });
    onChange();
  }

  /** How many photos are on the page. */
  function total(guesses: PhotoGuesses): string {
    const photos = visiblePhotos();
    const weak = photos.filter(isWeak).length;
    const others = photos.length - weak;
    if (others && !weak && hasOnlyWeakLeft(guesses) && !photos.some(({ match }) => match === "strong")) {
      return `${count(others, "photo")}, no strong matches`;
    }
    return [others && count(others, "photo"), weak && count(weak, "weak match", "weak matches")].filter(Boolean).join(" and ")
      || "Only weak matches found";
  }

  function showPhotos(photos: readonly GuessedPhoto[]): void {
    const ids = photos.map(({ id }) => id);
    const isLonger = shown.every((id, index) => id === ids[index]);
    if (isLonger && ids.length === shown.length) return;
    if (!isLonger) {
      list.replaceChildren();
      tiles.clear();
    }
    for (const photo of photos.slice(tiles.size)) {
      const tile = photoTile(photo, { load, onclick: () => onOpen(photo.id), note: photo.match && matchNames[photo.match] });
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
        const { showsWeak } = state;
        start(query);
        state.showsWeak = reuse && showsWeak;
        return;
      }
      show();
      if (wanted && !hasWanted() && !found()?.isComplete) void run();
      else openWanted();
    },
    refresh: show,
    hasPhotos: (): boolean => !element.hidden && !groups.inert && (found()?.photos.length ?? 0) > 0,
    photos: visiblePhotos,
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
