import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import { convertFilter } from "@maplibre/maplibre-gl-style-spec";
import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";

setWorkerUrl(workerUrl);
const supportsWebGL = !!document.createElement("canvas").getContext("webgl2");

const themes = {
  colourful: { light: "liberty", dark: "fiord" },
  minimal: { light: "positron", dark: "dark" },
};

export function openFreeMap(style: keyof typeof themes) {
  if (!supportsWebGL) throw new Error("OpenFreeMap needs WebGL 2.");
  const theme = document.documentElement.dataset.appearance === "dark" ? "dark" : "light";
  return maplibreGL({
    style: `https://tiles.openfreemap.org/styles/${themes[style][theme]}`,
    attributionControl: false,
    transformRequest(url) {
      // Styles can reference additional tile, sprite and font servers.
      if (new URL(url).origin !== "https://tiles.openfreemap.org") throw new Error("Unexpected map provider.");
      return { url, credentials: "same-origin", referrerPolicy: "origin" };
    },
    transformStyle(_, next) {
      // Keep only large place names so that the photos stand out in all four styles.
      next.layers = next.layers.filter((layer) => layer.type !== "symbol" ||
        (layer["source-layer"] === "place" && /_(city|country|state|town)(_|$)/.test(layer.id)));
      for (const layer of next.layers) {
        if (theme === "dark" && layer.type === "symbol") {
          layer.paint = { ...layer.paint, "text-color": style === "minimal" ? "#b8b8b8" : "#d2e0ef" };
        }
        if (layer.type !== "line") continue;
        if (layer["source-layer"] === "boundary") {
          layer.filter = ["all", ["!=", ["get", "maritime"], 1], convertFilter(layer.filter ?? true)];
        } else if (layer["source-layer"] === "transportation") {
          layer.filter = ["all", ["!=", ["get", "class"], "ferry"], convertFilter(layer.filter ?? true)];
        }
      }
      return next;
    },
  });
}
