/**
 * Everything between a photo and its face data except the two models themselves. The Android app
 * does the same in FacePipeline.kt, with the same operations in the same order, because the face
 * data of different devices is compared. A change that can change a result therefore needs a new
 * version in models.ts, in the app and in the API. The browser's own scaling is never used: it
 * differs between browsers.
 */
import type { FaceArea } from "../face-areas.ts";

/** A decoded photo: red, green, blue and alpha of every pixel, row by row. */
export interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/** A face in pixels of the photo. */
export interface DetectedFace {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly score: number;
  /** Across and down for the eyes, the tip of the nose and the corners of the mouth. */
  readonly landmarks: readonly number[];
}

/** Runs a model on one picture whose three colours follow each other. */
export type Model = (input: Float32Array, height: number, width: number) => Promise<Readonly<Record<string, Float32Array>>>;

/** The longer sides in which faces are searched. The small picture shows the faces that fill a photo. */
const searchSides = [1280, 320] as const;
const strides = [8, 16, 32] as const;
const leastScore = 0.7;
/** Two frames that share more than this are the same face. */
const sameFace = 0.3;
/** Faces that are narrower in the photo, in pixels, look too much alike. */
export const smallestFace = 24;
/** The most faces that Galleb stores for one photo. */
export const mostFaces = 90;
/** The smallest side of an area, as a share of the photo. */
const smallestShare = 0.005;

/** The side of the picture of one face. */
export const faceSide = 112;
/** Where SFace expects the landmarks in that picture. */
const template = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041] as const;
const mostSamples = 8;

/** The size of face data in bytes. */
export const dataLength = 128;

/** Which parts of which pixels make up each pixel of a shorter side. */
function shares(from: number, to: number) {
  const first = new Int32Array(to);
  const last = new Int32Array(to);
  const weights: number[][] = [];
  for (let index = 0; index < to; index++) {
    const start = (index * from) / to;
    const end = ((index + 1) * from) / to;
    first[index] = Math.floor(start);
    last[index] = Math.min(from, Math.ceil(end)) - 1;
    const own: number[] = [];
    let total = 0;
    for (let pixel = first[index]; pixel <= last[index]; pixel++) {
      const share = Math.min(pixel + 1, end) - Math.max(pixel, start);
      own.push(share);
      total += share;
    }
    weights.push(own.map((share) => share / total));
  }
  return { first, last, weights };
}

/** Reduces a photo to a longer side by averaging the pixels. Smaller photos stay as they are. */
export function shrink(photo: Pixels, side: number): Pixels {
  const longest = Math.max(photo.width, photo.height);
  if (longest <= side) return photo;
  const width = Math.max(1, Math.floor((photo.width * side) / longest + 0.5));
  const height = Math.max(1, Math.floor((photo.height * side) / longest + 0.5));
  const across = shares(photo.width, width);
  const down = shares(photo.height, height);
  const data = new Uint8Array(width * height * 4);
  const row = new Float64Array(width * 3);
  const sum = new Float64Array(width * 3);
  let read = -1;
  for (let y = 0; y < height; y++) {
    sum.fill(0);
    for (let from = down.first[y]; from <= down.last[y]; from++) {
      if (from !== read) {
        read = from;
        for (let x = 0; x < width; x++) {
          const own = across.weights[x];
          let red = 0;
          let green = 0;
          let blue = 0;
          let at = (from * photo.width + across.first[x]) * 4;
          for (let index = 0; index < own.length; index++, at += 4) {
            red += own[index] * photo.data[at];
            green += own[index] * photo.data[at + 1];
            blue += own[index] * photo.data[at + 2];
          }
          row[3 * x] = red;
          row[3 * x + 1] = green;
          row[3 * x + 2] = blue;
        }
      }
      const weight = down.weights[y][from - down.first[y]];
      for (let index = 0; index < sum.length; index++) sum[index] += weight * row[index];
    }
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      for (let colour = 0; colour < 3; colour++) data[at + colour] = Math.floor(sum[3 * x + colour] + 0.5);
      data[at + 3] = 255;
    }
  }
  return { width, height, data };
}

/** The picture as YuNet takes it: blue, green, red, with black up to the next multiple of 32. */
function searchInput(picture: Pixels) {
  const width = Math.ceil(picture.width / 32) * 32;
  const height = Math.ceil(picture.height / 32) * 32;
  const input = new Float32Array(3 * width * height);
  for (let y = 0; y < picture.height; y++) {
    for (let x = 0; x < picture.width; x++) {
      const from = (y * picture.width + x) * 4;
      const to = y * width + x;
      input[to] = picture.data[from + 2];
      input[to + width * height] = picture.data[from + 1];
      input[to + 2 * width * height] = picture.data[from];
    }
  }
  return { input, width, height };
}

const share = (value: number): number => Math.min(Math.max(value, 0), 1);

async function search(photo: Pixels, side: number, detector: Model): Promise<DetectedFace[]> {
  const picture = shrink(photo, side);
  const { input, width, height } = searchInput(picture);
  const found = await detector(input, height, width);
  const across = photo.width / picture.width;
  const down = photo.height / picture.height;
  const faces: DetectedFace[] = [];
  for (const stride of strides) {
    const seen = found[`cls_${stride}`];
    const certain = found[`obj_${stride}`];
    const boxes = found[`bbox_${stride}`];
    const points = found[`kps_${stride}`];
    const columns = width / stride;
    for (let index = 0; index < seen.length; index++) {
      const score = Math.sqrt(share(seen[index]) * share(certain[index]));
      if (!(score >= leastScore)) continue;
      const column = index % columns;
      const line = Math.floor(index / columns);
      const middleX = (column + boxes[4 * index]) * stride;
      const middleY = (line + boxes[4 * index + 1]) * stride;
      const boxWidth = Math.exp(boxes[4 * index + 2]) * stride;
      const boxHeight = Math.exp(boxes[4 * index + 3]) * stride;
      const landmarks: number[] = [];
      for (let point = 0; point < 5; point++) {
        landmarks.push((points[10 * index + 2 * point] + column) * stride * across,
          (points[10 * index + 2 * point + 1] + line) * stride * down);
      }
      faces.push({
        x: (middleX - boxWidth / 2) * across, y: (middleY - boxHeight / 2) * down,
        width: boxWidth * across, height: boxHeight * down, score, landmarks,
      });
    }
  }
  return faces;
}

function overlap(a: DetectedFace, b: DetectedFace): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const shared = width * height;
  return shared / (a.width * a.height + b.width * b.height - shared);
}

/** All faces that are large enough to be recognised, the clearest first. */
export async function findFaces(photo: Pixels, detector: Model): Promise<readonly DetectedFace[]> {
  const found: DetectedFace[] = [];
  for (const [index, side] of searchSides.entries()) {
    if (index && Math.max(photo.width, photo.height) <= side) continue;
    found.push(...await search(photo, side, detector));
  }
  const faces: DetectedFace[] = [];
  for (const face of found.sort((a, b) => b.score - a.score)) {
    if (faces.every((other) => overlap(face, other) <= sameFace)) faces.push(face);
  }
  return faces.filter((face) => {
    const { width, height } = faceArea(photo, face);
    return face.width >= smallestFace && width >= smallestShare && height >= smallestShare;
  }).slice(0, mostFaces);
}

/** The frame of a face as shares of the photo, without what lies outside. */
export function faceArea(photo: { readonly width: number; readonly height: number }, face: DetectedFace): FaceArea {
  const left = share(face.x / photo.width);
  const top = share(face.y / photo.height);
  return {
    x: left, y: top,
    width: share((face.x + face.width) / photo.width) - left, height: share((face.y + face.height) / photo.height) - top,
  };
}

/**
 * Turns, moves and scales a face so that its landmarks lie as close as possible to those of the
 * template, and returns the picture as SFace takes it: red, green, blue. Large faces are averaged
 * from several places per pixel.
 */
export function alignFace(photo: Pixels, landmarks: readonly number[]): Float32Array {
  let [meanX, meanY, toX, toY] = [0, 0, 0, 0];
  for (let point = 0; point < 5; point++) {
    meanX += landmarks[2 * point] / 5;
    meanY += landmarks[2 * point + 1] / 5;
    toX += template[2 * point] / 5;
    toY += template[2 * point + 1] / 5;
  }
  let [size, along, turned] = [0, 0, 0];
  for (let point = 0; point < 5; point++) {
    const x = template[2 * point] - toX;
    const y = template[2 * point + 1] - toY;
    const photoX = landmarks[2 * point] - meanX;
    const photoY = landmarks[2 * point + 1] - meanY;
    size += x * x + y * y;
    along += x * photoX + y * photoY;
    turned += x * photoY - y * photoX;
  }
  const p = along / size;
  const q = turned / size;
  const startX = meanX - p * toX + q * toY;
  const startY = meanY - q * toX - p * toY;
  const samples = Math.min(mostSamples, Math.max(1, Math.ceil(Math.sqrt(p * p + q * q))));
  const { width, height, data } = photo;
  const face = new Float32Array(3 * faceSide * faceSide);
  const sum = [0, 0, 0];
  // Everything outside the photo is black.
  const add = (x: number, y: number, weight: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const at = (y * width + x) * 4;
    sum[0] += weight * data[at];
    sum[1] += weight * data[at + 1];
    sum[2] += weight * data[at + 2];
  };
  for (let row = 0; row < faceSide; row++) {
    for (let column = 0; column < faceSide; column++) {
      sum[0] = sum[1] = sum[2] = 0;
      for (let down = 0; down < samples; down++) {
        const y = row + (down + 0.5) / samples - 0.5;
        for (let across = 0; across < samples; across++) {
          const x = column + (across + 0.5) / samples - 0.5;
          const photoX = p * x - q * y + startX;
          const photoY = q * x + p * y + startY;
          const left = Math.floor(photoX);
          const top = Math.floor(photoY);
          const right = photoX - left;
          const below = photoY - top;
          add(left, top, (1 - right) * (1 - below));
          add(left + 1, top, right * (1 - below));
          add(left, top + 1, (1 - right) * below);
          add(left + 1, top + 1, right * below);
        }
      }
      const to = row * faceSide + column;
      for (let colour = 0; colour < 3; colour++) {
        face[to + colour * faceSide * faceSide] = sum[colour] / (samples * samples);
      }
    }
  }
  return face;
}

/** The answer of SFace in 128 whole numbers from -127 to 127, so that every device compares it exactly alike. */
export function toFaceData(answer: Float32Array): Int8Array {
  let largest = 0;
  for (const value of answer) largest = Math.max(largest, Math.abs(value));
  if (answer.length !== dataLength || !(largest > 0) || largest === Infinity) throw new Error("The face could not be read.");
  return Int8Array.from(answer, (value) => Math.floor((value / largest) * 127 + 0.5));
}

export const readFace = async (photo: Pixels, face: DetectedFace, recognizer: Model): Promise<Int8Array> =>
  toFaceData((await recognizer(alignFace(photo, face.landmarks), faceSide, faceSide)).fc1);
