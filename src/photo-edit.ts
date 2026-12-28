import { frameSize, maxAngle, minCrop, noEdit, sameEdit, tidyArea } from "../api/edit-math.mjs";
import type { Area, PhotoEdit, Size } from "../api/edit-math.mjs";
import { moveArea } from "./face-areas.ts";
import type { Corner } from "./face-areas.ts";

// The API creates the pictures that everybody sees, so the website uses its definition of the steps.
export {
  applyColors, autoColors, drawEdit, frameSize, maxAngle, minCrop, noEdit, planEdit, previewSide, resultSize, sameEdit, shownArea,
  shownPoint, sourceArea, tidyArea, turnRight,
} from "../api/edit-math.mjs";
export type { Area, PhotoEdit, Size } from "../api/edit-math.mjs";

/** An edited picture that was created in the browser. */
export interface EditedPicture {
  readonly url: string;
  readonly shown: Size;
  /** The upright size of the photo before the edit. */
  readonly unedited: Size;
}

const sliders = ["brightness", "contrast", "saturation"] as const;

/** Reads steps from a gallery service. Something unknown counts as an edit without steps that can be continued. */
export function editFrom(value: unknown): PhotoEdit | null {
  if (typeof value !== "object" || value === null) return null;
  const steps = value as Record<string, unknown>;
  const crop = (steps.crop ?? {}) as Record<string, unknown>;
  const whole = (item: unknown, least: number, most: number) =>
    Number.isInteger(item) && Number(item) >= least && Number(item) <= most ? Number(item) : 0;
  const share = (item: unknown, otherwise: number) => typeof item === "number" && item >= 0 && item <= 1 ? item : otherwise;
  const [brightness, contrast, saturation] = sliders.map((name) => whole(steps[name], -100, 100));
  return {
    turns: whole(steps.turns, 0, 3), angle: whole(steps.angle, -maxAngle, maxAngle), brightness, contrast, saturation,
    crop: tidyArea({ x: share(crop.x, 0), y: share(crop.y, 0), width: share(crop.width, 1), height: share(crop.height, 1) }),
  };
}

/** The size of the photo as members see it. Its file can be stored lying down, which the picture itself tells. */
export function uprightSize({ width, height, unedited }: { width?: number; height?: number; unedited?: Size }, picture: Size): Size {
  if (unedited) return unedited;
  if (!width || !height) return picture;
  return width > height === picture.width > picture.height ? { width, height } : { width: height, height: width };
}

export type CropShape = "free" | "original" | "square" | "4:3" | "16:9";
const shapes: Readonly<Record<string, number>> = { square: 1, "4:3": 4 / 3, "16:9": 16 / 9 };

/**
 * The width of a crop with this shape for a height of 1, both as shares of the frame. Upright photos
 * get upright shapes. Undefined when any shape is fine.
 */
export function shapeRatio(shape: CropShape, photo: Size, edit: PhotoEdit): number | undefined {
  if (shape === "free") return undefined;
  if (shape === "original") return 1;
  const { width, height } = frameSize(photo, edit);
  return (width < height ? 1 / shapes[shape] : shapes[shape]) * height / width;
}

/** The largest crop with this ratio, as near to the middle of the present one as the frame allows. */
export function cropTo(ratio: number, { x, y, width, height }: Area): Area {
  const size = { width: Math.min(1, ratio), height: Math.min(1, 1 / ratio) };
  return moveArea({ x: 0, y: 0, ...size }, x + (width - size.width) / 2, y + (height - size.height) / 2);
}

/** Moves one corner of a crop that keeps its ratio. The opposite corner stays. */
export function resizeCrop(area: Area, [across, down]: Corner, right: number, below: number, ratio: number, smallest: Size): Area {
  const [fromRight, fromBelow] = [across < 0, down < 0];
  const room = {
    width: fromRight ? area.x + area.width : 1 - area.x, height: fromBelow ? area.y + area.height : 1 - area.y,
  };
  const [wider, higher] = [across * right, down * below * ratio];
  const wanted = area.width + (Math.abs(wider) > Math.abs(higher) ? wider : higher);
  const most = Math.min(room.width, room.height * ratio);
  const width = Math.min(Math.max(wanted, smallest.width, smallest.height * ratio), most);
  const height = width / ratio;
  return { x: fromRight ? area.x + area.width - width : area.x, y: fromBelow ? area.y + area.height - height : area.y, width, height };
}

/** The steps of an edit that is still open. A movement shows many of them, but only its end can be undone. */
export function createEditHistory(start: PhotoEdit | null) {
  let kept: readonly PhotoEdit[] = [start ?? noEdit];
  let at = 0;
  let current = kept[0];
  const go = (to: number) => { current = kept[at = to]; };
  return {
    get current() { return current; },
    get canUndo() { return at > 0; },
    get canRedo() { return at < kept.length - 1; },
    show(change: Partial<PhotoEdit>): void { current = { ...current, ...change }; },
    keep(): void {
      current = { ...current, crop: tidyArea(current.crop) };
      if (sameEdit(current, kept[at])) return;
      kept = [...kept.slice(0, at + 1), current];
      at++;
    },
    /** Takes back a movement that did not end. */
    drop(): void { current = kept[at]; },
    undo(): void { if (at > 0) go(at - 1); },
    redo(): void { if (at < kept.length - 1) go(at + 1); },
  };
}

/** The smallest crop that can still be taken hold of on a frame with this size on the screen. */
export const smallestCrop = (frame: Size, pixels: number): Size => ({
  width: Math.min(1, Math.max(minCrop, pixels / frame.width)), height: Math.min(1, Math.max(minCrop, pixels / frame.height)),
});
