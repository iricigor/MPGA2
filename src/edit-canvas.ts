import { applyColors, autoColors, drawEdit, planEdit, resultSize, shownPoint, uprightSize } from "./photo-edit.ts";
import type { EditedPicture, PhotoEdit, Size } from "./photo-edit.ts";
import type { Photo } from "./store.ts";

/** A decoded photo without its edit. Its size is that of the original, which can be larger than the picture. */
export interface UneditedPhoto {
  readonly image: HTMLImageElement;
  readonly size: Size;
  release(): void;
}

const loadingTime = 60_000;

async function download(media: NonNullable<Photo["media"]>): Promise<Blob> {
  const get = async (refresh: boolean) => fetch(await media("unedited", refresh), {
    cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(loadingTime),
  });
  let response = await get(false);
  if (!response.ok) response = await get(true);
  if (!response.ok) throw new Error("The photo could not be loaded.");
  return response.blob();
}

/** Loads the picture to edit. It comes as a blob, because a canvas gives no pixels of a file from another address. */
export async function openUnedited(photo: Photo): Promise<UneditedPhoto> {
  const own = photo.media && URL.createObjectURL(await download(photo.media));
  const release = () => { if (own) URL.revokeObjectURL(own); };
  const image = new Image();
  image.src = own ?? photo.unedited?.url ?? photo.url;
  try {
    await image.decode();
  } catch {
    release();
    throw new Error("This browser cannot open the photo.");
  }
  return { image, size: uprightSize(photo, { width: image.naturalWidth, height: image.naturalHeight }), release };
}

function canvasOf({ width, height }: Size): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  return [canvas, contextOf(canvas)];
}

function contextOf(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser cannot edit photos.");
  context.imageSmoothingQuality = "high";
  return context;
}

/** What the API does with a saved edit, for the demo, which cannot ask it. */
export async function renderInBrowser(photo: Photo, edit: PhotoEdit): Promise<EditedPicture> {
  const { image, size, release } = await openUnedited(photo);
  try {
    const plan = planEdit(size, edit);
    const [, part] = canvasOf(plan);
    const across = image.naturalWidth / size.width;
    const down = image.naturalHeight / size.height;
    const { left, top, width, height } = plan.region;
    part.drawImage(image, left * across, top * down, width * across, height * down, 0, 0, plan.width, plan.height);
    const pixels = drawEdit(plan, edit, part.getImageData(0, 0, plan.width, plan.height).data, 4);
    const [canvas, result] = canvasOf(plan.size);
    result.putImageData(new ImageData(pixels, plan.size.width, plan.size.height), 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.85));
    if (!blob) throw new Error("The edited photo could not be created. Try again.");
    return { url: URL.createObjectURL(blob), shown: plan.size, unedited: size };
  } finally {
    release();
  }
}

/** Chooses the colors for the Auto enhance button. */
export function measureColors({ image, size }: UneditedPhoto) {
  const scale = Math.min(1, 256 / Math.max(size.width, size.height));
  const [width, height] = [size.width, size.height].map((side) => Math.max(1, Math.round(side * scale)));
  const [, context] = canvasOf({ width, height });
  context.drawImage(image, 0, 0, width, height);
  return autoColors(context.getImageData(0, 0, width, height).data);
}

/** Shows edits on a canvas while they are made, fast enough to follow a slider. */
export function createEditPreview(canvas: HTMLCanvasElement, { image, size }: UneditedPhoto) {
  const context = contextOf(canvas);
  let shape = "";
  /** The turned, straightened and cropped photo before its colors, which change most often. */
  let plain: ImageData | undefined;

  function drawShape(edit: PhotoEdit, { width, height }: Size): void {
    const [start, right, below] = [[0, 0], [1, 0], [0, 1]].map(([x, y]) => {
      const point = shownPoint(size, edit, { x, y });
      return { x: point.x * width, y: point.y * height };
    });
    Object.assign(canvas, { width, height });
    context.imageSmoothingQuality = "high";
    context.setTransform(
      (right.x - start.x) / image.naturalWidth, (right.y - start.y) / image.naturalWidth,
      (below.x - start.x) / image.naturalHeight, (below.y - start.y) / image.naturalHeight, start.x, start.y,
    );
    context.drawImage(image, 0, 0);
    plain = context.getImageData(0, 0, width, height);
  }

  return (edit: PhotoEdit, longest: number): void => {
    const { width, height } = resultSize(size, edit, longest);
    const { x, y, width: across, height: down } = edit.crop;
    const next = [edit.turns, edit.angle, x, y, across, down, width, height].join();
    if (!plain || next !== shape) {
      drawShape(edit, { width, height });
      shape = next;
    }
    const colored = new ImageData(new Uint8ClampedArray(plain!.data), width, height);
    applyColors(colored.data, edit);
    context.putImageData(colored, 0, 0);
  };
}
