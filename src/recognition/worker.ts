/** Finds and reads faces apart from the page, which stays usable meanwhile. Nothing leaves this browser. */
import type * as Runtime from "onnxruntime-web";
import cpuCode from "onnxruntime-web/wasm?url";
import gpuCode from "onnxruntime-web/webgpu?url";
import { loadFiles } from "./files";
import { checkAnswer, checkInput } from "./models";
import { faceArea, faceSide, findFaces, readFace, toFaceData } from "./pipeline";
import type { Model, Pixels } from "./pipeline";
import type { ScannedFace } from "./recognition";

export type Task =
  | { readonly type: "start"; readonly gpu: boolean }
  | { readonly type: "read"; readonly photo: Blob | Pixels };

export type Answer =
  | { readonly type: "progress"; readonly bytes: number }
  | { readonly type: "ready" }
  /** `unsuitable`: this device or browser cannot do it, and trying again does not help. */
  | { readonly type: "failed"; readonly unsuitable: boolean; readonly message: string }
  | { readonly type: "faces"; readonly faces: readonly ScannedFace[] }
  /** A picture that only the page itself can decode, such as a drawing. */
  | { readonly type: "undecoded" };

/** The longest side of a preview. Larger pictures only occur in the demo, which has no previews. */
const longestSide = 2048;

class Unsuitable extends Error {}

let ort: typeof Runtime;
let detector: Model;
let recognizer: Model;
/** Set while the graphics card is in use, to go on without it. */
let recognizerFile: Uint8Array<ArrayBuffer> | undefined;

async function open(file: Uint8Array, provider: "wasm" | "webgpu"): Promise<Model> {
  const session = await ort.InferenceSession.create(file, { executionProviders: [provider], logSeverityLevel: 3 });
  const [name] = session.inputNames;
  return async (input, height, width) => {
    const answers = await session.run({ [name]: new ort.Tensor("float32", input, [1, 3, height, width]) });
    return Object.fromEntries(Object.entries(answers).map(([key, { data }]) => [key, data as Float32Array]));
  };
}

/** Processors and graphics drivers can calculate wrongly, so each one answers a known question first. */
async function openRecognizer(file: Uint8Array, provider: "wasm" | "webgpu"): Promise<Model> {
  const model = await open(file, provider);
  const data = toFaceData((await model(checkInput(), faceSide, faceSide)).fc1);
  if (!checkAnswer(data)) throw new Unsuitable("This device calculates differently from others, so its results could not be compared.");
  return model;
}

/** Some browsers return noise instead of the picture, to protect against tracking. */
function checkCanvas(): void {
  const side = 16;
  const pixels = new ImageData(side, side);
  for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i % 4 === 3 ? 255 : i * 7 % 256;
  const context = new OffscreenCanvas(side, side).getContext("2d", { willReadFrequently: true })!;
  context.putImageData(pixels, 0, 0);
  const { data } = context.getImageData(0, 0, side, side);
  if (data.some((value, index) => Math.abs(value - pixels.data[index]) > 1)) {
    throw new Unsuitable("This browser hides the content of pictures from websites, so faces cannot be found here.");
  }
}

async function start(gpu: boolean): Promise<void> {
  checkCanvas();
  let shown = 0;
  const files = await loadFiles(gpu, (bytes) => {
    if (performance.now() - shown < 100) return;
    shown = performance.now();
    answer({ type: "progress", bytes });
  });
  try {
    ort = await import(/* @vite-ignore */ new URL(gpu ? gpuCode : cpuCode, location.origin).href) as typeof Runtime;
  } catch {
    throw new Error("The recognition files could not be downloaded. Reload the page, then try again.");
  }
  // More threads would need headers that can break signing in and showing private photos.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = files.runtime;
  try {
    // Both find the same faces, and moving the answers of this model to and from the graphics card takes longer.
    detector = await open(files.detector, "wasm");
    recognizerFile = gpu ? files.recognizer : undefined;
    recognizer = await openRecognizer(files.recognizer, gpu ? "webgpu" : "wasm").catch((error: unknown) => {
      if (!gpu) throw error;
      return withoutGpu();
    });
  } catch (error) {
    throw error instanceof Unsuitable ? error
      : new Unsuitable(`Face recognition could not be started on this device. ${error instanceof Error ? error.message : ""}`.trim());
  }
}

function withoutGpu(): Promise<Model> {
  const file = recognizerFile!;
  recognizerFile = undefined;
  return openRecognizer(file, "wasm");
}

async function pixelsOf(photo: Blob): Promise<Pixels | undefined> {
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(photo, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  } catch {
    return undefined;
  }
  const scale = Math.min(1, longestSide / Math.max(picture.width, picture.height));
  const [width, height] = [picture.width, picture.height].map((side) => Math.max(1, Math.round(side * scale)));
  const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
  context.drawImage(picture, 0, 0, width, height);
  picture.close();
  return context.getImageData(0, 0, width, height);
}

async function read(photo: Pixels): Promise<readonly ScannedFace[]> {
  const faces: ScannedFace[] = [];
  for (const face of await findFaces(photo, detector)) {
    let data: Int8Array;
    try {
      data = await readFace(photo, face, recognizer);
    } catch (error) {
      if (!recognizerFile) throw error;
      // The graphics card can be taken away, for example when the computer sleeps.
      recognizer = await withoutGpu();
      data = await readFace(photo, face, recognizer);
    }
    faces.push({ area: faceArea(photo, face), data });
  }
  return faces;
}

const answer = (message: Answer) => self.postMessage(message);

self.onmessage = async ({ data: task }: MessageEvent<Task>) => {
  try {
    if (task.type === "start") {
      await start(task.gpu);
      answer({ type: "ready" });
      return;
    }
    const pixels = task.photo instanceof Blob ? await pixelsOf(task.photo) : task.photo;
    answer(pixels ? { type: "faces", faces: await read(pixels) } : { type: "undecoded" });
  } catch (error) {
    answer({ type: "failed", unsuitable: error instanceof Unsuitable, message: error instanceof Error ? error.message : "Face recognition failed." });
  }
};