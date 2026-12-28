import { downloadSize } from "./files";
import type { Pixels } from "./pipeline";
import type { ScannedFace } from "./recognition";
import type { Answer, Task } from "./worker";

/** The smallest WebAssembly module that uses SIMD, which the runtime needs. */
const simdModule = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

/** This device or browser cannot recognize faces. Tagging by hand still works. */
export class UnsuitableDevice extends Error {}

export interface DeviceCheck {
  readonly gpu: boolean;
  /** Bytes to download before the first photo. */
  readonly download: number;
}

/** Not yet in the DOM types of TypeScript. */
type WithGpu = { gpu?: { requestAdapter(): Promise<unknown> } };

/** What this browser can do; undefined when it cannot recognize faces. Downloads nothing. */
export async function checkDevice(): Promise<DeviceCheck | undefined> {
  const suitable = typeof Worker === "function" && typeof OffscreenCanvas === "function" && typeof caches === "object" &&
    typeof DecompressionStream === "function" && typeof WebAssembly === "object" && WebAssembly.validate(simdModule) && Boolean(crypto.subtle);
  if (!suitable) return undefined;
  const gpu = Boolean(await (navigator as WithGpu).gpu?.requestAdapter().catch(() => null));
  return { gpu, download: await downloadSize(gpu) };
}

export interface FaceReader {
  prepare(onProgress: (bytes: number) => void): Promise<void>;
  /** The faces of one photo; undefined when the picture is damaged. One photo at a time. */
  read(photo: Blob): Promise<readonly ScannedFace[] | undefined>;
  close(): void;
}

export function createFaceReader({ gpu }: DeviceCheck): FaceReader {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });

  const ask = (task: Task, onProgress?: (bytes: number) => void) => new Promise<Answer>((resolve, reject) => {
    worker.onmessage = ({ data: answer }: MessageEvent<Answer>) => {
      if (answer.type === "progress") onProgress?.(answer.bytes);
      else if (answer.type === "failed") reject(answer.unsuitable ? new UnsuitableDevice(answer.message) : new Error(answer.message));
      else resolve(answer);
    };
    worker.onerror = () => reject(new Error("Face recognition stopped unexpectedly. Reload the page, then try again."));
    worker.postMessage(task);
  });

  return {
    async prepare(onProgress) { await ask({ type: "start", gpu }, onProgress); },
    async read(photo) {
      let answer = await ask({ type: "read", photo });
      if (answer.type === "undecoded") {
        const pixels = await pixelsOf(photo);
        if (!pixels) return undefined;
        answer = await ask({ type: "read", photo: pixels });
      }
      return answer.type === "faces" ? answer.faces : undefined;
    },
    close: () => worker.terminate(),
  };
}

/** Decodes a picture that a worker cannot, such as the drawings of the demo. */
async function pixelsOf(photo: Blob): Promise<Pixels | undefined> {
  const address = URL.createObjectURL(photo);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const { width, height, data } = context.getImageData(0, 0, canvas.width, canvas.height);
    return { width, height, data };
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(address);
  }
}