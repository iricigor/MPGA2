import type { Everybody, PhotoFaces } from "../faces.ts";
import { compareAlbums, pairsOf } from "./across.ts";
import type { AcrossAlbums, SamePerson } from "./across.ts";
import type { RecognitionState } from "./recognition-state.ts";
import type { FaceRecognition, RecognizedPhoto } from "./recognition.ts";

/** How long the faces of other albums are kept before they are read again, in milliseconds. */
const memory = 10 * 60_000;
/** How many albums are read at the same time. */
const readers = 3;

const nothing: AcrossAlbums = { questions: [], suggestions: new Map() };

/**
 * Remembers the people of all albums that the user may change, and compares them with those of the album on the
 * page. Everything stays in the memory of this page: neither the comparison nor its results are sent anywhere.
 */
export function createAcrossState({ faces, recognition, state, usable }: {
  faces: PhotoFaces;
  recognition: FaceRecognition;
  /** The faces of the album on the page. */
  state: RecognitionState;
  /** The albums whose faces may be compared: recognition is on, with this version, and the user may tag people. */
  usable: () => readonly string[];
}) {
  let everybody: Everybody | undefined;
  /** Those of other albums. */
  let others = new Map<string, { readonly photos: readonly RecognizedPhoto[]; readonly at: number }>();
  const reading = new Map<string, Promise<void>>();
  let running: { readonly key: string; readonly done: Promise<void> } | undefined;
  /** Questions that somebody wants to answer another time. */
  const later = new Set<string>();
  let readFor = "";
  let readAt = 0;
  let turns = 0;

  let latest: { readonly key: readonly unknown[]; readonly result: AcrossAlbums } | undefined;

  function readFaces(albumId: string): Promise<void> {
    const known = reading.get(albumId);
    if (known) return known;
    // An album that cannot be read is left out.
    const done: Promise<void> = recognition.read(albumId).then(({ photos }) => {
      // Otherwise something changed meanwhile.
      if (reading.get(albumId) === done) others = new Map(others).set(albumId, { photos, at: Date.now() });
    }, () => {}).finally(() => { if (reading.get(albumId) === done) reading.delete(albumId); });
    reading.set(albumId, done);
    return done;
  }

  async function read(albumId: string, key: string): Promise<void> {
    const turn = ++turns;
    // Suggestions are an extra, so without an answer there are none.
    const found = await faces.everybody().catch(() => undefined);
    const allowed = new Set(usable());
    // Without faces here there is nothing to compare theirs with.
    if (found && allowed.has(albumId) && state.photos(albumId)?.some((photo) => photo.faces.length)) {
      const wanted = [...new Set(found.humans.flatMap(({ people }) => people.map((person) => person.albumId)))].filter((id) =>
        id !== albumId && allowed.has(id) && Date.now() - (others.get(id)?.at ?? 0) > memory);
      await Promise.all(Array.from({ length: readers }, async () => {
        for (let next = wanted.pop(); next; next = wanted.pop()) await readFaces(next);
      }));
    }
    // Only together with their faces, because people without any would be compared by name.
    if (turn !== turns) return;
    everybody = found;
    readFor = key;
    readAt = Date.now();
  }

  return {
    /**
     * Reads who is in all albums, and the faces of the others as far as they are not known. The faces of this one
     * come from its own state, which has to be loaded before. Never fails: without an answer there are no questions.
     */
    load(albumId: string, fresh = false): Promise<void> {
      // What changes there from now on is known to the page of the album only.
      reading.delete(albumId);
      if (others.has(albumId)) {
        others = new Map(others);
        others.delete(albumId);
      }
      const key = `${albumId} ${usable().join()}`;
      if (!fresh && running?.key === key) return running.done;
      if (!fresh && everybody && readFor === key && Date.now() - readAt <= memory) return Promise.resolve();
      const done = read(albumId, key).finally(() => { if (running?.done === done) running = undefined; });
      running = { key, done };
      return done;
    },
    compare(albumId: string): AcrossAlbums {
      if (!everybody) return nothing;
      const own = state.photos(albumId);
      const suggested = own ? state.suggestions() : new Map<string, string>();
      const allowed = usable();
      const key = [albumId, everybody, others, suggested, later.size, allowed.join()];
      if (latest?.key.every((part, index) => part === key[index])) return latest.result;
      const photos = new Map([...others].filter(([id]) => id !== albumId && allowed.includes(id)).map(([id, known]) => [id, known.photos]));
      if (own && allowed.includes(albumId)) photos.set(albumId, own);
      const result = compareAlbums({ albumId, names: own ? state.names() : [], everybody, photos, suggested: new Set(suggested.keys()), later });
      latest = { key, result };
      return result;
    },
    /** Does not ask again until the page is loaded anew. */
    postpone(question: SamePerson): void {
      for (const pair of pairsOf(question)) later.add(pair);
    },
    /** People or faces changed elsewhere. */
    forget(): void {
      turns++;
      everybody = latest = running = undefined;
      others = new Map();
      reading.clear();
    },
    /** Forgets everything, for example when the person signs out. */
    clear(): void {
      this.forget();
      later.clear();
    },
  };
}

export type AcrossState = ReturnType<typeof createAcrossState>;