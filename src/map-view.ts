import { el } from "./dom";
import type { GalleryMap } from "./map";
import { mapStyle } from "./map-settings";
import { groupPlaces, photosOfGroup, placeLabel, placeZoom, unplaced } from "./overview";
import type { MapQuery, OverviewPhoto, PlaceGroup } from "./overview";
import { countBadge, counted, createOpenedPhotos, createOverviewHeader, createOverviewReader } from "./overview-page";
import type { OverviewPage, OverviewPageOptions } from "./overview-page";
import { formatDate } from "./photo-dates";
import { preference } from "./preferences";
import { listThumbnail } from "./thumbnails";

// The old "shown" permission was only for OpenStreetMap, never for a new provider.
const mapChoice = preference("map", ["ask", "shown", "openfreemap"], "ask");
const placesAtFirst = 50;

/** From when to when, in months, or the day when there is only one. */
function dateRange(photos: readonly OverviewPhoto[]): string {
  const dates = photos.map(({ date }) => date).filter(Boolean).sort();
  const [first, last] = [dates[0] ?? "", dates[dates.length - 1] ?? ""];
  if (first === last) return first && formatDate(first);
  const [from, to] = [formatDate(first.slice(0, 7)), formatDate(last.slice(0, 7))];
  return from === to ? from : `${from} – ${to}`;
}

export const placesOf = (photos: readonly OverviewPhoto[]) => {
  const albums = [...new Set(photos.map(({ albumTitle }) => albumTitle))];
  return albums.length > 3 ? `${albums.slice(0, 2).join(", ")} and ${albums.length - 2} more albums` : albums.join(", ");
};

/**
 * Where the photos were taken: a map for those who want one, and always a list of the places.
 * The map service learns only what the map shows, and nothing before the person agrees.
 */
export function createMapPage(options: OverviewPageOptions<MapQuery>): OverviewPage<MapQuery> {
  const { album, load, prune, onQuery, onChange } = options;
  const style = mapStyle.value;
  const permission = style === "standard" ? "shown" : "openfreemap";
  const provider = style === "standard" ? "OpenStreetMap" : "OpenFreeMap";
  let query = options.query;
  let map: GalleryMap | undefined;
  let mapRun = 0;
  let isStarting = false;
  /** Which photos are open, and from where, so that the way back leads there. */
  let shownGroup = "";
  let opener: "map" | "list" = "list";
  let shownPlaces = "";
  const groups = new Map<number, readonly PlaceGroup[]>();

  const header = createOverviewHeader();
  const reader = createOverviewReader(options.read, () => { groups.clear(); update(); });
  const opened = createOpenedPhotos({ ...options, onChange: () => { describeOpened(); onChange(); } });

  const canvas = el("div", { className: "map-canvas" });
  canvas.setAttribute("role", "region");
  canvas.setAttribute("aria-label", "Map of the photos. The same places are in the list below.");
  const mapProblem = el("p", { className: "map-problem", hidden: true });
  mapProblem.setAttribute("role", "status");
  const allow = el("button", {
    type: "button", className: "button primary",
    onclick: () => { mapChoice.value = permission; showMap(); canvas.focus({ preventScroll: true }); },
  }, "Show the map");
  const question = el("div", { className: "map-question" },
    el("h2", {}, "Show these places on a map?"),
    el("p", {}, `The map comes from ${provider}. Your browser loads it from their servers, which see your IP address and ` +
      "which part of the world you look at. Galleb does not send them your photos, their names or exact locations."),
    el("p", { className: "muted" }, "Your choice is saved in this browser only. The list of places works without the map. ",
      el("a", { href: "/privacy", target: "_blank", rel: "noopener" }, "Privacy")),
    allow);
  const hide = el("button", {
    type: "button", className: "button quiet",
    onclick: () => { mapChoice.value = "ask"; showMap(); allow.focus({ preventScroll: true }); },
  }, "Stop using the map");
  const mapArea = el("div", { className: "map-area", hidden: true });

  const list = el("ul", { className: "place-list" });
  const allPlaces = el("button", {
    type: "button", className: "button",
    onclick: () => {
      const hidden = [...list.querySelectorAll<HTMLElement>("li[hidden]")];
      for (const row of hidden) row.hidden = false;
      allPlaces.hidden = true;
      hidden[0]?.querySelector("button")?.focus();
    },
  });
  const places = el("section", { className: "places", hidden: true }, el("h2", {}, "Places"), list, allPlaces);
  const unplacedText = el("span");
  const unplacedButton = el("button", {
    type: "button", className: "button", onclick: () => open(unplaced, "list"),
  }, "Show them");
  const withoutPlace = el("p", { className: "without-place", hidden: true }, unplacedText, " ", unplacedButton);
  const nothing = el("p", { className: "empty-state", hidden: true }, "None of these photos has a location. A camera or phone " +
    "saves one in the photo when this is switched on, and Galleb shows what is there.");
  const overview = el("div", {}, mapArea, withoutPlace, places, nothing);

  function groupsAt(zoom: number): readonly PlaceGroup[] {
    const known = groups.get(zoom) ?? groupPlaces(reader.photos(), zoom);
    groups.set(zoom, known);
    return known;
  }

  const describe = (group: PlaceGroup) => `${counted(group.photos.length, "photo")} near ${placeLabel(group.location)}`;

  function open(group: string, from: typeof opener): void {
    opener = from;
    onQuery({ ...query, group });
    change({ ...query, group });
  }

  // The map.

  function showMap(): void {
    const isWanted = mapChoice.value === permission;
    if (!isWanted) {
      mapRun++;
      isStarting = false;
      map?.dispose();
      map = undefined;
      mapProblem.hidden = true;
      mapArea.replaceChildren(question);
      return;
    }
    if (!canvas.isConnected) mapArea.replaceChildren(canvas, mapProblem, el("div", { className: "map-foot" }, hide));
    if (map) map.update();
    else if (!isStarting) void startMap();
  }

  async function startMap(): Promise<void> {
    const current = ++mapRun;
    isStarting = true;
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-busy", "true");
    try {
      const [{ createMap }, vector] = await Promise.all([
        import("./map"),
        style === "standard" ? undefined : import("./openfreemap").then(({ openFreeMap }) => openFreeMap(style)),
      ]);
      if (current !== mapRun) return;
      map = createMap(canvas, {
        vector,
        groupsAt,
        label: describe,
        picture: (group) => el("span", { className: "map-picture" }, listThumbnail(group.photos[0], load),
          ...(group.photos.length > 1 ? [countBadge(group.photos.length)] : [])),
        onOpen: ({ key }) => open(key, "map"),
        onDrawn: prune,
        onProblem(isProblem) {
          mapProblem.hidden = !isProblem;
          mapProblem.textContent = isProblem ? "Parts of the map could not be loaded. The list below has the same places." : "";
        },
      });
      map.update();
    } catch (error) {
      if (current !== mapRun) return;
      console.error("Could not start the map.", error);
      map?.dispose();
      map = undefined;
      mapProblem.hidden = false;
      mapProblem.replaceChildren("The map could not be loaded. The list below has the same places. ",
        ...(style === "standard" ? [] : ["You can also choose OpenStreetMap Standard in Settings. "]), el("button", {
        type: "button", className: "button", onclick: () => { mapProblem.hidden = true; canvas.focus(); void startMap(); },
      }, "Retry"));
    } finally {
      if (current === mapRun) {
        isStarting = false;
        canvas.removeAttribute("aria-busy");
      }
    }
  }

  // The list.

  function placeRow(group: PlaceGroup, index: number): HTMLElement {
    const button = el("button", { type: "button", className: "place-row", onclick: () => open(group.key, "list") },
      listThumbnail(group.photos[0], load),
      el("span", {},
        el("span", { className: "place-name" }, placeLabel(group.location)),
        el("span", { className: "muted" }, [counted(group.photos.length, "photo"), dateRange(group.photos),
          ...(album ? [] : [placesOf(group.photos)])].join(" · "))));
    button.dataset.group = group.key;
    return el("li", { hidden: index >= placesAtFirst }, button);
  }

  const rowOf = (group: string) => list.querySelector<HTMLElement>(`[data-group="${CSS.escape(group)}"]`);

  function showPlaces(): void {
    const known = groupsAt(placeZoom);
    places.hidden = !known.length;
    const next = known.map(({ key, photos }) => `${key} ${photos.length}`).join();
    if (next === shownPlaces) return;
    shownPlaces = next;
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.group : undefined;
    list.replaceChildren(...known.map(placeRow));
    allPlaces.hidden = known.length <= placesAtFirst;
    allPlaces.textContent = `Show all ${known.length.toLocaleString()} places`;
    if (focused) rowOf(focused)?.focus({ preventScroll: true });
    prune();
  }

  // The page.

  function describeOpened(): void {
    if (!query.group) return;
    const group = photosOfGroup(reader.photos(), query.group);
    const isUnplaced = query.group === unplaced;
    header.show({
      backTo: { label: "Map", run: () => { onQuery({ ...query, group: "" }); change({ ...query, group: "" }); } },
      heading: isUnplaced ? "Photos without a location" : group.length ? `Near ${placeLabel(group[0].location!)}` : "Photos of a place",
      about: group.length ? [counted(group.length, "photo"), dateRange(group), ...(album ? [album.title] : [placesOf(group)])].join(" · ") : "",
      buttons: [opened.slideshow],
    });
  }

  function update(): void {
    const photos = reader.photos();
    if (query.group) {
      const group = photosOfGroup(photos, query.group);
      if (group.length || !reader.isComplete()) {
        overview.hidden = true;
        opened.element.hidden = false;
        opened.show(group, shownGroup === query.group);
        shownGroup = query.group;
        describeOpened();
        return;
      }
      // Its photos were deleted, or the address is older than their locations.
      query = { ...query, group: "" };
      onQuery(query, true);
    }
    const wasHidden = overview.hidden;
    if (shownGroup) opened.show([], false);
    shownGroup = "";
    opened.element.hidden = true;
    overview.hidden = false;
    const placed = photos.reduce((total, { location }) => total + Number(location !== undefined), 0);
    header.show({
      backTo: album && { label: album.title, run: album.onLeave },
      heading: "Map",
      about: placed ? `${counted(placed, "photo")} with a location in ${counted(groupsAt(placeZoom).length, "place")}` : "",
    });
    const others = photos.length - placed;
    withoutPlace.hidden = !others;
    unplacedText.textContent = `${counted(others, "photo")} ${others === 1 ? "has" : "have"} no location.`;
    nothing.hidden = placed > 0 || !reader.isComplete();
    showPlaces();
    mapArea.hidden = !placed;
    if (placed) {
      if (wasHidden) map?.resize();
      showMap();
    }
  }

  function change(next: MapQuery): void {
    const left = query.group;
    query = next;
    update();
    onChange();
    if (!query.group && left) {
      if (left === unplaced && !withoutPlace.hidden) return unplacedButton.focus();
      if (opener === "map" && map?.focus(left)) return canvas.scrollIntoView({ block: "nearest" });
      const row = rowOf(left);
      if (row && !row.parentElement!.hidden) return row.focus();
    }
    window.scrollTo(0, 0);
    header.title.focus();
  }

  update();
  return {
    nodes: [...header.nodes, reader.element, overview, opened.element],
    begin: () => void reader.run(),
    change,
    photos: opened.photos,
    follow: opened.follow,
    markFavorite: opened.markFavorite,
    buttonOf: opened.buttonOf,
    timeline: () => query.group ? opened.timeline() : undefined,
    jump(key) {
      if (!query.group) return false;
      opened.jump(key);
      return true;
    },
    dispose() {
      mapRun++;
      reader.stop();
      opened.dispose();
      map?.dispose();
    },
  };
}