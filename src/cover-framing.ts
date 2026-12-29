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

export const centeredCover: CoverFraming = { x: 0.5, y: 0.5, mode: "automatic" };

export function frameCover(image: HTMLImageElement, focus: CoverFocus = centeredCover): void {
  const position = `${focus.x * 100}% ${focus.y * 100}%`;
  image.style.objectPosition = position;
  image.style.transformOrigin = position;
  image.style.setProperty("--cover-zoom", String(focus.zoom ?? 1));
}

/** CSS cover alignment moves only along an overflowing axis. Dragging follows the picture, not the crop. */
export function dragCover(start: CoverFocus, dx: number, dy: number,
  image: { width: number; height: number }, frame: { width: number; height: number }): CoverFocus {
  const scale = Math.max(frame.width / image.width, frame.height / image.height) * (start.zoom ?? 1);
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const move = (value: number, delta: number, overflow: number) => overflow > 0.5 ? clamp(value - delta / overflow) : value;
  return { ...start, x: move(start.x, dx, image.width * scale - frame.width), y: move(start.y, dy, image.height * scale - frame.height) };
}
