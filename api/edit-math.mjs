/**
 * What the steps of a photo edit mean. The API and the website share this file, and Android repeats
 * it in PhotoEdit.kt, so that the picture in the editor is the one that everybody sees afterwards.
 *
 * The steps apply in this order, always to the original after the rotation of its EXIF data:
 *  1. `turns`: quarter turns clockwise.
 *  2. `angle`: degrees clockwise, around the middle. Only the largest rectangle in the shape of the
 *     photo that has no empty corners stays. It is called the frame here.
 *  3. `crop`: the part of the frame that stays, as fractions of its width and height.
 *  4. `brightness`, `contrast` and `saturation`: one matrix for the sRGB values, cut off once at the end.
 */

export const maxAngle = 45;
/** The shortest side of a crop, as a share of the frame. */
export const minCrop = 0.05;
/** The longest side of the edited picture, in pixels. It is the same as that of other previews. */
export const previewSide = 2048;

const sliders = ["brightness", "contrast", "saturation"];
const sides = ["x", "y", "width", "height"];
const wholeFrame = Object.freeze({ x: 0, y: 0, width: 1, height: 1 });

export const noEdit = Object.freeze({ turns: 0, angle: 0, crop: wholeFrame, brightness: 0, contrast: 0, saturation: 0 });

const clamp = (value, least, most) => Math.min(Math.max(value, least), most);
const round = (value) => Math.round(value * 100_000) / 100_000;

/** Keeps an area inside the picture, with as many digits as are stored. */
export function tidyArea({ x, y, width, height }) {
  const left = round(clamp(x, 0, 1));
  const top = round(clamp(y, 0, 1));
  return { x: left, y: top, width: round(Math.min(width, 1 - left)), height: round(Math.min(height, 1 - top)) };
}

export const sameArea = (a, b) => sides.every((side) => a[side] === b[side]);

/** No edit and one without effect are the same. */
export function sameEdit(a, b) {
  const [first, second] = [a ?? noEdit, b ?? noEdit];
  return ["turns", "angle", ...sliders].every((key) => first[key] === second[key]) && sameArea(first.crop, second.crop);
}

/** Turns the whole edit by 90 degrees clockwise, together with what is cropped. */
export function turnRight(edit) {
  const { x, y, width, height } = edit.crop;
  return { ...edit, turns: (edit.turns + 1) % 4, crop: tidyArea({ x: 1 - y - height, y: x, width: height, height: width }) };
}

const turnedSize = ({ width, height }, turns) => turns % 2 ? { width: height, height: width } : { width, height };

/** The size of what is left after turning and straightening, in pixels of the original. */
export function frameSize(photo, { turns, angle }) {
  const { width, height } = turnedSize(photo, turns);
  const radians = Math.abs(angle) * Math.PI / 180;
  const scale = 1 / (Math.cos(radians) + Math.max(width / height, height / width) * Math.sin(radians));
  return { width: width * scale, height: height * scale };
}

/** The size of the edited picture in pixels. It is never larger than what the original has to offer. */
export function resultSize(photo, edit, longest = previewSide) {
  const frame = frameSize(photo, edit);
  const width = frame.width * edit.crop.width;
  const height = frame.height * edit.crop.height;
  const scale = Math.min(1, longest / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

/** Finds the place in the photo that a place in the edited picture shows. Both are fractions. */
export function sourcePoint(photo, edit, { x, y }) {
  const { width, height } = turnedSize(photo, edit.turns);
  const frame = frameSize(photo, edit);
  const across = (edit.crop.x + x * edit.crop.width - 0.5) * frame.width;
  const down = (edit.crop.y + y * edit.crop.height - 0.5) * frame.height;
  const radians = edit.angle * Math.PI / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  let point = { x: 0.5 + (across * cos + down * sin) / width, y: 0.5 + (down * cos - across * sin) / height };
  for (let turn = 0; turn < edit.turns; turn++) point = { x: point.y, y: 1 - point.x };
  return point;
}

/** Finds the place in the edited picture where a place of the photo went, which may be outside of it. */
export function shownPoint(photo, edit, point) {
  const { width, height } = turnedSize(photo, edit.turns);
  const frame = frameSize(photo, edit);
  let turned = { x: point.x, y: point.y };
  for (let turn = 0; turn < edit.turns; turn++) turned = { x: 1 - turned.y, y: turned.x };
  const across = (turned.x - 0.5) * width;
  const down = (turned.y - 0.5) * height;
  const radians = edit.angle * Math.PI / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  return {
    x: ((across * cos - down * sin) / frame.width + 0.5 - edit.crop.x) / edit.crop.width,
    y: ((across * sin + down * cos) / frame.height + 0.5 - edit.crop.y) / edit.crop.height,
  };
}

const around = ({ x, y }, width, height) => {
  const [left, top] = [Math.max(0, x - width / 2), Math.max(0, y - height / 2)];
  return tidyArea({ x: left, y: top, width: Math.min(1, x + width / 2) - left, height: Math.min(1, y + height / 2) - top });
};
const middle = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });

/**
 * Where a marked face of the photo is in the edited picture, or null when its middle was cut off.
 * A straightened photo turns the face a little, but its box stays upright and keeps its size.
 */
export function shownArea(photo, edit, area) {
  if (!edit) return area;
  const center = shownPoint(photo, edit, middle(area));
  if (!(center.x > 0 && center.x < 1 && center.y > 0 && center.y < 1)) return null;
  const size = turnedSize({ width: area.width * photo.width, height: area.height * photo.height }, edit.turns);
  const frame = frameSize(photo, edit);
  return around(center, size.width / (frame.width * edit.crop.width), size.height / (frame.height * edit.crop.height));
}

/** The opposite of `shownArea`: where a box that was drawn on the edited picture is in the photo. */
export function sourceArea(photo, edit, area) {
  if (!edit) return area;
  const frame = frameSize(photo, edit);
  const size = turnedSize({
    width: area.width * edit.crop.width * frame.width, height: area.height * edit.crop.height * frame.height,
  }, edit.turns);
  return around(sourcePoint(photo, edit, middle(area)), size.width / photo.width, size.height / photo.height);
}

const luma = [0.2126, 0.7152, 0.0722];

/**
 * Three rows of factors for red, green and blue, and what to add to each of them, for values from 0 to 1.
 * Brightness multiplies, contrast moves values away from the middle, and saturation moves them away from grey.
 */
export function colorMatrix({ brightness, contrast, saturation }) {
  const strength = 2 ** (contrast / 100);
  const gain = strength * 2 ** (brightness / 100);
  const color = 1 + saturation / 100;
  return {
    rows: [0, 1, 2].map((row) => luma.map((share, column) => gain * (share * (1 - color) + (row === column ? color : 0)))),
    offset: 0.5 * (1 - strength),
  };
}

const hasColors = (edit) => sliders.some((slider) => edit[slider] !== 0);

/** Applies the colors to pixels of four bytes each: red, green, blue and an opacity that stays as it is. */
export function applyColors(pixels, edit) {
  if (!hasColors(edit)) return pixels;
  const { rows: [[a, b, c], [d, e, f], [g, h, i]], offset } = colorMatrix(edit);
  const add = offset * 255 + 0.5;
  const byte = (value) => value <= 0 ? 0 : value >= 255 ? 255 : value;
  for (let at = 0; at < pixels.length; at += 4) {
    const [red, green, blue] = [pixels[at], pixels[at + 1], pixels[at + 2]];
    pixels[at] = Math.floor(byte(a * red + b * green + c * blue + add));
    pixels[at + 1] = Math.floor(byte(d * red + e * green + f * blue + add));
    pixels[at + 2] = Math.floor(byte(g * red + h * green + i * blue + add));
  }
  return pixels;
}

/**
 * Chooses the colors for the Auto enhance button from a small copy of the unedited photo, in the same
 * four bytes. It stretches the range of tones, within limits, and freshens up pale photos a little.
 */
export function autoColors(pixels) {
  const tones = new Uint32Array(256);
  let color = 0;
  const count = pixels.length / 4;
  for (let at = 0; at < pixels.length; at += 4) {
    const [red, green, blue] = [pixels[at], pixels[at + 1], pixels[at + 2]];
    tones[Math.min(255, Math.floor(luma[0] * red + luma[1] * green + luma[2] * blue + 0.5))]++;
    const most = Math.max(red, green, blue);
    if (most) color += (most - Math.min(red, green, blue)) / most;
  }
  // A few very dark or bright pixels do not count.
  const few = count * 0.005;
  let [dark, bright] = [0, 255];
  for (let sum = tones[0]; sum <= few && dark < 255; sum += tones[++dark]);
  for (let sum = tones[255]; sum <= few && bright > 0; sum += tones[--bright]);
  const [low, high] = [dark / 255, bright / 255];
  // There is nothing to stretch in a photo of one tone.
  if (high - low < 0.1) return { brightness: 0, contrast: 0, saturation: 0 };
  // These two together turn `low` into black and `high` into white.
  const steps = (factor) => Math.round(100 * Math.log2(factor));
  const pale = color / count;
  return {
    brightness: clamp(steps(1 / (high + low)), -30, 60),
    contrast: clamp(steps(1 + 2 * low / (high - low)), 0, 50),
    // Without any color it is a black-and-white photo.
    saturation: pale < 0.02 ? 0 : clamp(Math.round((0.4 - pale) * 50), 0, 20),
  };
}

/**
 * Where the pixels of the edited picture come from. `place` turns a place in the upright photo into
 * one in the file, when the camera stored it lying down; both are fractions.
 *
 * `region` is the part of the file that is needed, in pixels, and `width` and `height` are what to
 * scale it to before `drawEdit` takes the result from it.
 */
export function planEdit(photo, edit, { stored = photo, place = (point) => point, longest = previewSide } = {}) {
  const size = resultSize(photo, edit, longest);
  const corner = (x, y) => {
    const point = place(sourcePoint(photo, edit, { x, y }));
    return { x: point.x * stored.width, y: point.y * stored.height };
  };
  const [start, right, below] = [corner(0, 0), corner(1, 0), corner(0, 1)];
  const end = { x: right.x + below.x - start.x, y: right.y + below.y - start.y };
  const corners = [start, right, below, end];
  const bounds = (axis) => {
    const values = corners.map((point) => point[axis]);
    const from = Math.min(...values);
    return { from, length: Math.max(...values) - from };
  };
  // Without a small angle the picture is a rectangle in the file too, and no pixel has to be mixed with others.
  const isStraight = edit.angle === 0;
  const isLying = isStraight && Math.abs(right.y - start.y) > Math.abs(right.x - start.x);
  const [across, down] = [
    { exact: bounds("x"), most: stored.width, target: isLying ? size.height : size.width },
    { exact: bounds("y"), most: stored.height, target: isLying ? size.width : size.height },
  ].map(({ exact, most, target }) => {
    if (isStraight) {
      const length = clamp(size.scale === 1 ? target : Math.round(exact.length), 1, most);
      return { from: clamp(Math.round(exact.from), 0, most - length), length, scaled: target, exact };
    }
    const margin = 2 / size.scale;
    const from = clamp(Math.floor(exact.from - margin), 0, most - 1);
    const length = clamp(Math.ceil(exact.from + exact.length + margin), from + 1, most) - from;
    return { from, length, scaled: Math.max(1, Math.round(length * size.scale)), exact: { from, length } };
  });
  const scaled = { width: across.scaled, height: down.scaled };
  // Rounding the region of a straight picture does not move the picture between the pixels.
  const inside = (point) => ({
    x: (point.x - across.exact.from) / across.exact.length * scaled.width,
    y: (point.y - down.exact.from) / down.exact.length * scaled.height,
  });
  const [origin, toRight, toBelow] = [inside(start), inside(right), inside(below)];
  return {
    size: { width: size.width, height: size.height },
    region: { left: across.from, top: down.from, width: across.length, height: down.length },
    width: scaled.width, height: scaled.height,
    origin,
    stepRight: { x: (toRight.x - origin.x) / size.width, y: (toRight.y - origin.y) / size.width },
    stepDown: { x: (toBelow.x - origin.x) / size.height, y: (toBelow.y - origin.y) / size.height },
  };
}

/**
 * Draws the edited picture from the scaled region of a plan. `data` has one byte for each of the
 * `channels`: grey, grey with opacity, or red, green and blue without or with opacity.
 */
export function drawEdit(plan, edit, data, channels) {
  const { size, width, height, origin, stepRight, stepDown } = plan;
  const pixels = new Uint8ClampedArray(size.width * size.height * 4);
  const isGrey = channels < 3;
  const opacity = channels % 2 ? -1 : channels - 1;
  const places = [0, isGrey ? 0 : 1, isGrey ? 0 : 2, opacity];
  let to = 0;
  for (let row = 0; row < size.height; row++) {
    for (let column = 0; column < size.width; column++) {
      // From the middle of one pixel to the space between the middles of up to four others.
      const x = clamp(origin.x + (column + 0.5) * stepRight.x + (row + 0.5) * stepDown.x - 0.5, 0, width - 1);
      const y = clamp(origin.y + (column + 0.5) * stepRight.y + (row + 0.5) * stepDown.y - 0.5, 0, height - 1);
      // A tiny share of the next pixel is only a rounding error.
      const [left, top] = [Math.floor(x + 1e-6), Math.floor(y + 1e-6)];
      const [toRight, toBelow] = [Math.max(0, x - left), Math.max(0, y - top)];
      const first = (top * width + left) * channels;
      const next = left + 1 < width ? channels : 0;
      const under = top + 1 < height ? width * channels : 0;
      for (let channel = 0; channel < 4; channel++) {
        const place = places[channel];
        if (place < 0) { pixels[to++] = 255; continue; }
        const at = first + place;
        const above = data[at] + (data[at + next] - data[at]) * toRight;
        const below = data[at + under] + (data[at + under + next] - data[at + under]) * toRight;
        pixels[to++] = above + (below - above) * toBelow;
      }
    }
  }
  return applyColors(pixels, edit);
}
