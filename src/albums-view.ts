import { activityMark } from "./activity-view";
import { el } from "./dom";
import type { Child } from "./dom";
import { field, segmented } from "./forms";
import { icon } from "./icons";
import type { IconName } from "./icons";
import { counted } from "./overview-page";
import { periodJump, showPeriod } from "./period-jump";
import { albumDate, byPeriod, formatDate } from "./photo-dates";
import { preference } from "./preferences";
import type { Album, Role } from "./store";

const layouts = ["list", "grid", "timeline"] as const;
const sorts = ["newest", "oldest", "name"] as const;

const joinDetails = (...details: (string | undefined)[]) => details.filter(Boolean).join(" · ");
const photosIn = (album: Album) => album.photoCount ?? album.photos.length;
const photoTotal = (album: Album) => {
  const total = photosIn(album);
  return total === 0 ? "No\u00a0photos" : `${total}\u00a0photo${total === 1 ? "" : "s"}`;
};

/** What the picture of an album depends on. The demo shows the first photo until somebody chooses another one. */
export const coverKey = ({ coverPhotoId, coverVersion, coverFraming, cover, photoCount, photos }: Album) =>
  [coverPhotoId, coverVersion, JSON.stringify(coverFraming), !!cover, photoCount, photos.length,
    (photos.find(({ id }) => id === coverPhotoId) ?? photos[0])?.url].join();

/** Marks an album of several photos as a small pile, and clips its cover while that grows on hover. */
const pile = (album: Album, cover: HTMLElement) => {
  const total = photosIn(album);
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

/** The date, the place and the size of an album, as far as they are known. */
export const albumFacts = (album: Album) => joinDetails(albumDateLabel(album), album.location, photoTotal(album));

function openButton(album: Album, className: string, onOpen: (id: string) => void, ...children: Child[]): HTMLElement {
  const button = el("button", { type: "button", className, onclick: () => onOpen(album.id) }, ...children);
  button.dataset.albumId = album.id;
  return button;
}

/** A small round button next to an album, for something other than opening it. */
function actionButton(album: Album, name: IconName, label: string, onClick: (button: HTMLElement) => void): HTMLElement {
  const button = el("button", { type: "button", className: `album-action is-${name}`, title: label, onclick: () => onClick(button) }, icon(name));
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-description", album.title);
  return button;
}

const albumText = (album: Album, ...details: (string | undefined)[]) => el("span", { className: "album-text" },
  el("span", { className: "album-title" }, album.title, ...activityMark(album)),
  el("span", { className: "album-meta" }, joinDetails(...details)));

const roleMark = (role: Role | null | undefined) => role ? [el("span", { className: "album-role" }, role)] : [];

/** Stands in for the albums. The styles show it only once loading takes noticeably long. */
export function loadingAlbums(): HTMLElement {
  const isList = preference("albums-view", layouts, "list").value === "list";
  const placeholder = el("ul", { className: `album-skeletons ${isList ? "album-list" : "album-grid"}` },
    ...Array.from({ length: isList ? 6 : 8 }, () => el("li", {}, el("span"), el("span"))));
  placeholder.setAttribute("aria-hidden", "true");
  return placeholder;
}

/** An album of the signed-in person as one line of a list. */
export const albumRow = (album: Album, cover: HTMLElement, onOpen: (id: string) => void, role = album.role): HTMLElement =>
  openButton(album, "album-row", onOpen,
    pile(album, cover),
    albumText(album, albumFacts(album)),
    ...roleMark(role),
    icon("next"));

export const albumTile = (album: Album, cover: HTMLElement, onOpen: (id: string) => void, role = album.role): HTMLElement =>
  openButton(album, "album-tile", onOpen, pile(album, cover),
    albumText(album, albumDateLabel(album), photoTotal(album)), ...roleMark(role),
    el("span", { className: "album-open" }, icon("arrow")));

/** Sets the year of a period apart from its month, so the stylesheet can turn it into a landmark. */
function periodHeading(label: string, year: string): HTMLElement {
  const at = year ? label.indexOf(year) : -1;
  return el("h2", { tabIndex: -1 }, ...(at < 0 ? [label]
    : [label.slice(0, at), el("span", { className: "timeline-year" }, year), label.slice(at + year.length)]));
}

/** The albums page: one collection shown as a list, a grid or a timeline. */
export function createAlbumsView({ albums, state, hasSearch, canCreate, roleOf, cover, featured, onOpen, onCopyLink, onCreate }: {
  albums: () => readonly Album[];
  /** Outlives this page, so a search is still there after visiting an album. */
  state: { query: string };
  /** The search page finds albums too. Only an older service without it needs a search field here. */
  hasSearch: boolean;
  canCreate: boolean;
  roleOf: (album: Album) => Role | null | undefined;
  cover: (album: Album) => HTMLElement;
  /** The album at the top of the page. An older service cannot keep this choice. */
  featured?: {
    id: () => string | null | undefined;
    onChoose: (id: string | null, button: HTMLElement) => void;
  };
  onOpen: (id: string) => void;
  onCopyLink: (id: string) => void;
  onCreate: () => void;
}) {
  if (hasSearch) state.query = "";
  const layout = preference("albums-view", layouts, "list");
  const order = preference("albums-sort", sorts, "newest");
  const summary = el("p", { className: "albums-summary" });
  const results = el("div", { className: "album-results" });
  const footer = el("footer", { className: "collection-footer" });
  const found = el("p", { className: "visually-hidden" });
  found.setAttribute("aria-live", "polite");
  const jump = el("div", { className: "jump-position" });
  // Covers move between layouts with their loaded image instead of loading again.
  const covers = new Map<string, { album: Album; element: HTMLElement }>();

  function coverOf(album: Album): HTMLElement {
    const known = covers.get(album.id);
    if (known && coverKey(known.album) === coverKey(album)) return known.element;
    const element = cover(album);
    covers.set(album.id, { album, element });
    return element;
  }

  function featureButton(album: Album): HTMLElement[] {
    if (!featured) return [];
    const isFeatured = featured.id() === album.id;
    const button = actionButton(album, "pin", isFeatured ? "Remove from featured" : "Feature album",
      (pressed) => featured.onChoose(isFeatured ? null : album.id, pressed));
    button.classList.toggle("is-featured", isFeatured);
    return [button];
  }

  const collectionRole = (album: Album) => {
    const role = roleOf(album);
    return role === "Admin" ? null : role;
  };
  const row = (album: Album) => el("li", {}, albumRow(album, coverOf(album), onOpen, collectionRole(album)), ...featureButton(album));
  const tile = (album: Album) => el("li", {},
    albumTile(album, coverOf(album), onOpen, collectionRole(album)),
    actionButton(album, "link", "Copy album link", () => onCopyLink(album.id)), ...featureButton(album));

  function timeline(shown: readonly Album[], newestFirst: boolean): Node[] {
    const periods = byPeriod(shown, albumDate, newestFirst);
    jump.replaceChildren(...periodJump(periods, (key) => showPeriod(results, key)));
    let lastYear = "";
    return periods.map(({ key, label, items }) => {
      const year = key.slice(0, 4);
      const section = el("section", { className: "timeline-period" },
        periodHeading(label, year),
        el("ul", { className: "album-grid" }, ...items.map(tile)));
      if (!key) section.classList.add("is-undated");
      else if (year !== lastYear) section.classList.add("is-new-year");
      lastYear = year;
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
    const members = all.filter(({ role }) => role !== null);
    const byName = (a: Album, b: Album) => a.title.localeCompare(b.title);
    const mine = matching.filter(({ role }) => role !== null).sort(byName);
    const closed = matching.filter(({ role }) => role === null).sort(byName);
    const inTime = layout.value === "timeline";
    // A timeline has no name order; the choice returns with the other layouts.
    const sort = inTime && order.value === "name" ? "newest" : order.value;
    sortControl.value = sort;
    sortControl.querySelector<HTMLOptionElement>('[value="name"]')!.disabled = inTime;
    jump.replaceChildren();
    // Without the search field nothing here would act on albums that only show their title.
    toolbar.hidden = !(hasSearch ? members : all).length;
    summary.hidden = !members.length;
    summary.textContent = joinDetails(counted(members.length, "album"),
      counted(members.reduce((total, album) => total + photosIn(album), 0), "photo"));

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
    const partly = query && matching.length ? `${matching.length} of ${all.length} albums shown` : "";
    found.textContent = partly;
    footer.hidden = !matching.length;
    footer.replaceChildren(...(query ? [el("p", {}, partly)] : [
      el("p", {}, joinDetails(members.length ? counted(members.length, "album") : "",
        closed.length ? `${closed.length.toLocaleString()} not shared with you` : "")),
      el("p", {}, "End of collection")]));
    // The album that has the focus, and which of its buttons.
    const focused = results.contains(document.activeElement) ? document.activeElement : null;
    const buttonsOf = (item?: Element | null) => [...item?.querySelectorAll("button") ?? []];
    const focusedId = focused?.closest("li")?.querySelector<HTMLElement>("[data-album-id]")?.dataset.albumId;
    const place = buttonsOf(focused?.closest("li")).findIndex((button) => button === focused);
    results.replaceChildren(...nodes);
    if (focusedId) {
      const item = results.querySelector(`[data-album-id="${CSS.escape(focusedId)}"]`)?.closest("li");
      buttonsOf(item)[place]?.focus({ preventScroll: true });
    }
    // An image that was still being authorized when its album was filtered out never loads.
    for (const [id, { element }] of covers) {
      if (!element.isConnected && (element.matches("img:not([src])") || element.querySelector("img:not([src])"))) covers.delete(id);
    }
  }

  /** What is seen moving when the layout changes: a whole card, with the text on it, or the cover of a row. */
  function nameMoving(): HTMLElement[] {
    const moving = [...results.querySelectorAll<HTMLElement>(".album-tile, .album-row .album-frame")]
      .filter((element) => element.getBoundingClientRect().top < window.innerHeight).slice(0, 24);
    for (const element of moving) {
      element.style.viewTransitionName = `album-${CSS.escape(element.closest<HTMLElement>("[data-album-id]")!.dataset.albumId!)}`;
    }
    return moving;
  }

  /** Changes the layout, letting albums travel to their new places where the browser can. */
  function change(): void {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced && typeof document.startViewTransition === "function") {
      nameMoving();
      let arrived: HTMLElement[] = [];
      void document.startViewTransition(() => {
        refresh();
        arrived = nameMoving();
      }).finished.finally(() => {
        for (const element of arrived) element.style.viewTransitionName = "";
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

  const toolbar = el("div", { className: "toolbar albums-toolbar" },
    el("h2", {}, "Your collection"),
    ...(hasSearch ? [] : [field("Search albums", search)]), field("Sort", sortControl), jump, view);
  refresh();
  return {
    /** How much the person has here, for the page header. */
    summary,
    nodes: [toolbar, found, results, footer] as const,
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