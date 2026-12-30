import { el } from "./dom";
import { segmented } from "./forms";
import { preference } from "./preferences";

const styles = [
  ["colourful", "OpenFreeMap Colourful"],
  ["minimal", "OpenFreeMap Minimal"],
  ["standard", "OpenStreetMap Standard"],
] as const;

export const mapStyle = preference("map-style", styles.map(([value]) => value), "colourful");

export function mapSettings(): HTMLElement {
  const choices = segmented("Map style", styles, mapStyle.value, (next) => { mapStyle.value = next; });
  choices.classList.add("map-styles");
  return el("section", { className: "account-section" },
    el("h3", {}, "Map style"), choices,
    el("p", { className: "muted" }, "Maps follow your light or dark theme. OpenFreeMap shows fewer labels. " +
      "The map asks before using a different provider."));
}
