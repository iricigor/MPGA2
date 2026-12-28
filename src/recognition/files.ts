/** Loads what recognition needs into this browser, once for all albums. */
import gpuRuntime from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import cpuRuntime from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { detectorFile, recognizerFile } from "./models";
import type { RecognitionFile } from "./models";

interface DeviceFile {
  readonly address: string;
  readonly bytes: number;
  /** About how much of it is transferred: the hosting compresses the runtime, but models hardly get smaller. */
  readonly transfer: number;
  /** Known for the models only. The runtime belongs to this version of the page. */
  readonly sha256?: string;
}

const model = ({ name, bytes, sha256 }: RecognitionFile): DeviceFile =>
  ({ address: `/recognition/${name}`, bytes, transfer: bytes, sha256 });

const detector = model(detectorFile);
const recognizer = model(recognizerFile);
const cpu: DeviceFile = { address: cpuRuntime, bytes: 14_848_852, transfer: 3_900_000 };
const gpu: DeviceFile = { address: gpuRuntime, bytes: 28_747_738, transfer: 7_300_000 };

const storeName = "galleb-recognition";
/** Without it, for example in some private windows, every scan downloads the files again. */
const openStore = (): Promise<Cache | undefined> => caches.open(storeName).catch(() => undefined);
const absolute = (address: string) => new URL(address, location.origin).href;

/** How many bytes a scan would have to download first. */
export async function downloadSize(withGpu: boolean): Promise<number> {
  const store = await openStore();
  const sizes = await Promise.all([detector, recognizer, withGpu ? gpu : cpu].map(async ({ address, transfer }) =>
    await store?.match(absolute(address)) ? 0 : transfer));
  return sizes.reduce((total, size) => total + size, 0);
}

export interface LoadedFiles {
  readonly runtime: Uint8Array<ArrayBuffer>;
  readonly detector: Uint8Array<ArrayBuffer>;
  readonly recognizer: Uint8Array<ArrayBuffer>;
}

/** Reports downloaded bytes on the scale of `downloadSize`. */
export async function loadFiles(withGpu: boolean, onProgress: (bytes: number) => void): Promise<LoadedFiles> {
  const store = await openStore();
  const files = [withGpu ? gpu : cpu, detector, recognizer];
  const received = files.map(() => 0);

  async function load(file: DeviceFile, index: number): Promise<Uint8Array<ArrayBuffer>> {
    const address = absolute(file.address);
    const stored = await store?.match(address);
    if (stored) {
      const data = new Uint8Array(await stored.arrayBuffer());
      if (await isIntact(file, data)) return data;
      await store!.delete(address);
    }
    const data = await download(address, file, (bytes) => {
      received[index] = bytes / file.bytes * file.transfer;
      onProgress(received.reduce((total, value) => total + value, 0));
    });
    if (!await isIntact(file, data)) throw new Error("A recognition file is not the expected one. Reload the page, then try again.");
    // A full disk only means another download next time.
    await store?.put(address, new Response(data)).catch(() => {});
    return data;
  }

  const [runtime, detectorData, recognizerData] = await Promise.all(files.map(load));
  await forgetOthers(store);
  return { runtime, detector: detectorData, recognizer: recognizerData };
}

async function isIntact({ bytes, sha256 }: DeviceFile, data: Uint8Array<ArrayBuffer>): Promise<boolean> {
  if (data.length !== bytes) return false;
  if (!sha256) return true;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("") === sha256;
}

async function download(address: string, { bytes }: DeviceFile, onProgress: (bytes: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const request = new AbortController();
  let timer = 0;
  const waiting = () => {
    self.clearTimeout(timer);
    timer = self.setTimeout(() => request.abort(new Error("The connection is too slow or was lost.")), 60_000);
  };
  try {
    waiting();
    // The files have their own store, so a second copy in the normal cache would waste space.
    const response = await fetch(address, { cache: "no-store", signal: request.signal });
    if (!response.ok || !response.body) throw new Error("The recognition files could not be downloaded. Please try again later.");
    const data = new Uint8Array(bytes);
    let received = 0;
    const reader = response.body.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      waiting();
      if (received + next.value.length > bytes) return new Uint8Array();
      data.set(next.value, received);
      received += next.value.length;
      onProgress(received);
    }
    return received === bytes ? data : new Uint8Array();
  } catch (error) {
    throw error instanceof TypeError ? new Error("The recognition files could not be downloaded. Check your connection, then try again.") : error;
  } finally {
    self.clearTimeout(timer);
  }
}

/** Removes files of earlier versions. The other runtime stays, because a graphics card can fail now and then. */
async function forgetOthers(store: Cache | undefined): Promise<void> {
  const current = new Set([detector, recognizer, cpu, gpu].map(({ address }) => absolute(address)));
  for (const { url } of await store?.keys() ?? []) if (!current.has(url)) await store!.delete(url);
}