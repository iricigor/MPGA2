import type { FaceArea } from "./face-areas.ts";
import type { FaceOptions, FaceTag, Person, PersonPhotos, PhotoFaces } from "./faces.ts";

type ObjectValue = Record<string, unknown>;

function invalid(): never { throw new Error("The gallery API returned an invalid response."); }
const object = (value: unknown): ObjectValue =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as ObjectValue : invalid();
const string = (value: unknown): string => typeof value === "string" ? value : invalid();
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : invalid();

/** Absent from services that do not know people in photos. */
export function faceOptionsFrom(value: unknown): FaceOptions | undefined {
  const nameLength = typeof value === "object" && value !== null && "nameLength" in value ? value.nameLength : undefined;
  return typeof nameLength === "number" && nameLength > 0 ? { nameLength } : undefined;
}

function areaFrom(value: unknown): FaceArea | null {
  if (value === null || value === undefined) return null;
  const side = (name: string) => {
    const number = object(value)[name];
    return typeof number === "number" && number >= 0 && number <= 1 ? number : invalid();
  };
  return { x: side("x"), y: side("y"), width: side("width"), height: side("height") };
}

function personFrom(value: unknown): Person {
  const { id, name, photoCount, face } = object(value);
  if (!Number.isSafeInteger(photoCount) || Number(photoCount) < 0) invalid();
  return {
    id: string(id), name: string(name), photoCount: Number(photoCount),
    face: face === null || face === undefined ? null
      : { photoId: string(object(face).photoId), area: areaFrom(object(face).area) },
  };
}

const personPhotosFrom = (value: unknown): PersonPhotos =>
  ({ ...personFrom(value), photoIds: list(object(value).photoIds).map(string) });

const tagsFrom = (value: unknown): readonly FaceTag[] => list(object(value).items).map((item) => {
  const { id, person, area } = object(item);
  return { id: string(id), person: { id: string(object(person).id), name: string(object(person).name) }, area: areaFrom(area) };
});

/** The people in photos as the gallery service keeps them. `takeAlbum` gets the album that every change returns. */
export function createFacesApi(
  request: (path: string, method?: string, input?: unknown) => Promise<unknown>,
  takeAlbum: (albumId: string, value: unknown) => void,
): PhotoFaces {
  const at = (albumId: string, resource: "faces" | "face-tags", ...rest: string[]) =>
    ["/albums", ...[albumId, resource, ...rest].map(encodeURIComponent)].join("/");

  async function change<T>(albumId: string, path: string, method: string, input: unknown, read: (value: ObjectValue) => T): Promise<T> {
    const value = object(await request(path, method, input));
    const result = read(value);
    takeAlbum(albumId, value.album);
    return result;
  }
  const readPerson = ({ person }: ObjectValue) => personPhotosFrom(person);

  return {
    people: async (albumId) => list(object(await request(at(albumId, "faces"))).items).map(personFrom),
    person: async (albumId, personId) => personPhotosFrom(await request(at(albumId, "faces", personId))),
    rename: (albumId, personId, name) => change(albumId, at(albumId, "faces", personId), "PATCH", { name }, readPerson),
    merge: (albumId, personId, into) => change(albumId, at(albumId, "faces", personId, "merge"), "POST", { into }, readPerson),
    remove: (albumId, personId) => change(albumId, at(albumId, "faces", personId), "DELETE", undefined,
      ({ cleanupPending }) => ({ cleanupPending: cleanupPending === true })),
    tags: async (albumId, photoId) => tagsFrom(await request(at(albumId, "face-tags", photoId))),
    addTag: (albumId, photoId, name, area, requestId) => change(albumId, at(albumId, "face-tags", photoId), "POST",
      { name, ...(area && { area }), requestId }, tagsFrom),
    changeTag: (albumId, photoId, tagId, input) => change(albumId, at(albumId, "face-tags", photoId, tagId), "PATCH", input, tagsFrom),
    removeTag: (albumId, photoId, tagId) => change(albumId, at(albumId, "face-tags", photoId, tagId), "DELETE", undefined, tagsFrom),
  };
}
