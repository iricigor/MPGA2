import type { Album, Photo } from "./store.ts";

/** Requests for one purpose at the same time. The browser allows six in all. */
const atOnce = 4;

interface PhotoDetailsOptions {
  album(id: string): Album | undefined;
  replace(album: Album): void;
  /** Asks for the details of at most `album.photoList` photos. The answer leaves out those that are gone. */
  request(albumId: string, photoIds: readonly string[]): Promise<readonly Photo[]>;
}

/** Completes the photos of albums that were opened with the short list of their photos. */
export function createPhotoDetails({ album, replace, request }: PhotoDetailsOptions) {
  /** What is on its way, by album and photo. An album that is loaded again starts anew: older answers don't count. */
  const running = new Map<string, Map<string, Promise<void>>>();
  /** The user's changes so far. An answer that was asked for before the last one must not undo it. */
  const changes = new Map<string, number>();
  const key = (albumId: string, photoId: string) => `${albumId}/${photoId}`;

  function requestsOf(albumId: string): Map<string, Promise<void>> {
    const known = running.get(albumId) ?? new Map<string, Promise<void>>();
    running.set(albumId, known);
    return known;
  }

  function start(albumId: string, photoIds: readonly string[]): Promise<void> {
    const requests = requestsOf(albumId);
    const before = new Map(photoIds.map((id) => [id, changes.get(key(albumId, id))]));
    const arrival = request(albumId, photoIds).then((complete) => {
      const current = album(albumId);
      if (!current || running.get(albumId) !== requests) return;
      const found = new Map(complete.map((photo) => [photo.id, photo]));
      const photos = current.photos.flatMap((photo) => {
        if (!before.has(photo.id)) return [photo];
        const details = found.get(photo.id);
        if (!details) return [];
        return [photo.details && changes.get(key(albumId, photo.id)) === before.get(photo.id) ? details : photo];
      });
      const gone = current.photos.length - photos.length;
      replace({ ...current, photos, ...(gone && current.photoCount && { photoCount: Math.max(0, current.photoCount - gone) }) });
    }).finally(() => { for (const id of photoIds) requests.delete(id); });
    for (const id of photoIds) requests.set(id, arrival);
    return arrival;
  }

  return {
    /**
     * Takes over the photos of an album that was loaded, maybe not for the first time. What was known about them
     * is shown until it arrives again.
     */
    renew(albumId: string, photos: readonly Photo[]): readonly Photo[] {
      running.delete(albumId);
      const known = new Map(album(albumId)?.photos.map((photo) => [photo.id, photo]));
      return photos.map((photo) => {
        const old = known.get(photo.id);
        return photo.details && old && old.details !== "missing" && (old.editVersion ?? 0) === photo.editVersion
          ? { ...old, ...photo, name: old.name, details: "outdated" } : photo;
      });
    },
    changed(albumId: string, photoId: string): void {
      changes.set(key(albumId, photoId), (changes.get(key(albumId, photoId)) ?? 0) + 1);
    },
    /** Resolves when the details that are on their way arrived or failed. */
    arrival: (albumId: string, photoId: string): Promise<void> | undefined =>
      running.get(albumId)?.get(photoId)?.catch(() => undefined),
    /** Nobody has to wait for a photo twice: requests that are on their way are shared. */
    async load(albumId: string, photoIds?: readonly string[]): Promise<void> {
      const missing = (): readonly string[] => {
        const ids = album(albumId)?.photos.filter(({ details }) => details).map(({ id }) => id) ?? [];
        if (!photoIds) return ids;
        const incomplete = new Set(ids);
        return photoIds.filter((id) => incomplete.has(id));
      };
      const work = async (): Promise<void> => {
        for (let ids = missing(); ids.length; ids = missing()) {
          const requests = requestsOf(albumId);
          const free = ids.filter((id) => !requests.has(id));
          await (free.length ? start(albumId, free.slice(0, album(albumId)?.photoList))
            : Promise.race(new Set(ids.map((id) => requests.get(id)))));
        }
      };
      await Promise.all(Array.from({ length: atOnce }, work));
    },
    clear(): void { running.clear(); changes.clear(); },
  };
}
