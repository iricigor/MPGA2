/** Goes through photos and stores the faces in them. The Android app follows the same rules in FaceScan.kt. */
import { isMissing, isTransient } from "../gallery-api.ts";
import type { Photo } from "../store.ts";
import type { ScannedFace } from "./recognition.ts";

/** The picture itself is not available, although the service answers. */
export class PictureUnavailable extends Error {}

export interface ScanProgress {
  readonly photos: number;
  readonly faces: number;
}

export interface ScanResult extends ScanProgress {
  /** Damaged pictures, and those in a format that this device cannot read. */
  readonly unreadable: number;
  /** Photos to try again in a later scan. */
  readonly failed: number;
  /** Photos that somebody deleted meanwhile. */
  readonly gone: number;
}

export interface ScanSteps {
  /** `refresh` asks for a new address, because the known one can have expired. */
  picture(photo: Photo, refresh: boolean): Promise<Blob>;
  /** The faces in a picture, or undefined when the picture cannot be read. */
  read(picture: Blob): Promise<readonly ScannedFace[] | undefined>;
  save(photoId: string, faces: readonly ScannedFace[]): Promise<unknown>;
  /** Resolves once the next photo may begin. */
  turn(): Promise<void>;
  /** Resolves when the person wants to go on after a problem with the connection. */
  interrupted(message: string): Promise<void>;
  onProgress(progress: ScanProgress): void;
}

/** What to do with a photo that has no result. */
class Skipped extends Error {
  readonly reason: "failed" | "gone";
  constructor(reason: "failed" | "gone") {
    super();
    this.reason = reason;
  }
}

/** Stops waiting for `work` when the signal aborts. */
export function untilAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * Scans one photo after another. Problems of a single photo are counted and the scan goes on;
 * everything else, such as recognition being turned off meanwhile, ends it with an error.
 */
export async function scanPhotos({ photos, signal, steps, retryAfter = 2000 }: {
  readonly photos: readonly Photo[]; readonly signal: AbortSignal; readonly steps: ScanSteps; readonly retryAfter?: number;
}): Promise<ScanResult> {
  const total = { photos: 0, faces: 0, unreadable: 0, failed: 0, gone: 0 };

  /** Repeats a step that needs the network: once quietly, and once more when the person says so. */
  async function steady<T>(step: (attempt: number) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await untilAborted(signal, step(attempt));
      } catch (error) {
        if (signal.aborted) throw error;
        if (isMissing(error)) throw new Skipped("gone");
        const unavailable = error instanceof PictureUnavailable;
        if (!unavailable && !isTransient(error)) throw error;
        if (attempt > (unavailable ? 0 : 1)) throw new Skipped("failed");
        await untilAborted(signal, attempt === 0
          ? new Promise<void>((resolve) => { setTimeout(resolve, retryAfter); })
          : steps.interrupted(error instanceof Error ? error.message : ""));
      }
    }
  }

  let next: Promise<Blob> | undefined;
  for (const [index, photo] of photos.entries()) {
    await untilAborted(signal, steps.turn());
    const early = next;
    try {
      const picture = await steady((attempt) => attempt === 0 && early ? early : steps.picture(photo, attempt > 0));
      // The next picture arrives while this one is examined.
      next = index + 1 < photos.length ? steps.picture(photos[index + 1], false) : undefined;
      next?.catch(() => {});
      const faces = await untilAborted(signal, steps.read(picture));
      if (faces) {
        await steady(() => steps.save(photo.id, faces));
        total.faces += faces.length;
      } else total.unreadable++;
    } catch (error) {
      if (!(error instanceof Skipped)) throw error;
      total[error.reason]++;
      if (next === early) next = undefined;
    }
    total.photos++;
    steps.onProgress(total);
  }
  return total;
}