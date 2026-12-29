import { activityMark } from "./activity-view";
import { el } from "./dom";
import { icon } from "./icons";
import type { IconName } from "./icons";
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

/** Pages of the gallery have periods of their own, so a period says nothing about the next page. */
const pageOf = (state: ShellState): string => [state.albumId, state.timelineByYear, state.onAlbumsPage, state.onSearchPage,
  state.onFavoritesPage, state.onMapPage, state.onCalendarPage].join();

/** Marks a control as the current one, or not. */
function mark(control: HTMLElement, current: "page" | "true" | false): void {
  if (current) control.setAttribute("aria-current", current);
  else control.removeAttribute("aria-current");
}

/**
 * The gallery sidebar. Its main links and its tools stay in place, while the foldable sections
 * between them share the height that is left and scroll on their own. On narrow screens it becomes
 * a top bar, and its navigation a drawer. The wider layout can be collapsed to a rail. This browser
 * remembers that, and the folded sections.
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
  /** The month being looked at. Photos without a date have an empty one. */
  let period: string | undefined;
  const yearChoices = new Map<string, boolean>();

  const menu = el("button", { type: "button", className: "menu-button", title: "Menu", onclick: () => toggle() }, icon("menu"));
  menu.setAttribute("aria-label", "Menu");
  menu.setAttribute("aria-controls", "gallery-nav");

  function link(label: string, sign: IconName, action: () => void, ...details: HTMLElement[]): HTMLButtonElement {
    return el("button", { type: "button", className: "nav-item", onclick: () => choose(action) },
      icon(sign), el("span", { className: "nav-label" }, label), ...details);
  }

  /** A titled part of the menu that folds away. Its `list` scrolls when there is not enough room for all of it. */
  function foldable(name: string, title: string, sign: IconName, list: HTMLElement, ...above: HTMLElement[]) {
    const choice = preference(`nav-${name}`, ["open", "folded"], "open");
    const count = el("span", { className: "nav-count" });
    const button = el("button", {
      type: "button", className: "nav-fold",
      onclick: () => {
        choice.value = choice.value === "open" ? "folded" : "open";
        fold();
        fit();
        showCurrent(scroller);
      },
    }, icon(sign), el("span", { className: "nav-fold-title" }, title), count, icon("next"));
    const scroller = el("div", { className: "nav-scroll" }, list);
    const body = el("div", { id: `gallery-nav-${name}`, className: "nav-body" }, ...above, scroller);
    button.setAttribute("aria-controls", body.id);
    function fold(): void {
      body.hidden = choice.value === "folded";
      button.setAttribute("aria-expanded", String(!body.hidden));
    }
    fold();
    return { element: el("section", { className: "nav-section", hidden: true }, el("h2", {}, button), body), scroller, count };
  }

  const search = link("Search", "search", onSearch);
  const total = el("span", { className: "nav-count" });
  const allAlbums = link("All albums", "grid", onAlbums, total);
  const favorites = link("Favorites", "star", onFavorites);
  const map = link("Map", "map", onMap);
  const calendar = link("Calendar", "calendar", onCalendar);
  search.hidden = map.hidden = calendar.hidden = true;
  const links = el("div", { className: "nav-links" }, search, allAlbums, favorites, map, calendar);

  const periods = el("ul", { className: "nav-timeline" });
  const timeline = foldable("timeline", "Timeline", "timeline", periods);
  const filter = el("input", { type: "search", placeholder: "Filter albums", oninput: () => { renderAlbums(); fit(); } });
  filter.setAttribute("aria-label", "Filter albums in the menu");
  const list = el("ul", { className: "nav-albums" });
  const noMatch = el("p", { className: "nav-empty", hidden: true }, "No match.");
  const albums = foldable("albums", "Your albums", "albums", list, filter, noMatch);
  const sections = [timeline, albums];

  const tools = el("div", { className: "nav-tools" }, accessButton, storageButton, settingsButton);
  const nav = el("nav", { id: "gallery-nav", className: "gallery-nav" }, links,
    el("div", { className: "nav-sections" }, ...sections.map(({ element }) => element)), tools);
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

  /**
   * Sections normally scroll on their own. In a low window or with enlarged text they would show
   * hardly anything, so there the whole menu scrolls instead.
   */
  function fit(): void {
    if (!nav.clientHeight) return;
    const scrolled = nav.scrollTop;
    nav.classList.remove("nav-flows");
    const leastRows = 2 * allAlbums.offsetHeight;
    const isTight = sections.some(({ element, scroller }) => element.scrollHeight > element.clientHeight + 1
      || scroller.clientHeight + 1 < Math.min(scroller.scrollHeight, leastRows));
    nav.classList.toggle("nav-flows", isTight);
    nav.scrollTop = scrolled;
  }

  /** Scrolls only the section itself, and no further than needed to show the item and a little around it. */
  function show(scroller: HTMLElement, item: HTMLElement | null): void {
    if (!item || !scroller.clientHeight) return;
    const frame = scroller.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    const around = Math.max(0, Math.min(allAlbums.offsetHeight, (frame.height - box.height) / 2));
    const above = box.top - around - frame.top;
    const below = box.bottom + around - frame.bottom;
    if (above < 0) scroller.scrollTop += above;
    else if (below > 0) scroller.scrollTop += Math.min(above, below);
  }

  function showCurrent(...scrollers: HTMLElement[]): void {
    for (const scroller of scrollers) show(scroller, scroller.querySelector<HTMLElement>("[aria-current]"));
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
  // Notices the menu being opened, another window size, enlarged text, and links that appear or go.
  const sizes = new ResizeObserver(() => {
    fit();
    showCurrent(...sections.map(({ scroller }) => scroller));
  });
  for (const part of [nav, links, tools]) sizes.observe(part);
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
      mark(item, album.id === state.albumId && "page");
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
    timeline.element.hidden = state.timeline.length === 0;
    const years = new Map<string, TimelineEntry[]>();
    for (const entry of state.timeline) {
      const year = entry.key.slice(0, 4);
      years.set(year, [...(years.get(year) ?? []), entry]);
    }
    const dated = years.size - Number(years.has(""));
    timeline.count.textContent = !dated ? "" : dated === 1 ? "1 year" : `${dated} years`;
    const current = period?.slice(0, 4) || [...years.keys()][0];
    periods.replaceChildren(...[...years].map(([year, entries]) => {
      if (!year || state.timelineByYear) return el("li", {}, periodButton(entries[0]));
      const choice = `${state.albumId}/${year}`;
      let isChosen = false;
      const summary = el("summary", { onclick: () => { isChosen = true; yearChoices.set(choice, !details.open); } },
        el("span", { className: "nav-label" }, year), icon("next"));
      summary.dataset.nav = `year-${year}`;
      const details = el("details", {
        open: yearChoices.get(choice) ?? year === current,
        ontoggle: () => {
          markPeriod();
          fit();
          if (isChosen && details.open) show(timeline.scroller, details);
          isChosen = false;
        },
      }, summary, el("ul", {}, ...entries.map((entry) => el("li", {}, periodButton(entry)))));
      details.dataset.choice = choice;
      details.dataset.year = year;
      return el("li", {}, details);
    }));
    markPeriod();
  }

  /** Marks the current month, and its year. The year stands in for a month that it hides or does not have. */
  function markPeriod(): void {
    for (const button of periods.querySelectorAll<HTMLElement>("[data-key]")) {
      mark(button, button.dataset.key === period && "true");
    }
    for (const details of periods.querySelectorAll("details")) {
      const isCurrent = !!period && details.dataset.year === period.slice(0, 4);
      details.classList.toggle("is-current", isCurrent);
      mark(details.querySelector("summary")!, isCurrent && !(details.open && details.querySelector("ul [aria-current]")) && "true");
    }
  }

  layout();
  return {
    elements: [element, backdrop] as const,

    update(next: ShellState): void {
      const focused = document.activeElement instanceof HTMLElement && nav.contains(document.activeElement)
        ? document.activeElement.dataset.nav : undefined;
      const isNewPage = pageOf(next) !== pageOf(state);
      const scrolled = sections.map(({ scroller }) => scroller.scrollTop);
      if (isNewPage) period = undefined;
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
      ] as const) mark(button, isOpen && "page");
      albums.element.hidden = next.albums.length === 0;
      albums.count.replaceChildren(String(next.albums.length),
        el("span", { className: "visually-hidden" }, next.albums.length === 1 ? " album" : " albums"));
      // The search page finds albums too. Only an older service without it needs the filter.
      filter.hidden = next.hasSearch || next.albums.length < 6;
      renderAlbums();
      renderTimeline();
      fit();
      sections.forEach(({ scroller }, index) => { scroller.scrollTop = scrolled[index]; });
      if (isNewPage) showCurrent(...sections.map(({ scroller }) => scroller));
      if (focused) nav.querySelector<HTMLElement>(`[data-nav="${CSS.escape(focused)}"]`)?.focus();
    },

    /** Marks the month being looked at. */
    setPeriod(key: string): void {
      if (key === period) return;
      period = key;
      const year = key.slice(0, 4);
      for (const details of periods.querySelectorAll("details")) {
        if (!yearChoices.has(details.dataset.choice!) && year) details.open = details.dataset.year === year;
      }
      markPeriod();
      fit();
      showCurrent(timeline.scroller);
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
      sizes.disconnect();
      container.classList.remove("sidebar-hidden");
    },
  };
}