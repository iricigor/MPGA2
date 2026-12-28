import { activityMark } from "./activity-view";
import { el } from "./dom";
import { icon } from "./icons";
import { formatMonth } from "./photo-dates";
import { preference } from "./preferences";
import type { Album } from "./store";

export interface TimelineEntry {
  readonly key: string;
  readonly total: number;
}

interface ShellState {
  /** Albums the user belongs to. */
  readonly albums: readonly Album[];
  readonly onAlbumsPage: boolean;
  readonly hasSearch: boolean;
  readonly onSearchPage: boolean;
  readonly hasFavorites: boolean;
  readonly onFavoritesPage: boolean;
  /** The map and the calendar. */
  readonly hasOverview: boolean;
  readonly onMapPage: boolean;
  readonly onCalendarPage: boolean;
  readonly albumId: string;
  /** Months of the open album, or of all albums elsewhere, in the order they are shown. */
  readonly timeline: readonly TimelineEntry[];
  /** The timeline has an entry for each year instead of each month. */
  readonly timelineByYear?: boolean;
}

/**
 * The gallery sidebar. On narrow screens it becomes a top bar, and its navigation a drawer.
 * The wider layout can be collapsed to a rail, which this browser remembers.
 */
export function createShell(container: HTMLElement, { main, foot, accessButton, storageButton, settingsButton, cover, onAlbums, onSearch, onFavorites, onMap, onCalendar, onAlbum, onPeriod }: {
  main: HTMLElement;
  /** Always visible: the profile button and the health indicator. */
  foot: readonly HTMLElement[];
  accessButton: HTMLElement;
  storageButton: HTMLElement;
  settingsButton: HTMLElement;
  cover: (album: Album) => HTMLElement;
  onAlbums: () => void;
  onSearch: () => void;
  onFavorites: () => void;
  onMap: () => void;
  onCalendar: () => void;
  onAlbum: (id: string) => void;
  onPeriod: (key: string) => void;
}) {
  const narrow = window.matchMedia("(max-width: 720px)");
  const sidebarChoice = preference("sidebar", ["open", "collapsed"], "open");
  let drawerOpen = false;
  let state: ShellState = {
    albums: [], onAlbumsPage: true, hasSearch: false, onSearchPage: false, hasFavorites: false, onFavoritesPage: false,
    hasOverview: false, onMapPage: false, onCalendarPage: false, albumId: "", timeline: [],
  };
  let period = "";
  const yearChoices = new Map<string, boolean>();

  const menu = el("button", { type: "button", className: "menu-button", title: "Menu", onclick: () => toggle() }, icon("menu"));
  menu.setAttribute("aria-label", "Menu");
  menu.setAttribute("aria-controls", "gallery-nav");

  const search = el("button", {
    type: "button", className: "nav-item", hidden: true, onclick: () => choose(onSearch),
  }, el("span", { className: "nav-label" }, "Search"), icon("search"));
  const total = el("span", { className: "nav-count" });
  const allAlbums = el("button", {
    type: "button", className: "nav-item", onclick: () => choose(onAlbums),
  }, el("span", { className: "nav-label" }, "All albums"), total);
  const favorites = el("button", {
    type: "button", className: "nav-item", onclick: () => choose(onFavorites),
  }, el("span", { className: "nav-label" }, "Favorites"), icon("star"));
  const map = el("button", {
    type: "button", className: "nav-item", hidden: true, onclick: () => choose(onMap),
  }, el("span", { className: "nav-label" }, "Map"), icon("map"));
  const calendar = el("button", {
    type: "button", className: "nav-item", hidden: true, onclick: () => choose(onCalendar),
  }, el("span", { className: "nav-label" }, "Calendar"), icon("calendar"));
  const timeline = el("section", { className: "nav-section" });
  const filter = el("input", { type: "search", placeholder: "Filter albums", oninput: () => renderAlbums() });
  filter.setAttribute("aria-label", "Filter albums in the menu");
  const list = el("ul");
  const noMatch = el("p", { className: "nav-empty", hidden: true }, "No match.");
  const albums = el("section", { className: "nav-section" }, el("h2", {}, "Your albums"), filter, list, noMatch);
  const nav = el("nav", { id: "gallery-nav", className: "gallery-nav" }, search, allAlbums, favorites, map, calendar, timeline, albums,
    accessButton, storageButton, settingsButton);
  nav.setAttribute("aria-label", "Gallery");

  const footer = el("div", { className: "gallery-foot" }, ...foot);
  const element = el("div", { className: "gallery-sidebar" },
    el("header", { className: "gallery-header" },
      menu,
      el("span", { className: "gallery-brand" },
        el("img", { className: "app-icon", src: "/favicon-128.png", width: 32, height: 32, alt: "" }),
        "Galleb")),
    nav,
    footer);
  const backdrop = el("div", { className: "drawer-backdrop", hidden: true, onclick: () => closeDrawer(true) });

  function layout(): void {
    const drawer = narrow.matches && drawerOpen;
    const shown = narrow.matches ? drawerOpen : sidebarChoice.value === "open";
    menu.setAttribute("aria-expanded", String(shown));
    nav.hidden = !shown;
    container.classList.toggle("sidebar-hidden", narrow.matches || !shown);
    backdrop.hidden = !drawer;
    // The page behind an open drawer is covered, so keep focus out of it.
    main.inert = footer.inert = drawer;
  }

  function toggle(): void {
    if (narrow.matches) {
      if (drawerOpen) closeDrawer(true);
      else {
        drawerOpen = true;
        layout();
        (search.hidden ? allAlbums : search).focus();
      }
      return;
    }
    sidebarChoice.value = sidebarChoice.value === "open" ? "collapsed" : "open";
    layout();
  }

  function closeDrawer(returnFocus: boolean): void {
    if (!drawerOpen) return;
    drawerOpen = false;
    layout();
    if (returnFocus) menu.focus();
  }

  function choose(action: () => void): void {
    closeDrawer(false);
    action();
  }

  const onWidthChange = () => { drawerOpen = false; layout(); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && drawerOpen) closeDrawer(true);
  };
  narrow.addEventListener("change", onWidthChange);
  document.addEventListener("keydown", onKeyDown);
  storageButton.addEventListener("click", () => closeDrawer(false));
  // These pages can show at once, so they must be reachable again before they take the focus.
  for (const button of [accessButton, settingsButton]) button.addEventListener("click", () => closeDrawer(false), { capture: true });

  function renderAlbums(): void {
    const query = filter.hidden ? "" : filter.value.trim().toLocaleLowerCase();
    const shown = state.albums.filter(({ title }) => title.toLocaleLowerCase().includes(query))
      .sort((a, b) => a.title.localeCompare(b.title));
    list.replaceChildren(...shown.map((album) => {
      const item = el("button", {
        type: "button", className: "nav-item", onclick: () => choose(() => onAlbum(album.id)),
      }, cover(album), el("span", { className: "nav-label" }, album.title), ...activityMark(album),
      el("span", { className: "nav-count" }, String(album.photoCount ?? album.photos.length)));
      item.dataset.nav = `album-${album.id}`;
      if (album.id === state.albumId) item.setAttribute("aria-current", "page");
      return el("li", {}, item);
    }));
    noMatch.hidden = !query || shown.length > 0;
  }

  function periodButton({ key, total: items }: TimelineEntry): HTMLElement {
    const label = !key ? "No date yet" : state.timelineByYear ? key : key.length < 7 ? "Month not known" : formatMonth(key);
    const button = el("button", {
      type: "button", className: "nav-item", onclick: () => choose(() => onPeriod(key)),
    }, el("span", { className: "nav-label" }, label), el("span", { className: "nav-count" }, String(items)));
    button.dataset.nav = `period-${key}`;
    button.dataset.key = key;
    return button;
  }

  function renderTimeline(): void {
    timeline.hidden = state.timeline.length === 0;
    const years = new Map<string, TimelineEntry[]>();
    for (const entry of state.timeline) {
      const year = entry.key.slice(0, 4);
      years.set(year, [...(years.get(year) ?? []), entry]);
    }
    const current = period.slice(0, 4) || [...years.keys()][0];
    timeline.replaceChildren(el("h2", {}, "Timeline"), ...[...years].map(([year, entries]) => {
      if (!year || state.timelineByYear) return periodButton(entries[0]);
      const choice = `${state.albumId}/${year}`;
      const summary = el("summary", { onclick: () => { yearChoices.set(choice, !details.open); } }, year);
      summary.dataset.nav = `year-${year}`;
      const details = el("details", { open: yearChoices.get(choice) ?? year === current }, summary,
        el("ul", {}, ...entries.map((entry) => el("li", {}, periodButton(entry)))));
      details.dataset.choice = choice;
      details.dataset.year = year;
      return details;
    }));
    markPeriod();
  }

  function markPeriod(): void {
    for (const button of timeline.querySelectorAll<HTMLElement>("[data-key]")) {
      if (period && button.dataset.key === period) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
  }

  layout();
  return {
    elements: [element, backdrop] as const,

    update(next: ShellState): void {
      const focused = document.activeElement instanceof HTMLElement && nav.contains(document.activeElement)
        ? document.activeElement.dataset.nav : undefined;
      if (next.albumId !== state.albumId) period = "";
      state = next;
      menu.hidden = false;
      layout();
      total.textContent = String(next.albums.length);
      search.hidden = !next.hasSearch;
      favorites.hidden = !next.hasFavorites;
      map.hidden = calendar.hidden = !next.hasOverview;
      for (const [button, isOpen] of [
        [search, next.onSearchPage], [allAlbums, next.onAlbumsPage], [favorites, next.onFavoritesPage],
        [map, next.onMapPage], [calendar, next.onCalendarPage],
      ] as const) {
        if (isOpen) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
      }
      albums.hidden = next.albums.length === 0;
      // The search page finds albums too. Only an older service without it needs the filter.
      filter.hidden = next.hasSearch || next.albums.length < 6;
      renderAlbums();
      renderTimeline();
      if (focused) nav.querySelector<HTMLElement>(`[data-nav="${CSS.escape(focused)}"]`)?.focus();
    },

    /** Marks the month being looked at. */
    setPeriod(key: string): void {
      if (key === period) return;
      period = key;
      const year = key.slice(0, 4);
      for (const details of timeline.querySelectorAll("details")) {
        if (!yearChoices.has(details.dataset.choice!) && year) details.open = details.dataset.year === year;
      }
      markPeriod();
    },

    /** Leaves only the brand, for people who may not see any album. */
    lock(): void {
      drawerOpen = false;
      layout();
      menu.hidden = nav.hidden = true;
      container.classList.add("sidebar-hidden");
    },

    dispose(): void {
      narrow.removeEventListener("change", onWidthChange);
      document.removeEventListener("keydown", onKeyDown);
      container.classList.remove("sidebar-hidden");
    },
  };
}