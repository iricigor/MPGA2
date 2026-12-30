import { albumDateLabel, albumRow } from "./albums-view";
import { el } from "./dom";
import { field } from "./forms";
import { icon } from "./icons";
import { byPeriod } from "./photo-dates";
import type { BestDate } from "./photo-dates";
import { createPhotoGrid } from "./photo-grid";
import {
  activeFilters, fold, isEmptyQuery, joinChoices, matchingAlbums, searchAddress, searchQuery, withoutFilters,
} from "./search";
import type { AlbumPerson, SearchChoices, SearchField, SearchQuery } from "./search";
import { createGuesses } from "./search-guesses";
import type { Album, FavoritePhoto, GalleryStore, MediaLink, Uploader } from "./store";

/** How many results to collect before waiting for "Show more results". */
const pageSize = 100;
const albumsAtFirst = 6;

interface Place {
  readonly photoId: string;
  /** Where it was in the window. */
  readonly top: number;
  /** Among the guesses. */
  readonly isGuess: boolean;
}

/** Outlives the page, so that going back leads to the same place in the same results. */
export interface SearchState {
  /** The latest search, whose results the store still has. Without it, the page searches anew. */
  address: string;
  goal: number;
  place?: Place;
  filtersOpen: boolean;
  /** Whether the weak matches among the guesses are visible too. */
  showsWeak: boolean;
}

const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? "" : "s"}`;
const personName = ({ name, isSelf }: Uploader) => isSelf ? `${name} (you)` : name;

/** The search page: one field, filters, and the albums and photos that were found. */
export function createSearchView({
  store, state, query: opened, wantedId = "", wantsGuess = false, cover, load, prune, dateOf,
  onQuery, onOpen, onOpenGuess, onWanted, onWantedGuess, onAlbum, onPeriod, onResults,
}: {
  store: GalleryStore;
  state: SearchState;
  query: SearchQuery;
  /** A photo that was open before the page was reloaded. The search goes on until it is found. */
  wantedId?: string;
  /** Whether that photo was one of the guesses. */
  wantsGuess?: boolean;
  cover: (album: Album) => HTMLElement;
  /** Loads a thumbnail once it comes near the visible area. */
  load: (image: HTMLImageElement, link: MediaLink, failed: (message: string) => void) => void;
  /** Forgets thumbnails that have left the page. */
  prune: () => void;
  dateOf: (photo: FavoritePhoto) => BestDate | undefined;
  /** Reports a change of the address. Typing replaces it, so that Back does not go through every letter. */
  onQuery: (query: SearchQuery, replace: boolean) => void;
  onOpen: (photoId: string, slideshow?: boolean) => void;
  onOpenGuess: (photoId: string) => void;
  onWanted: (photoId: string) => void;
  onWantedGuess: (photoId: string) => void;
  onAlbum: (id: string) => void;
  onPeriod: (key: string) => void;
  onResults: () => void;
}) {
  let query = opened;
  let wanted = wantsGuess ? "" : wantedId;
  let grid: ReturnType<typeof createPhotoGrid> | undefined;
  let photos: readonly FavoritePhoto[] = [];
  let shownPhotos = "";
  let latestRun = 0;
  let running = false;
  let problem = "";
  let typing = 0;
  let choices: SearchChoices = joinChoices();
  let choicesFor: string | undefined;
  const covers = new Map<string, HTMLElement>();
  const memberAlbums = () => store.albums().filter(({ role }) => role !== null);

  // The one search field.

  const text = el("input", {
    type: "search", value: query.q, maxLength: 200, autocomplete: "off",
    oninput: () => {
      window.clearTimeout(typing);
      typing = window.setTimeout(useText, 300);
    },
  });
  text.setAttribute("enterkeyhint", "search");
  const filtersButton = el("button", {
    type: "button", className: "button", onclick: () => { state.filtersOpen = panel.hidden; showPanel(); },
  }, "Filters");
  const form = el("form", {
    className: "search-form",
    onsubmit: (event) => {
      event.preventDefault();
      useText();
      // Makes room for the results where the keyboard covers half of the screen.
      if (window.matchMedia("(pointer: coarse)").matches) text.blur();
    },
  }, field("Search photos and albums", text), filtersButton);
  form.setAttribute("role", "search");

  const useText = () => apply({}, true);

  /** A connected person can stay selected while the search moves to another of their albums. */
  function chooseAlbum(id: string): void {
    const known = findPerson(query.person);
    const hasPart = (person: AlbumPerson) => id === "" || person.albumId === id || person.people?.some(({ albumId }) => albumId === id);
    apply({ album: id, ...(id && known && !hasPart(known) && { person: "" }) });
  }

  /** Changes a part of the query. What was typed last counts, even if it was not searched yet. */
  function apply(changes: Partial<SearchQuery>, replace = false): void {
    window.clearTimeout(typing);
    const next = searchQuery({ ...query, q: text.value, ...changes });
    const isNew = searchAddress(next) !== searchAddress(query);
    if (isNew) onQuery(next, replace);
    change(next);
  }

  function change(next: SearchQuery): void {
    window.clearTimeout(typing);
    query = next;
    if (text.value.trim() !== query.q) text.value = query.q;
    showControls();
    if (searchAddress(query) === state.address) return;
    start();
    guesses.start(query, 400);
  }

  // Filters.

  const missing: Partial<Record<SearchField, string>> = { album: "Album not found", uploader: "One person", person: "One person" };
  const options = (name: SearchField & ("album" | "uploader" | "person" | "tag" | "camera")) => {
    const select = el("select", {
      onchange: () => { if (name === "album") chooseAlbum(select.value); else apply({ [name]: select.value }); },
    });
    let shown = "";
    return {
      select,
      fill(any: string, known: readonly (readonly [value: string, label: string, aliases?: readonly string[]])[]): void {
        const wantedValue = fold(query[name]);
        const used = known.find(([value, , aliases]) =>
          fold(value) === wantedValue || aliases?.some((alias) => fold(alias) === wantedValue));
        // The address can ask for something that is not in the list, or not yet.
        const all = !query[name] || used ? known
          : [[query[name], missing[name] ?? query[name]] as const, ...known];
        const next = JSON.stringify(all);
        if (next !== shown) {
          shown = next;
          select.replaceChildren(el("option", { value: "" }, any), ...all.map(([value, label]) => el("option", { value }, label)));
        }
        select.value = used?.[0] ?? query[name];
      },
    };
  };
  const day = (name: "from" | "to") => {
    const input = el("input", {
      type: "date", min: "1800-01-01", max: "2199-12-31",
      // A year that is still being typed is out of range.
      onchange: () => { if (input.validity.valid) apply({ [name]: input.value }); },
    });
    return input;
  };
  const mark = (name: "location" | "favorite") => {
    const input = el("input", { type: "checkbox", onchange: () => apply({ [name]: input.checked ? "1" : "" }) });
    return input;
  };
  const album = options("album");
  const uploader = options("uploader");
  const person = options("person");
  const tag = options("tag");
  const camera = options("camera");
  const from = day("from");
  const to = day("to");
  const location = mark("location");
  const favorite = mark("favorite");
  const choicesStatus = el("p", { className: "muted" });
  choicesStatus.setAttribute("role", "status");
  const choicesRetry = el("button", {
    type: "button", className: "button", hidden: true, onclick: () => { filtersButton.focus(); void loadChoices(); },
  }, "Retry");
  const panel = el("div", { id: "search-filters", className: "search-filters" },
    field("Album", album.select),
    field("Taken from", from),
    field("Taken until", to),
    field("Added by", uploader.select),
    ...(memberAlbums().some(({ faces }) => faces) ? [field("Person in the photo", person.select)] : []),
    field("Tag", tag.select),
    field("Camera", camera.select),
    el("label", { className: "check-field" }, location, "Has a location"),
    ...(store.hasFavorites?.() ?? true ? [el("label", { className: "check-field" }, favorite, "My favorites")] : []),
    el("div", { className: "search-choices" }, choicesStatus, choicesRetry));
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Filters");
  filtersButton.setAttribute("aria-controls", panel.id);

  function showPanel(): void {
    panel.hidden = !state.filtersOpen;
    filtersButton.setAttribute("aria-expanded", String(state.filtersOpen));
    if (state.filtersOpen) void loadChoices();
  }

  /** Fills the lists step by step, because the service has to read every photo for them. */
  async function loadChoices(): Promise<void> {
    const albumId = query.album;
    if (choicesFor === albumId) return;
    choicesFor = albumId;
    choices = joinChoices();
    choicesRetry.hidden = true;
    choicesStatus.textContent = "Loading what you can choose…";
    try {
      for await (const known of store.searchChoices(albumId)) {
        if (choicesFor !== albumId) return;
        choices = known;
        showControls();
      }
      choicesStatus.textContent = "";
    } catch (reason) {
      if (choicesFor !== albumId) return;
      choicesFor = undefined;
      choicesStatus.textContent = `Some choices are missing. ${reason instanceof Error ? reason.message : "Please retry."}`;
      choicesRetry.hidden = false;
    }
  }

  const albumTitle = (id: string) => memberAlbums().find((candidate) => candidate.id === id)?.title;
  let lastPerson: AlbumPerson | undefined;
  /** Also while the choices of another album are still loading. */
  function findPerson(id: string): AlbumPerson | undefined {
    const known = choices.people.find((candidate) =>
      candidate.id === id || candidate.groupId === id || candidate.people?.some((part) => part.id === id));
    if (known) lastPerson = known;
    return known ?? (lastPerson?.id === id || lastPerson?.groupId === id ||
      lastPerson?.people?.some((part) => part.id === id) ? lastPerson : undefined);
  }
  /** Connected people use the chosen album's name there, otherwise the name on their person page. */
  const taggedName = (person: AlbumPerson) => {
    const local = query.album ? person.people?.find(({ albumId }) => albumId === query.album) : undefined;
    if (query.album) return local?.name ?? person.name;
    if (person.people && new Set(person.people.map(({ albumId }) => albumId)).size > 1) return person.name;
    return `${person.name} (${albumTitle(person.albumId) ?? "Album not found"})`;
  };

  const clearButton = () => el("button", {
    type: "button", className: "button", onclick: () => { text.focus(); apply({ ...withoutFilters(query), q: text.value }); },
  }, "Clear filters");
  const labels = el("ul", { className: "tag-list" });
  labels.setAttribute("aria-label", "Filters in use");
  const clearAll = clearButton();
  const inUse = el("div", { className: "search-labels" }, labels, clearAll);
  let shownLabels = "";

  const usedLabels = () => activeFilters(query, {
    album: albumTitle,
    uploader: (id) => {
      const known = [...choices.uploaders, ...photos.flatMap((photo) => photo.uploader ?? [])].find((person) => person.id === id);
      return known && personName(known);
    },
    person: (id) => {
      const known = findPerson(id);
      return known && taggedName(known);
    },
  });

  function showControls(): void {
    const sorted = [...memberAlbums()].sort((a, b) => a.title.localeCompare(b.title));
    album.fill("All albums", sorted.map(({ id, title }) => [id, title]));
    uploader.fill("Anyone", choices.uploaders.map((person) => [person.id, personName(person)]));
    person.fill("Any person", choices.people.map((known) =>
      [known.id, taggedName(known), [
        ...(known.groupId ? [known.groupId] : []), ...(known.people?.map(({ id }) => id) ?? []),
      ]] as const)
      .sort(([, first], [, second]) => first.localeCompare(second)));
    tag.fill("Any tag", choices.tags.map((value) => [value, value]));
    camera.fill("Any camera", choices.cameras.map((value) => [value, value]));
    if (from.value !== query.from) from.value = query.from;
    if (to.value !== query.to) to.value = query.to;
    location.checked = query.location !== "";
    favorite.checked = query.favorite !== "";
    // The address has only the ID of a person, and the label needs the name.
    if (state.filtersOpen || query.person) void loadChoices();
    showLabels();
  }

  function showLabels(): void {
    const used = usedLabels();
    const next = searchAddress(query) + JSON.stringify(used.map(({ label }) => label));
    if (next === shownLabels) return;
    shownLabels = next;
    const focused = [...labels.querySelectorAll("button")].findIndex((button) => button === document.activeElement);
    inUse.hidden = !used.length;
    clearAll.hidden = used.length < 2;
    labels.replaceChildren(...used.map(({ label, rest }) => {
      const remove = el("button", { type: "button", title: `Remove filter ${label}`, onclick: () => apply({ ...rest, q: text.value }) },
        icon("close"));
      remove.setAttribute("aria-label", `Remove filter ${label}`);
      return el("li", {}, el("span", {}, label), remove);
    }));
    // A removed label passes focus on, so that the next one can be removed too.
    if (focused >= 0) (labels.querySelectorAll("button")[Math.min(focused, used.length - 1)] ?? filtersButton).focus();
  }

  // Results.

  const status = el("p", { tabIndex: -1 });
  status.setAttribute("role", "status");
  const progress = el("p", { className: "muted" });
  const retry = el("button", {
    type: "button", className: "button", onclick: () => { status.focus(); void run(); },
  }, "Retry");
  const albumRows = el("ul", { className: "album-list" });
  const moreAlbums = el("button", {
    type: "button", className: "button",
    onclick: () => {
      const hidden = [...albumRows.querySelectorAll<HTMLElement>("li[hidden]")];
      for (const row of hidden) row.hidden = false;
      moreAlbums.hidden = true;
      hidden[0]?.querySelector("button")?.focus();
    },
  });
  const albums = el("section", { className: "search-albums" }, el("h2", {}, "Albums"), albumRows, moreAlbums);
  const results = el("div", { className: "search-results" });
  const more = el("button", {
    type: "button", className: "button", onclick: () => { if (!running) findMore(); },
  }, "Show more results");
  const slideshow = el("button", {
    type: "button", className: "button", hidden: true,
    onclick: () => { if (photos.length) onOpen(photos[0].id, true); },
  }, "Slideshow");
  const guesses = createGuesses({
    store, state, wantedId: wantsGuess ? wantedId : "", load, prune, onOpen: onOpenGuess, onWanted: onWantedGuess,
    onChange: showWayToGuesses,
  });
  const toGuesses = el("button", {
    type: "button", className: "button quiet", hidden: true, onclick: () => guesses.goTo(),
  }, "See photos that may match");

  /** The guesses are below the results, which can be long. */
  function showWayToGuesses(): void {
    toGuesses.hidden = !photos.length || !guesses.hasPhotos();
  }

  function coverOf(found: Album): HTMLElement {
    const known = covers.get(found.id);
    // An image that left the page before it was loaded never loads.
    if (known && !known.matches("img:not([src])")) return known;
    const element = cover(found);
    covers.set(found.id, element);
    return element;
  }

  function showAlbums(): void {
    const found = matchingAlbums(store.albums(), query, albumDateLabel);
    const focused = albumRows.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.albumId : undefined;
    albums.hidden = !found.length;
    moreAlbums.hidden = found.length <= albumsAtFirst;
    moreAlbums.textContent = `Show all ${found.length} albums`;
    albumRows.replaceChildren(...found.map((item, index) =>
      el("li", { hidden: index >= albumsAtFirst }, albumRow(item, coverOf(item), onAlbum))));
    if (focused) albumRows.querySelector<HTMLElement>(`[data-album-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  function start(): void {
    state.address = searchAddress(query);
    state.goal = pageSize;
    state.place = undefined;
    showAlbums();
    if (isEmptyQuery(query)) {
      latestRun++;
      running = false;
      problem = "";
      showResults();
      return;
    }
    // The previous results stay visible until there is something to replace them.
    results.inert = true;
    void run(query);
  }

  function findMore(): void {
    state.goal = photos.length + pageSize;
    void run();
  }

  /** Searches step by step until there is enough to look at. */
  async function run(first?: SearchQuery): Promise<void> {
    const current = ++latestRun;
    running = true;
    problem = "";
    try {
      for (let next = first; ; next = undefined) {
        const step = store.search(next);
        showProgress();
        await step;
        if (current !== latestRun) return;
        const { photos: found, isComplete } = store.found();
        if (isComplete || (found.length >= state.goal && !wanted)) break;
        showResults();
      }
    } catch (reason) {
      if (current !== latestRun) return;
      problem = reason instanceof Error ? reason.message : "Please retry.";
    }
    running = false;
    showResults();
    wanted = "";
  }

  function showResults(isRefresh = false): void {
    const found = isEmptyQuery(query) ? [] : store.found().photos;
    photos = byPeriod(found, dateOf).flatMap(({ items }) => items);
    const next = photos.map((photo) => `${photo.id} ${dateOf(photo)?.value}`).join();
    if (!next || next !== shownPhotos) showPhotos(isRefresh);
    shownPhotos = next;
    results.inert = false;
    slideshow.hidden = photos.length < 2;
    showProgress();
    showLabels();
    onResults();
    grid?.reportPeriod();
    if (wanted && photos.some(({ id }) => id === wanted)) {
      const id = wanted;
      wanted = "";
      onWanted(id);
    }
  }

  function showPhotos(isRefresh: boolean): void {
    const focused = document.activeElement instanceof HTMLElement && results.contains(document.activeElement)
      ? document.activeElement.dataset.photoId : undefined;
    const place = currentPlace();
    const position = window.scrollY;
    grid?.dispose();
    grid = undefined;
    if (photos.length) {
      const dates = new Map(photos.map((photo) => [photo.id, dateOf(photo)]));
      grid = createPhotoGrid({
        photos,
        dateOf: ({ id }) => dates.get(id),
        canEdit: false,
        selection: { active: false, ids: new Set(), promptDismissed: true },
        load,
        prune,
        onOpen,
        onChangeDate: () => {},
        onPeriod,
      });
      results.replaceChildren(grid.element);
      grid.layOut();
    } else results.replaceChildren(...withoutPhotos());
    prune();
    // The first photo in the window can be the one that lost its star, and with it its place among the favorites.
    if (place && !goTo(place) && isRefresh) window.scrollTo({ top: position, behavior: "instant" });
    if (focused) buttonOf(focused)?.focus({ preventScroll: true });
  }

  function withoutPhotos(): HTMLElement[] {
    if (isEmptyQuery(query)) {
      return [el("p", { className: "empty-state" }, "Type a word or choose a filter. The search covers album titles, file names, " +
        "captions, tags and cameras in all your albums. Capital letters and accents make no difference.")];
    }
    if (running || problem || !store.found().isComplete) return [];
    const used = usedLabels();
    const words = query.q ? [`“${query.q}”`] : [];
    return [el("div", { className: "empty-state" },
      el("p", {}, `Searched ${query.album ? "" : "all your albums "}for ${[...words, ...used.map(({ label }) => label)].join(" · ")}.`),
      used.length ? clearButton()
        : el("button", { type: "button", className: "button", onclick: () => { text.focus(); text.value = ""; apply({}); } }, "Clear the search"))];
  }

  function showProgress(): void {
    const { checked, isComplete } = store.found();
    const idle = isEmptyQuery(query);
    const total = memberAlbums().filter(({ id }) => !query.album || id === query.album)
      .reduce((sum, { photoCount, photos: inAlbum }) => sum + (photoCount ?? inAlbum.length), 0);
    const from = `${count(photos.length, "photo")} from ${count(new Set(photos.map(({ albumId }) => albumId)).size, "album")}`;
    const message = idle ? "" : running ? "Searching…" : problem ? `The search stopped. ${problem}`
      : !photos.length ? "No photos found" : isComplete ? from : `${from} so far`;
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("is-error", problem !== "");
    // Photos can be added while the search runs.
    progress.textContent = idle || isComplete || !total ? "" : `${Math.min(checked, total)} of ${count(total, "photo")} checked`;
    retry.hidden = !problem;
    const hadFocus = document.activeElement === more;
    more.hidden = idle || isComplete || problem !== "" || !photos.length || (running && !hadFocus);
    more.setAttribute("aria-disabled", String(running));
    if (hadFocus && more.hidden) status.focus({ preventScroll: true });
    showWayToGuesses();
  }

  const buttonOf = (photoId: string, isGuess = false): HTMLElement | null | undefined =>
    isGuess ? guesses.element.querySelector<HTMLElement>(`[data-photo-id="${CSS.escape(photoId)}"]`) : grid?.buttonOf(photoId);

  /** The first photo in the window, or nothing at the top of the page. */
  function currentPlace(): Place | undefined {
    if (!window.scrollY) return undefined;
    // The photos here may not be on the page yet.
    grid?.layOut();
    for (const list of [results, guesses.element]) {
      for (const button of list.querySelectorAll<HTMLElement>("[data-photo-id]")) {
        const { top, bottom } = button.getBoundingClientRect();
        if (bottom > 0) return { photoId: button.dataset.photoId!, top, isGuess: list !== results };
      }
    }
    return undefined;
  }

  function goTo({ photoId, top, isGuess }: Place): boolean {
    const button = buttonOf(photoId, isGuess);
    if (button) window.scrollBy({ top: button.getBoundingClientRect().top - top, behavior: "instant" });
    return Boolean(button);
  }

  /** Goes to where the person was before leaving, if there is such a place. */
  const restore = (): boolean => state.place !== undefined && goTo(state.place);
  showPanel();

  return {
    nodes: [form, panel, inUse, el("div", { className: "search-status" }, status, progress, retry, toGuesses), albums, results, more,
      guesses.element] as const,
    slideshow,
    /** Begins once the page is in the document. */
    begin(): void {
      showControls();
      if (state.address !== searchAddress(query)) {
        start();
        guesses.begin(query, false);
        return;
      }
      showAlbums();
      showResults();
      guesses.begin(query, true);
      restore();
      const { photos: found, isComplete } = store.found();
      if (!isEmptyQuery(query) && !isComplete && (found.length < state.goal || wanted)) void run();
    },
    restore,
    /** Another query from the browser's history. */
    change,
    /** Shows changes made in the viewer, such as a removed star. */
    refresh(): void {
      showResults(true);
      guesses.refresh();
    },
    /** Shows what became known about the albums, such as the dates of their covers. */
    refreshAlbums: showAlbums,
    photos: () => photos,
    /** The best first. */
    guesses: guesses.photos,
    focus: () => text.focus(),
    jump: (key: string): void => grid?.jump(key),
    buttonOf: (photoId: string) => grid?.buttonOf(photoId),
    markFavorite(photoId: string, isFavorite: boolean): void {
      grid?.markFavorite(photoId, isFavorite);
      guesses.markFavorite(photoId, isFavorite);
    },
    /** Finds more before the viewer runs out of photos. */
    follow(photoId: string): void {
      const index = photos.findIndex(({ id }) => id === photoId);
      if (!running && !problem && !store.found().isComplete && index >= photos.length - 5) findMore();
    },
    dispose(): void {
      window.clearTimeout(typing);
      state.place = currentPlace();
      guesses.stop();
      latestRun++;
      choicesFor = undefined;
      grid?.dispose();
    },
  };
}
