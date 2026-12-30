import type { Album, Photo } from "./store.ts";

/** Requests for one purpose at the same time. The browser allows six in all. */
const atOnce = 4;

/** Complete photos by ID, and nothing for those that are gone. */
type Found = ReadonlyMap<string, Photo | undefined>;

interface PhotoDetailsOptions {
  album(id: string): Album | undefined;
  replace(album: Album): void;
  /** Asks for the details of at most `album.photoList` photos. The answer leaves out those that are gone. */
  request(albumId: string, photoIds: readonly string[]): Promise<readonly Photo[]>;
}

/** Completes the photos of albums that were opened with the short list of their photos. */
export function createPhotoDetails({ album, replace, request }: PhotoDetailsOptions) {
  /** What is on its way, by album and photo. An album that is loaded again starts anew: older answers don't count. */
  const running = new Map<string, Map<string, Promise<Found>>>();
  /** The user's changes so far. An answer that was asked for before the last one must not undo it. */
  const changes = new Map<string, number>();
  const key = (albumId: string, photoId: string) => `${albumId}/${photoId}`;

  function requestsOf(albumId: string): Map<string, Promise<Found>> {
    const known = running.get(albumId) ?? new Map<string, Promise<Found>>();
    running.set(albumId, known);
    return known;
  }

  /** Leaves out what has to be asked for again. */
  function start(albumId: string, photoIds: readonly string[]): Promise<Found> {
    const requests = requestsOf(albumId);
    const before = new Map(photoIds.map((id) => [id, changes.get(key(albumId, id))]));
    const arrival = request(albumId, photoIds).then((complete) => {
      const details = new Map(complete.map((photo) => [photo.id, photo]));
      const found = new Map(photoIds.filter((id) => changes.get(key(albumId, id)) === before.get(id)).map((id) => [id, details.get(id)]));
      const current = album(albumId);
      if (!current) return found;
      if (running.get(albumId) !== requests) return new Map();
      const photos = current.photos.flatMap((photo) => {
        if (!found.has(photo.id)) return [photo];
        const complete = found.get(photo.id);
        return complete ? [photo.details ? complete : photo] : [];
      });
      const gone = current.photos.length - photos.length;
      replace({ ...current, photos, ...(gone && current.photoCount && { photoCount: Math.max(0, current.photoCount - gone) }) });
      return found;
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
    /** The function it returns gives true until the user changes the photo. */
    unchangedSince(albumId: string, photoId: string): () => boolean {
      const before = changes.get(key(albumId, photoId));
      return () => changes.get(key(albumId, photoId)) === before;
    },
    /** Resolves when the details that are on their way arrived or failed. */
    arrival: (albumId: string, photoId: string): Promise<unknown> | undefined =>
      running.get(albumId)?.get(photoId)?.catch(() => undefined),
    /**
     * Completes these photos, or all of the album, and returns them without those that are gone. They are all there even
     * if the album is loaded again meanwhile. Nobody has to wait for a photo twice: requests that are on their way are shared.
     */
    async load(albumId: string, photoIds: readonly string[] = album(albumId)?.photos.map(({ id }) => id) ?? []): Promise<readonly Photo[]> {
      const atMost = album(albumId)?.photoList;
      const found = new Map<string, Photo | undefined>();
      const missing = (): readonly string[] => {
        for (const photo of album(albumId)?.photos ?? []) if (!photo.details) found.set(photo.id, photo);
        return atMost ? photoIds.filter((id) => !found.has(id)) : [];
      };
      const work = async (): Promise<void> => {
        for (let ids = missing(); ids.length; ids = missing()) {
          const requests = requestsOf(albumId);
          const free = ids.filter((id) => !requests.has(id));
          const answer = await (free.length ? start(albumId, free.slice(0, atMost)) : requests.get(ids[0]));
          for (const [id, photo] of answer ?? []) found.set(id, photo);
        }
      };
      await Promise.all(Array.from({ length: atOnce }, work));
      return photoIds.flatMap((id) => found.get(id) ?? []);
    },
    clear(): void { running.clear(); changes.clear(); },
  };
}
