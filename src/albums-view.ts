import { activityMark } from "./activity-view";
import { el } from "./dom";
import type { Child } from "./dom";
import { field, segmented } from "./forms";
import { icon } from "./icons";
import { periodJump, showPeriod } from "./period-jump";
import { albumDate, byPeriod, formatDate } from "./photo-dates";
import { preference } from "./preferences";
import type { Album } from "./store";

const layouts = ["list", "grid", "timeline"] as const;
const sorts = ["newest", "oldest", "name"] as const;

const joinDetails = (...details: (string | undefined)[]) => details.filter(Boolean).join(" · ");
const photoTotal = (album: Album) => {
  const total = album.photoCount ?? album.photos.length;
  return total === 0 ? "No\u00a0photos" : `${total}\u00a0photo${total === 1 ? "" : "s"}`;
};

/** Marks an album of several photos as a small pile, and clips its cover while that grows on hover. */
const pile = (album: Album, cover: HTMLElement) => {
  const total = album.photoCount ?? album.photos.length;
  return el("span", { className: `album-pile${total > 2 ? " is-deep" : total > 1 ? " is-pair" : ""}` },
    el("span", { className: "album-frame" }, cover));
};

/** The album date as precisely as it is known. A date we only inferred is never shown as a day. */
export function albumDateLabel(album: Album): string {
  const best = albumDate(album);
  if (!best) return "";
  if (best.source === "album") return formatDate(best.value);
  const month = formatDate(best.value.slice(0, 7));
  return best.source === "uploaded" || best.source === "created" ? `Added ${month}` : month;
}

function openButton(album: Album, className: string, onOpen: (id: string) => void, ...children: Child[]): HTMLElement {
  const button = el("button", { type: "button", className, onclick: () => onOpen(album.id) }, ...children);
  button.dataset.albumId = album.id;
  return button;
}

const albumText = (album: Album, ...details: (string | undefined)[]) => el("span", { className: "album-text" },
  el("span", { className: "album-title" }, album.title, ...activityMark(album)),
  el("span", { className: "album-meta" }, joinDetails(...details)));

/** Stands in for the albums. The styles show it only once loading takes noticeably long. */
export function loadingAlbums(): HTMLElement {
  const isList = preference("albums-view", layouts, "list").value === "list";
  const placeholder = el("ul", { className: `album-skeletons ${isList ? "album-list" : "album-grid"}` },
    ...Array.from({ length: isList ? 6 : 8 }, () => el("li", {}, el("span"), el("span"))));
  placeholder.setAttribute("aria-hidden", "true");
  return placeholder;
}

/** An album of the signed-in person as one line of a list. */
export const albumRow = (album: Album, cover: HTMLElement, onOpen: (id: string) => void): HTMLElement =>
  openButton(album, "album-row", onOpen,
    pile(album, cover),
    albumText(album, albumDateLabel(album), album.location, photoTotal(album)),
    ...(album.role ? [el("span", { className: "album-role" }, album.role)] : []),
    icon("next"));

/** The albums page: one collection shown as a list, a grid or a timeline. */
export function createAlbumsView({ albums, state, hasSearch, canCreate, cover, onOpen, onCopyLink, onCreate }: {
  albums: () => readonly Album[];
  /** Outlives this page, so a search is still there after visiting an album. */
  state: { query: string };
  /** The search page finds albums too. Only an older service without it needs a search field here. */
  hasSearch: boolean;
  canCreate: boolean;
  cover: (album: Album) => HTMLElement;
  onOpen: (id: string) => void;
  onCopyLink: (id: string) => void;
  onCreate: () => void;
}) {
  if (hasSearch) state.query = "";
  const layout = preference("albums-view", layouts, "list");
  const order = preference("albums-sort", sorts, "newest");
  const results = el("div", { className: "album-results" });
  const found = el("p", { className: "visually-hidden" });
  found.setAttribute("aria-live", "polite");
  const jump = el("div", { className: "jump-position" });
  // Covers move between layouts with their loaded image instead of loading again.
  const covers = new Map<string, { album: Album; element: HTMLElement }>();

  /** What the picture depends on. The demo shows the first photo until somebody chooses another one. */
  const coverKey = ({ coverPhotoId, coverVersion, photos }: Album) =>
    [coverPhotoId, coverVersion, photos.length, (photos.find(({ id }) => id === coverPhotoId) ?? photos[0])?.url].join();

  function coverOf(album: Album): HTMLElement {
    const known = covers.get(album.id);
    if (known && coverKey(known.album) === coverKey(album)) return known.element;
    const element = cover(album);
    covers.set(album.id, { album, element });
    return element;
  }

  const row = (album: Album) => el("li", {}, albumRow(album, coverOf(album), onOpen));
  const tile = (album: Album) => {
    const copy = el("button", { type: "button", className: "album-action", title: "Copy album link", onclick: () => onCopyLink(album.id) },
      icon("link"));
    copy.setAttribute("aria-label", "Copy album link");
    copy.setAttribute("aria-description", album.title);
    return el("li", {}, openButton(album, "album-tile", onOpen, pile(album, coverOf(album)),
      albumText(album, albumDateLabel(album), photoTotal(album))), copy);
  };

  function timeline(shown: readonly Album[], newestFirst: boolean): Node[] {
    const periods = byPeriod(shown, albumDate, newestFirst);
    jump.replaceChildren(...periodJump(results, periods));
    return periods.map(({ key, label, items }) => {
      const section = el("section", { className: "timeline-period" },
        el("h2", { tabIndex: -1 }, label),
        el("ul", { className: "album-grid" }, ...items.map(tile)));
      section.dataset.period = key;
      return section;
    });
  }

  function refresh(): void {
    const query = state.query.trim().toLocaleLowerCase();
    const all = albums();
    const matching = all.filter((album) => [album.title, album.location, album.description, albumDateLabel(album),
      formatDate(album.date.slice(0, 7))]
      .some((value) => value.toLocaleLowerCase().includes(query)));
    const byName = (a: Album, b: Album) => a.title.localeCompare(b.title);
    const mine = matching.filter(({ role }) => role !== null).sort(byName);
    const closed = matching.filter(({ role }) => role === null).sort(byName);
    const inTime = layout.value === "timeline";
    // A timeline has no name order; the choice returns with the other layouts.
    const sort = inTime && order.value === "name" ? "newest" : order.value;
    sortControl.value = sort;
    sortControl.querySelector<HTMLOptionElement>('[value="name"]')!.disabled = inTime;
    jump.replaceChildren();

    const ordered = sort === "name" ? mine : byPeriod(mine, albumDate, sort === "newest").flatMap(({ items }) => items);
    const nodes: Node[] = inTime ? timeline(mine, sort === "newest")
      : ordered.length ? [el("ul", { className: layout.value === "grid" ? "album-grid" : "album-list" },
        ...ordered.map(layout.value === "grid" ? tile : row))] : [];
    if (closed.length) {
      nodes.push(el("section", { className: "closed-albums" },
        el("h2", {}, "Not shared with you"),
        el("ul", { className: "album-list" }, ...closed.map((album) => el("li", {}, openButton(album, "album-row is-closed", onOpen,
          albumText(album, "Not a member · title only"), icon("next")))))));
    }
    if (all.length === 0) {
      nodes.push(el("div", { className: "empty-state" },
        el("h2", {}, "No albums yet"),
        el("p", {}, canCreate ? "An album holds the photos of one trip, event or person. You decide who sees each one."
          : "Albums appear here when an album Admin adds you."),
        ...(canCreate ? [el("button", { type: "button", className: "button primary", onclick: onCreate }, "Create your first album")] : [])));
    } else if (matching.length === 0) {
      nodes.push(el("div", { className: "empty-state" },
        el("p", {}, `Nothing matches “${state.query.trim()}”.`),
        el("button", {
          type: "button", className: "button", onclick: () => { search.value = state.query = ""; refresh(); search.focus(); },
        }, "Clear search")));
    }
    found.textContent = query && matching.length ? `${matching.length} of ${all.length} albums shown` : "";
    const focused = results.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.albumId;
    results.replaceChildren(...nodes);
    if (focused) results.querySelector<HTMLElement>(`[data-album-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    // An image that was still being authorized when its album was filtered out never loads.
    for (const [id, { element }] of covers) {
      if (!element.isConnected && element.matches("img:not([src])")) covers.delete(id);
    }
  }

  /** Changes the layout, letting covers travel to their new places where the browser can. */
  function change(): void {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced && typeof document.startViewTransition === "function") {
      let named = 0;
      for (const { album, element } of covers.values()) {
        element.style.viewTransitionName = element.getBoundingClientRect().top < window.innerHeight && ++named <= 24
          ? `cover-${CSS.escape(album.id)}` : "";
      }
      void document.startViewTransition(refresh).finished.finally(() => {
        for (const { element } of covers.values()) element.style.viewTransitionName = "";
      });
    } else refresh();
  }

  const search = el("input", {
    type: "search", value: state.query, oninput: () => { state.query = search.value; refresh(); },
  });
  const sortControl = el("select", {
    onchange: () => { order.value = sortControl.value as typeof order.value; refresh(); },
  }, el("option", { value: "newest" }, "Newest first"),
  el("option", { value: "oldest" }, "Oldest first"),
  el("option", { value: "name" }, "Name, A to Z"));
  let view = viewSwitch();
  function viewSwitch(): HTMLElement {
    return segmented("Album view", [["list", "List", "list"], ["grid", "Grid", "grid"], ["timeline", "Timeline", "timeline"]],
      layout.value, (next) => { layout.value = next; change(); });
  }

  const toolbar = el("div", { className: "toolbar", hidden: albums().length === 0 },
    ...(hasSearch ? [] : [field("Search albums", search)]), field("Sort", sortControl), view, jump);
  refresh();
  return {
    nodes: [toolbar, found, results] as const,
    refresh,
    /** Opens the timeline at one month. */
    jump(key: string): void {
      if (layout.value !== "timeline") {
        layout.value = "timeline";
        const next = viewSwitch();
        view.replaceWith(next);
        view = next;
      }
      if (state.query) search.value = state.query = "";
      refresh();
      showPeriod(results, key);
    },
  };
}