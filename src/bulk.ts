import { GalleryApiError, isMissing } from "./gallery-api.ts";
import { DescriptionConflict } from "./store.ts";
import type { Album, GalleryStore, Photo } from "./store.ts";
import { changeTags, tagLimit } from "./tags.ts";

/** Why a photo stays as it is: not allowed, no longer there, already in the other album, or too many tags. */
export type SkipReason = "forbidden" | "gone" | "duplicate" | "full";

export interface Outcome {
  readonly id: string;
  readonly status: "done" | "skipped" | "failed";
  readonly reason?: SkipReason;
}

export interface BulkResult {
  readonly done: readonly string[];
  readonly skipped: readonly { readonly id: string; readonly reason: SkipReason }[];
  /** Failed or not tried; each can be tried again. */
  readonly left: readonly string[];
  readonly stopped: boolean;
  /** The last problem, in words. */
  readonly message: string;
}

/** Ends the whole action, because the other photos would fail in the same way. */
class Hopeless extends Error {}

const text = (error: unknown) => error instanceof Error ? error.message : "Please retry.";
const pieces = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

/** Works through photos in turn. A failure does not stop the others, unless it keeps happening. */
export async function runBulk({ ids, size = 1, signal, onProgress, work }: {
  ids: readonly string[];
  /** Photos per request. */
  size?: number;
  signal: AbortSignal;
  onProgress?: (finished: number) => void;
  work: (ids: readonly string[]) => Promise<readonly Outcome[]>;
}): Promise<BulkResult> {
  const outcomes = new Map<string, Outcome>();
  let message = "";
  let inRow = 0;
  for (const piece of pieces(ids, size)) {
    if (signal.aborted) break;
    let hopeless = false;
    try {
      for (const outcome of await work(piece)) outcomes.set(outcome.id, outcome);
    } catch (error) {
      message = text(error);
      hopeless = error instanceof Hopeless || (error instanceof GalleryApiError && (error.status === 401 || error.noAccess));
    }
    onProgress?.(outcomes.size);
    inRow = piece.some((id) => ["done", "skipped"].includes(outcomes.get(id)?.status ?? "")) ? 0 : inRow + 1;
    if (hopeless || inRow === 3) break;
  }
  const having = (status: Outcome["status"]) => ids.flatMap((id) => {
    const outcome = outcomes.get(id);
    return outcome?.status === status ? [outcome] : [];
  });
  return {
    done: having("done").map(({ id }) => id),
    skipped: having("skipped").map(({ id, reason = "forbidden" }) => ({ id, reason })),
    left: ids.filter((id) => (outcomes.get(id)?.status ?? "failed") === "failed"),
    stopped: signal.aborted,
    message,
  };
}

/** A refusal concerns one photo, unless the whole gallery is closed. */
function refusal(id: string, error: unknown): Outcome {
  if (isMissing(error)) return { id, status: "skipped", reason: "gone" };
  if (error instanceof GalleryApiError && error.status === 403 && !error.noAccess) return { id, status: "skipped", reason: "forbidden" };
  throw error;
}

type Work = (ids: readonly string[]) => Promise<readonly Outcome[]>;

export function deleting(store: GalleryStore, albumId: string): Work {
  return async ([id]) => {
    try {
      await store.deletePhoto(albumId, id);
      return [{ id, status: "done" }];
    } catch (error) {
      return [refusal(id, error)];
    }
  };
}

export function moving(store: GalleryStore, albumId: string, targetId: string): Work {
  return async (ids) => {
    try {
      return (await store.movePhotos(albumId, ids, targetId)).map(({ id, status, reason }) => ({
        id, status: status === "moved" ? "done" : status, reason,
      }));
    } catch (error) {
      // The answer is about the albums, not about these photos.
      if (error instanceof GalleryApiError && [400, 403, 404].includes(error.status)) throw new Hopeless(error.message);
      throw error;
    }
  };
}

export function tagging(
  store: GalleryStore, albumId: string, change: { readonly add: readonly string[]; readonly remove: readonly string[] },
): Work {
  return async ([id]) => {
    let photo: Photo | undefined = store.album(albumId)?.photos.find((candidate) => candidate.id === id);
    for (let attempt = 1; photo; attempt++) {
      const before = photo.tags ?? [];
      const tags = changeTags(before, change);
      if (!tags) return [{ id, status: "skipped", reason: "full" }];
      if (tags.length === before.length && tags.every((tag, index) => tag === before[index])) return [{ id, status: "done" }];
      try {
        await store.describePhoto(albumId, id, { caption: photo.caption ?? "", tags }, photo.descriptionVersion ?? 0);
        return [{ id, status: "done" }];
      } catch (error) {
        // Somebody else saved first: change their version instead of replacing it.
        if (!(error instanceof DescriptionConflict)) return [refusal(id, error)];
        if (attempt === 3) throw error;
        photo = error.latest;
      }
    }
    return [{ id, status: "skipped", reason: "gone" }];
  };
}

/** Adds the results of a retry. */
export function combine(earlier: BulkResult | undefined, later: BulkResult): BulkResult {
  return earlier ? { ...later, done: [...earlier.done, ...later.done], skipped: [...earlier.skipped, ...later.skipped] } : later;
}

export const photosText = (total: number) => `${total} photo${total === 1 ? "" : "s"}`;

/** What happened, as sentences: photos done, photos skipped with the reason, and photos left. */
export function describeBulk(
  result: BulkResult,
  { done, verb, source, target }: { done: (photos: string) => string; verb: string; source: Album; target?: Album },
): string[] {
  const reasons: Record<SkipReason, string> = {
    forbidden: `you can ${verb} only photos that you added`,
    gone: `no longer in "${source.title}"`,
    duplicate: `already in "${target?.title}"`,
    full: `more than ${tagLimit} tags`,
  };
  const skipped = (Object.keys(reasons) as SkipReason[]).flatMap((reason) => {
    const total = result.skipped.filter((item) => item.reason === reason).length;
    return total ? [`${photosText(total)} skipped: ${reasons[reason]}.`] : [];
  });
  const left = result.left.length ? [`${photosText(result.left.length)} left unchanged${
    result.message ? `: ${/[.!?]$/.test(result.message) ? result.message : `${result.message}.`}` : result.stopped ? ", because you stopped." : "."}`] : [];
  return [...(result.done.length || (!skipped.length && !left.length) ? [`${done(photosText(result.done.length))}.`] : []), ...skipped, ...left];
}
