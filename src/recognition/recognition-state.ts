import type { FaceTag, PersonName } from "../faces.ts";
import type { Photo } from "../store.ts";
import { matchTags, suggestPeople } from "./match.ts";
import type { FaceKey, FaceRecognition, RecognizedFace, RecognizedPhoto } from "./recognition.ts";

interface Known {
  readonly albumId: string;
  photos: Map<string, RecognizedPhoto>;
  names: Map<string, string>;
  /** Calculated when somebody asks, until something changes. */
  suggestions?: ReadonlyMap<string, string>;
}

type EditedPhoto = Pick<Photo, "id" | "editVersion">;

/**
 * Remembers the faces of one album for its pages and its viewer. Reading them again after every name
 * would take many requests in a large album, so changes made here are applied here as well.
 */
export function createRecognitionState(recognition: FaceRecognition) {
  let known: Known | undefined;
  let reading: { readonly albumId: string; readonly done: Promise<void> } | undefined;
  let changes = 0;
  let turns = 0;

  async function read(albumId: string): Promise<void> {
    const turn = ++turns;
    for (;;) {
      const before = changes;
      const { photos, people } = await recognition.read(albumId);
      if (turn !== turns) return;
      // An answer from before the latest change would take that change back.
      if (changes !== before) continue;
      known = {
        albumId,
        photos: new Map(photos.map((photo) => [photo.photoId, photo])),
        names: new Map(people.map(({ id, name }) => [id, name])),
      };
      return;
    }
  }

  function changeFace({ photoId, id }: FaceKey, change: (face: RecognizedFace) => RecognizedFace): void {
    const photo = known?.photos.get(photoId);
    if (!known || !photo) return;
    known.photos.set(photoId, { ...photo, faces: photo.faces.map((face) => face.id === id ? change(face) : face) });
    known.suggestions = undefined;
  }

  return {
    /** Reads the faces unless they are known already; `fresh` reads them anyway. */
    load(albumId: string, fresh = false): Promise<void> {
      if (reading?.albumId === albumId) {
        if (fresh) changes++;
        return reading.done;
      }
      if (known?.albumId !== albumId) known = undefined;
      else if (!fresh) return Promise.resolve();
      const done = read(albumId).finally(() => { if (reading?.done === done) reading = undefined; });
      reading = { albumId, done };
      return done;
    },
    forget(): void {
      turns++;
      known = reading = undefined;
    },

    /** Whether the photo was edited or reverted since its faces were read, so that they are elsewhere now. */
    isOutdated({ id, editVersion = 0 }: EditedPhoto): boolean {
      const photo = known?.photos.get(id);
      return Boolean(photo && photo.editVersion !== editVersion);
    },
    /** The scanned photos; undefined until they are loaded. */
    photos: (albumId: string): readonly RecognizedPhoto[] | undefined =>
      known?.albumId === albumId ? [...known.photos.values()] : undefined,
    facesIn: (albumId: string, photoId: string): readonly RecognizedFace[] =>
      known?.albumId === albumId ? known.photos.get(photoId)?.faces ?? [] : [],
    /** Who the faces without a name could be, by face ID. */
    suggestions(): ReadonlyMap<string, string> {
      if (!known) return new Map();
      return known.suggestions ??= suggestPeople([...known.photos.values()]);
    },
    person(id: string): PersonName | undefined {
      const name = known?.names.get(id);
      return name === undefined ? undefined : { id, name };
    },

    /** The names of everybody in the album. */
    names: (): readonly string[] => [...known?.names.values() ?? []],

    named(faces: readonly FaceKey[], person: PersonName): void {
      changes++;
      known?.names.set(person.id, person.name);
      for (const key of faces) changeFace(key, (face) => ({ ...face, personId: person.id }));
    },
    rejected(faces: readonly FaceKey[], personId: string): void {
      changes++;
      for (const key of faces) changeFace(key, (face) => ({ ...face, rejected: [...face.rejected, personId] }));
    },
    /** Applies the tags that a photo has now. A face that lost its name is not that person, as in api/recognition.js. */
    tagged({ id: photoId, editVersion = 0 }: EditedPhoto, tags: readonly FaceTag[]): void {
      const photo = known?.photos.get(photoId);
      if (!known || photo?.editVersion !== editVersion) return;
      const owners = matchTags(photo.faces, tags);
      for (const { person } of tags) known.names.set(person.id, person.name);
      for (const { id, area, personId } of photo.faces) {
        // Its tag is outside of the picture as well, and has no area to compare.
        if (!area) continue;
        const now = owners.get(id)?.person.id ?? null;
        if (now === personId) continue;
        changes++;
        changeFace({ photoId, id }, (face) => ({ ...face, personId: now, rejected: personId ? [...face.rejected, personId] : face.rejected }));
      }
    },
  };
}

export type RecognitionState = ReturnType<typeof createRecognitionState>;