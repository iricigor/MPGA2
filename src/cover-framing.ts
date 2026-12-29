import { el } from "./dom.ts";

export interface CoverFocus {
  readonly x: number;
  readonly y: number;
  readonly zoom?: number;
}

export interface CoverFraming extends CoverFocus {
  readonly mode: "manual" | "automatic";
}

export interface CoverAdjustment {
  readonly photoId: string;
  readonly editVersion: number;
  readonly etag: string;
  readonly framing: CoverFraming;
  readonly automatic: CoverFraming;
}

/** The gallery API accepts nothing smaller. */
export const minimumZoom = 0.25;

export const centeredCover: CoverFraming = { x: 0.5, y: 0.5, mode: "automatic" };

/** Reuse the authorized image URL for soft edge fill; no pixel reads or generated photo content. */
export function coverMedia(image: HTMLImageElement): HTMLSpanElement {
  const media = el("span", { className: "album-cover-media" }, image);
  const loaded = () => {
    media.style.setProperty("--cover-source", `url(${JSON.stringify(image.currentSrc || image.src)})`);
    image.style.setProperty("--cover-ratio", String(image.naturalWidth / image.naturalHeight));
  };
  image.addEventListener("load", loaded);
  if (image.complete && image.naturalWidth) loaded();
  return media;
}

export function frameCover(image: HTMLImageElement, focus: CoverFocus = centeredCover): void {
  const position = `${focus.x * 100}% ${focus.y * 100}%`;
  image.style.objectPosition = position;
  image.style.transformOrigin = position;
  image.style.setProperty("--cover-x", String(focus.x));
  image.style.setProperty("--cover-y", String(focus.y));
  image.style.scale = String(focus.zoom ?? 1);
  image.toggleAttribute("data-edge-fill", (focus.zoom ?? 1) < 1 || focus.x < 0 || focus.x > 1 || focus.y < 0 || focus.y > 1);
}

/** Centered, at the largest zoom that shows the whole photo in this frame; very different shapes stop at the minimum zoom. */
export function fitCover(image: { width: number; height: number }, frame: { width: number; height: number }): { focus: CoverFocus; whole: boolean } {
  const across = frame.width / image.width;
  const down = frame.height / image.height;
  // Rounded down, so that a whole percentage never cuts off an edge.
  const zoom = Math.floor(Math.min(across, down) / Math.max(across, down) * 100 + 1e-6) / 100;
  return { focus: { x: 0.5, y: 0.5, zoom: Math.max(minimumZoom, zoom) }, whole: zoom >= minimumZoom };
}

/** Alignment follows the remaining space, including filled margins when zoomed out. */
export function dragCover(start: CoverFocus, dx: number, dy: number,
  image: { width: number; height: number }, frame: { width: number; height: number }): CoverFocus {
  const scale = Math.max(frame.width / image.width, frame.height / image.height) * (start.zoom ?? 1);
  const clamp = (value: number) => Math.max(-1, Math.min(2, value));
  const move = (value: number, delta: number, overflow: number) => Math.abs(overflow) > 0.5 ? clamp(value - delta / overflow) : value;
  return { ...start, x: move(start.x, dx, image.width * scale - frame.width), y: move(start.y, dy, image.height * scale - frame.height) };
}
