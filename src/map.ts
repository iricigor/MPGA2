import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import { closestZoom } from "./overview";
import type { PlaceGroup } from "./overview";

/**
 * The map service of the OpenStreetMap Foundation. Its rules ask for this address, visible credits and the
 * site that uses it: https://operations.osmfoundation.org/policies/tiles/
 */
const tiles = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const link = (address: string, text: string) => `<a href="${address}" target="_blank" rel="noreferrer">${text}</a>`;
const credits = `© ${link("https://www.openstreetmap.org/copyright", "OpenStreetMap contributors")}`;

/** The first view stays far enough away to recognize where in the world it is. */
const firstZoom = 11;
const markerSize = 56;

export type GalleryMap = ReturnType<typeof createMap>;

/** The map itself. This file is loaded only after the person asked for it. */
export function createMap(container: HTMLElement, { vector, groupsAt, picture, label, onOpen, onDrawn, onProblem }: {
  vector?: L.MaplibreGL;
  groupsAt: (zoom: number) => readonly PlaceGroup[];
  picture: (group: PlaceGroup) => HTMLElement;
  label: (group: PlaceGroup) => string;
  onOpen: (group: PlaceGroup) => void;
  /** Markers came or went. */
  onDrawn: () => void;
  /** Whether images of the map are missing. */
  onProblem: (isProblem: boolean) => void;
}) {
  const moves = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const map = L.map(container, {
    minZoom: 1, maxZoom: closestZoom, worldCopyJump: true, scrollWheelZoom: false,
    zoomAnimation: moves, fadeAnimation: moves, markerZoomAnimation: moves, inertia: moves,
  });
  map.attributionControl.setPrefix(link("https://leafletjs.com", "Leaflet"));
  if (vector) {
    map.attributionControl.addAttribution(`${link("https://openfreemap.org/", "OpenFreeMap")} · ` +
      `© ${link("https://www.openmaptiles.org/", "OpenMapTiles")} · ${credits}`);
    vector.on("add", () => {
      const renderer = vector.getMaplibreMap();
      renderer.on("error", () => onProblem(true));
      renderer.on("load", () => onProblem(false));
    }).addTo(map);
  } else {
    L.tileLayer(tiles, {
      className: "osm-standard", maxZoom: closestZoom, referrerPolicy: "origin",
      attribution: `${credits} · ${link("https://www.openstreetmap.org/fixthemap", "Report a map issue")}`,
    }).on("tileerror", () => onProblem(true)).on("tileload", () => onProblem(false)).addTo(map);
  }
  // Until the map is used, the wheel scrolls the page.
  map.on("focus", () => map.scrollWheelZoom.enable()).on("blur", () => map.scrollWheelZoom.disable());

  const markers = new Map<string, { marker: L.Marker; total: number }>();
  let hasView = false;
  let wasMoved = false;
  let isFitting = false;

  /** Only what is in sight, because thousands of photos can have hundreds of groups. */
  function draw(): void {
    if (!hasView) return;
    const seen = map.getBounds().pad(0.2);
    const groups = new Map(groupsAt(map.getZoom()).filter(({ location: [latitude, longitude] }) =>
      seen.contains([latitude, longitude])).map((group) => [group.key, group]));
    for (const [key, { marker, total }] of markers) {
      if (groups.get(key)?.photos.length === total) continue;
      marker.remove();
      markers.delete(key);
    }
    for (const [key, group] of groups) if (!markers.has(key)) markers.set(key, { marker: add(group), total: group.photos.length });
    onDrawn();
  }

  function add(group: PlaceGroup): L.Marker {
    const [latitude, longitude] = group.location;
    const marker = L.marker([latitude, longitude], {
      icon: L.divIcon({ className: "map-marker", html: picture(group), iconSize: [markerSize, markerSize] }), riseOnHover: true,
    }).on("click", () => onOpen(group)).addTo(map);
    const element = marker.getElement()!;
    element.setAttribute("aria-label", label(group));
    element.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      onOpen(group);
    });
    return marker;
  }

  map.on("movestart", () => { if (!isFitting) wasMoved = true; }).on("moveend", draw);

  return {
    /** Shows the photos known by now. The view follows them until the person moves the map. */
    update(): void {
      const places = groupsAt(closestZoom).map(({ location: [latitude, longitude] }) => L.latLng(latitude, longitude));
      if (!wasMoved && places.length) {
        isFitting = true;
        hasView = true;
        map.fitBounds(L.latLngBounds(places), { maxZoom: firstZoom, padding: [markerSize, markerSize], animate: false });
        isFitting = false;
      }
      draw();
    },
    /** Call after the map was hidden, or its place changed its size. */
    resize(): void { map.invalidateSize({ animate: false }); },
    focus(key: string): boolean {
      const element = markers.get(key)?.marker.getElement();
      element?.focus({ preventScroll: true });
      return element !== undefined;
    },
    dispose(): void { map.remove(); },
  };
}