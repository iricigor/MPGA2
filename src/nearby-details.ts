import type { Photo } from "./store.ts";

const batchSize = 50;
const atOnce = 2;
/** Seconds before the next attempt after one failure, two failures, and so on. */
const pauses = [2, 5, 15, 60];

const placeFields = [
  "date", "captured", "fileDate", "uploadedAt", "width", "height", "shownWidth", "shownHeight",
] as const satisfies readonly (keyof Photo)[];

/** Whether a photo keeps its place and its size among the others. */
export const hasSamePlace = (one: Photo, other: Photo): boolean =>
  (one.editVersion ?? 0) === (other.editVersion ?? 0) && placeFields.every((field) => one[field] === other[field]);

/**
 * Loads the details of the photos that somebody is looking at, and always goes on with the latest ones. A request is
 * filled up with the photos around them, which are likely to be next.
 */
export function createNearbyDetails({ photos, load }: {
  /** All photos in the order shown. */
  photos: () => readonly Photo[];
  load: (photoIds: readonly string[]) => Promise<unknown>;
}) {
  const asked = new Set<string>();
  let near: readonly string[] = [];
  let running = 0;
  let failures = 0;
  let pause: ReturnType<typeof setTimeout> | undefined;
  let isPlanned = false;
  let isDisposed = false;

  function nextBatch(): readonly string[] {
    const all = photos();
    const open = new Set(all.flatMap(({ id, details }) => details && !asked.has(id) ? [id] : []));
    const batch = near.filter((id) => open.has(id)).slice(0, batchSize);
    if (!batch.length) return batch;
    for (const id of batch) open.delete(id);
    const middle = all.findIndex(({ id }) => id === batch[0]);
    for (let away = 1; away < all.length && batch.length < batchSize; away++) {
      for (const { id } of [all[middle + away], all[middle - away]].filter(Boolean)) {
        if (batch.length < batchSize && open.delete(id)) batch.push(id);
      }
    }
    return batch;
  }

  function start(): void {
    while (!isDisposed && !pause && running < atOnce) {
      const batch = nextBatch();
      if (!batch.length) return;
      for (const id of batch) asked.add(id);
      running++;
      void load(batch).then(() => {
        failures = 0;
        // Those that are still incomplete aren't asked for again, so they can't keep this busy forever.
        const incomplete = new Set(photos().flatMap(({ id, details }) => details ? [id] : []));
        for (const id of batch) if (!incomplete.has(id)) asked.delete(id);
      }, () => {
        for (const id of batch) asked.delete(id);
        pause ??= setTimeout(() => {
          pause = undefined;
          start();
        }, 1000 * pauses[Math.min(failures++, pauses.length - 1)]);
      }).finally(() => {
        running--;
        start();
      });
    }
  }

  return {
    /** Sets the photos to complete, beginning with the most important one. This can be called in every frame. */
    near(photoIds: readonly string[]): void {
      near = photoIds;
      if (isPlanned || photoIds.every((id) => asked.has(id))) return;
      isPlanned = true;
      // Whoever builds a page can still scroll to its place before the first photos are chosen.
      queueMicrotask(() => {
        isPlanned = false;
        start();
      });
    },
    dispose(): void {
      isDisposed = true;
      clearTimeout(pause);
    },
  };
}
