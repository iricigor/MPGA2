/**
 * An area in a photo, relative to the photo as people see it, so after the rotation stored in its
 * EXIF data: x and y are the left and top edge, and all four values are fractions between 0 and 1
 * of the shown width or height. Cropping or rotating a photo therefore has to convert its areas.
 */
export interface FaceArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A place in a photo, in the same fractions. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Which corner of an area is moved: -1 is left or top, 1 is right or bottom. */
export type Corner = readonly [across: -1 | 1, down: -1 | 1];

const limit = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), Math.max(low, high));
const round = (value: number): number => Math.round(value * 100_000) / 100_000;

/** The area between two places. Whatever lies outside the photo is cut off. */
export function areaBetween(from: Point, to: Point): FaceArea {
  const [left, right] = [from.x, to.x].map((value) => limit(value, 0, 1)).sort((a, b) => a - b);
  const [top, bottom] = [from.y, to.y].map((value) => limit(value, 0, 1)).sort((a, b) => a - b);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Moves the area without changing its size; the edges of the photo stop it. */
export const moveArea = (area: FaceArea, across: number, down: number): FaceArea => ({
  ...area, x: limit(area.x + across, 0, 1 - area.width), y: limit(area.y + down, 0, 1 - area.height),
});

/** Moves one corner. The opposite one stays, and the area keeps the smallest size at least. */
export function resizeArea(area: FaceArea, [acrossSide, downSide]: Corner, across: number, down: number, smallest: Size): FaceArea {
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  const x = acrossSide < 0 ? limit(area.x + across, 0, right - smallest.width) : area.x;
  const y = downSide < 0 ? limit(area.y + down, 0, bottom - smallest.height) : area.y;
  return {
    x, y,
    width: (acrossSide > 0 ? limit(right + across, x + smallest.width, 1) : right) - x,
    height: (downSide > 0 ? limit(bottom + down, y + smallest.height, 1) : bottom) - y,
  };
}

/** The precision in which areas are stored. */
export function roundArea({ x, y, width, height }: FaceArea): FaceArea {
  const [left, top] = [round(x), round(y)];
  return { x: left, y: top, width: round(Math.min(width, 1 - left)), height: round(Math.min(height, 1 - top)) };
}

export const sameArea = (a: FaceArea | null, b: FaceArea | null): boolean =>
  a === b || Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

/** Where a photo is shown inside a frame that is large enough for it, or that it is reduced to. */
export function shownRectangle(frame: Size, photo: Size, enlarge: boolean) {
  const fit = Math.min(frame.width / photo.width, frame.height / photo.height);
  const scale = enlarge ? fit : Math.min(1, fit);
  const width = photo.width * scale;
  const height = photo.height * scale;
  return { left: (frame.width - width) / 2, top: (frame.height - height) / 2, width, height };
}

/**
 * How to place the whole photo in a square frame that cuts off everything but the face and a little
 * around it. All values are percentages of the side of the frame.
 */
export function faceCrop(area: FaceArea, photo: Size) {
  const side = Math.min(1.3 * Math.max(area.width * photo.width, area.height * photo.height), photo.width, photo.height);
  const start = (from: number, length: number, total: number) => limit((from + length / 2) * total - side / 2, 0, total - side);
  return {
    left: -100 * start(area.x, area.width, photo.width) / side,
    top: -100 * start(area.y, area.height, photo.height) / side,
    width: 100 * photo.width / side,
    height: 100 * photo.height / side,
  };
}
