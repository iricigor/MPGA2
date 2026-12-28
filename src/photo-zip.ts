import { isMissing } from "./gallery-api.ts";
import { fileDigest } from "./duplicates.ts";
import type { Photo } from "./store.ts";
import { crc32, createZip, distinctNames, safeName } from "./zip.ts";

const megabyte = 1024 * 1024;
/** The largest photo the gallery accepts, for photos whose size is not known. */
const largestPhoto = 25 * megabyte;
/** So many photos in a row mean that something else is wrong, such as a lost connection. */
const failuresInRow = 3;

export const sizeOf = (photos: readonly Photo[]): number =>
  photos.reduce((total, { size, file }) => total + (size ?? file?.size ?? largestPhoto), 0);

/** Splits photos so that each ZIP stays within the limit. */
export function zipParts(photos: readonly Photo[], limit: number): Photo[][] {
  const parts: Photo[][] = [];
  let left = 0;
  for (const photo of photos) {
    const size = sizeOf([photo]);
    if (!parts.length || size > left) {
      parts.push([]);
      left = limit;
    }
    parts[parts.length - 1].push(photo);
    left -= size;
  }
  return parts;
}

/** Numbers the parts, because they are saved as separate files. */
export function zipName(title: string, detail: string, part: number, parts: number): string {
  return `${[safeName(title, "album"), detail, parts > 1 ? `part ${part} of ${parts}` : ""].filter(Boolean).join(" - ")}.zip`;
}

/** Names are given once for all parts, so that these can be unpacked into one folder. */
export function zipNames(photos: readonly Photo[]): Map<string, string> {
  const names = distinctNames(photos.map(({ name }) => name));
  return new Map(photos.map(({ id }, index) => [id, names[index]]));
}

/** When the photo was taken, or else when its file was last changed. */
function modified({ captured, fileDate, uploadedAt }: Photo): Date {
  const taken = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?/.exec(captured ?? "");
  if (taken) {
    const [year, month, day, hour, minute] = taken.slice(1).map((value) => Number(value ?? 0));
    return new Date(year, month - 1, day, hour, minute);
  }
  return new Date(fileDate || uploadedAt || Date.now());
}

export interface PackResult {
  /** Can be tried again; the ZIP stays open for them. */
  readonly failed: readonly Photo[];
  /** Deleted or moved since the album was loaded. */
  readonly gone: readonly Photo[];
  /** The last problem, in words. */
  readonly message: string;
}

/** The ZIP itself could not be written, for example because the disk is full. */
export class ZipWriteError extends Error {}

/** Writes photos into one ZIP. At most three are in memory at the same time. */
export function createPacker({ names, write, signal, onProgress, get = fetch, pause = 1000 }: {
  names: ReadonlyMap<string, string>;
  write: (data: Uint8Array<ArrayBuffer>) => Promise<void>;
  signal: AbortSignal;
  onProgress?: (progress: { readonly photos: number; readonly bytes: number }) => void;
  get?: typeof fetch;
  /** Milliseconds before the second attempt. */
  pause?: number;
}) {
  const zip = createZip();
  let writing: Promise<void> = Promise.resolve();
  let photos = 0;
  let bytes = 0;
  const report = () => onProgress?.({ photos, bytes });

  /** Reads an original piece by piece, so that a stalled connection is noticed. */
  async function download(photo: Photo, refresh: boolean): Promise<Uint8Array<ArrayBuffer>> {
    const request = new AbortController();
    const stop = () => request.abort(signal.reason);
    signal.addEventListener("abort", stop);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waiting = () => {
      clearTimeout(timer);
      timer = setTimeout(() => request.abort(new Error("The connection is too slow or was lost.")), 60_000);
    };
    let received = 0;
    try {
      const address = photo.media ? await photo.media("original", refresh) : photo.url;
      signal.throwIfAborted();
      waiting();
      // Displayed photos are cached without the permission to read them.
      const response = await get(address, { cache: "no-store", credentials: "omit", signal: request.signal });
      if (!response.ok || !response.body) throw new Error("The photo could not be downloaded.");
      const chunks: Uint8Array[] = [];
      const reader = response.body.getReader();
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        waiting();
        chunks.push(next.value);
        received += next.value.length;
        bytes += next.value.length;
        report();
      }
      const result = new Uint8Array(received);
      let at = 0;
      for (const chunk of chunks) {
        result.set(chunk, at);
        at += chunk.length;
      }
      return result;
    } catch (error) {
      bytes -= received;
      throw error instanceof TypeError ? new Error("The connection was lost.") : error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  }

  async function read(photo: Photo): Promise<Uint8Array<ArrayBuffer>> {
    for (let attempt = 1; ; attempt++) {
      try {
        let data: Uint8Array<ArrayBuffer>;
        if (photo.file) {
          data = new Uint8Array(await photo.file.arrayBuffer());
          bytes += data.length;
        } else data = await download(photo, attempt > 1);
        // Never save a damaged copy as if it were the original.
        const intact = (photo.size === undefined || data.length === photo.size) &&
          (!photo.digest || await fileDigest(new Blob([data])) === photo.digest);
        if (intact) return data;
        bytes -= data.length;
        throw new Error("The photo arrived incomplete.");
      } catch (error) {
        if (signal.aborted || attempt === 3 || isMissing(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, pause * attempt));
        signal.throwIfAborted();
      }
    }
  }

  async function store(photo: Photo, data: Uint8Array<ArrayBuffer>): Promise<void> {
    const crc = crc32(data);
    writing = writing.then(async () => {
      signal.throwIfAborted();
      const header = zip.add({ name: names.get(photo.id) ?? safeName(photo.name), modified: modified(photo), crc, size: data.length });
      try {
        await write(header);
        await write(data);
      } catch (error) {
        throw new ZipWriteError(error instanceof Error ? error.message : "The ZIP file could not be written.");
      }
    });
    await writing;
  }

  return {
    get photos() { return photos; },

    /** Adds what can be downloaded. Rejects when the ZIP cannot be written, or when it was cancelled. */
    async add(wanted: readonly Photo[]): Promise<PackResult> {
      const waiting = [...wanted];
      const failed: Photo[] = [];
      const gone: Photo[] = [];
      let message = "";
      let inRow = 0;
      async function work(): Promise<void> {
        for (let photo = waiting.shift(); photo; photo = waiting.shift()) {
          let data: Uint8Array<ArrayBuffer>;
          try {
            data = await read(photo);
          } catch (error) {
            signal.throwIfAborted();
            if (isMissing(error)) gone.push(photo);
            else {
              failed.push(photo);
              message = error instanceof Error ? error.message : "";
              if (++inRow >= failuresInRow) failed.push(...waiting.splice(0));
            }
            continue;
          }
          inRow = 0;
          await store(photo, data);
          photos++;
          report();
        }
      }
      // Wait for all of them, so that nothing is written after a failure.
      const results = await Promise.allSettled([work(), work(), work()]);
      signal.throwIfAborted();
      for (const result of results) if (result.status === "rejected") throw result.reason;
      const order = new Map(wanted.map(({ id }, index) => [id, index]));
      const inOrder = (list: Photo[]) => list.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
      return { failed: inOrder(failed), gone: inOrder(gone), message };
    },

    /** Completes the ZIP. */
    async finish(): Promise<void> {
      await writing;
      signal.throwIfAborted();
      await write(zip.end());
    },
  };
}
