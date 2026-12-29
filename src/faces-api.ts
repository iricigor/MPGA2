import type { FaceArea } from "./face-areas.ts";
import type { Connected, Correction, Everybody, FaceOptions, FaceTag, Offer, Person, PersonPhotos, PhotoFaces } from "./faces.ts";

type ObjectValue = Record<string, unknown>;

function invalid(): never { throw new Error("The gallery API returned an invalid response."); }
const object = (value: unknown): ObjectValue =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as ObjectValue : invalid();
const string = (value: unknown): string => typeof value === "string" ? value : invalid();
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : invalid();

/** Absent from services that do not know people in photos. */
export function faceOptionsFrom(value: unknown): FaceOptions | undefined {
  const nameLength = typeof value === "object" && value !== null && "nameLength" in value ? value.nameLength : undefined;
  if (typeof nameLength !== "number" || nameLength <= 0) return undefined;
  const has = (option: "connect" | "compare") => (value as ObjectValue)[option] === true && { [option]: true };
  return { nameLength, ...has("connect"), ...has("compare") };
}

/** Whether a place in a picture was refused, because the photo was edited in the meantime. */
export const isEdited = (reason: unknown): boolean => reason instanceof Error && "code" in reason && reason.code === "photo_edited";

function areaFrom(value: unknown): FaceArea | null {
  if (value === null || value === undefined) return null;
  const side = (name: string) => {
    const number = object(value)[name];
    return typeof number === "number" && number >= 0 && number <= 1 ? number : invalid();
  };
  return { x: side("x"), y: side("y"), width: side("width"), height: side("height") };
}

const faceFrom = (value: unknown): Person["face"] => value === null || value === undefined ? null
  : { photoId: string(object(value).photoId), area: areaFrom(object(value).area) };

function personFrom(value: unknown): Person {
  const { id, name, photoCount, face } = object(value);
  if (!Number.isSafeInteger(photoCount) || Number(photoCount) < 0) invalid();
  return { id: string(id), name: string(name), photoCount: Number(photoCount), face: faceFrom(face) };
}

function connectedFrom(value: unknown): Connected {
  const { name, photoCount, face, people } = object(value);
  if (!Number.isSafeInteger(photoCount) || !list(people).length) invalid();
  const shown = faceFrom(face);
  return {
    name: string(name), photoCount: Number(photoCount), face: shown && { ...shown, albumId: string(object(face).albumId) },
    people: list(people).map((item) => {
      const { albumId, albumTitle, photoIds, mayChange } = object(item);
      return {
        ...personFrom(item), albumId: string(albumId), albumTitle: string(albumTitle), photoIds: list(photoIds).map(string),
        mayChange: mayChange === true,
      };
    }),
  };
}

function personPhotosFrom(value: unknown): PersonPhotos {
  const { photoIds, connected } = object(value);
  return { ...personFrom(value), photoIds: list(photoIds).map(string), ...(connected !== undefined && { connected: connectedFrom(connected) }) };
}

function offerFrom(value: unknown): Offer {
  const { albumId, personId, name, albums, face } = object(value);
  return { albumId: string(albumId), personId: string(personId), name: string(name), albums: list(albums).map(string), face: faceFrom(face) };
}

function everybodyFrom(value: unknown): Everybody {
  const { items, different } = object(value);
  const humans = list(items).map((item) => {
    const { albumIds, people } = object(item);
    if (!list(people).length) invalid();
    return {
      albumIds: list(albumIds).map(string),
      people: list(people).map((person) =>
        ({ ...personFrom(person), albumId: string(object(person).albumId), albumTitle: string(object(person).albumTitle) })),
    };
  });
  const position = (index: unknown) => typeof index === "number" && humans[index] ? index : invalid();
  return { humans, different: list(different).map((pair) => [position(list(pair)[0]), position(list(pair)[1])] as const) };
}

function correctionFrom(value: unknown): Correction {
  const { photoId, status, reason } = object(value);
  if (status !== "changed" && status !== "skipped") invalid();
  return { photoId: string(photoId), status, ...((reason === "gone" || reason === "untagged") && { reason }) };
}

const tagsFrom = (value: unknown): readonly FaceTag[] => list(object(value).items).map((item) => {
  const { id, person, area, hidden } = object(item);
  return {
    id: string(id), person: { id: string(object(person).id), name: string(object(person).name) }, area: areaFrom(area),
    ...(hidden === true && { hidden }),
  };
});

/**
 * The people in photos as the gallery service keeps them. `takeAlbum` gets the album that every change
 * returns. `reloadPhoto` is called when a face was marked on a picture that somebody has edited since.
 */
export function createFacesApi(
  request: (path: string, method?: string, input?: unknown) => Promise<unknown>,
  takeAlbum: (albumId: string, value: unknown) => void,
  reloadPhoto: (albumId: string, photoId: string) => Promise<unknown>,
): PhotoFaces {
  const at = (albumId: string, resource: "faces" | "face-tags" | "people", ...rest: string[]) =>
    ["/albums", ...[albumId, resource, ...rest].map(encodeURIComponent)].join("/");

  async function change<T>(albumId: string, path: string, method: string, input: unknown, read: (value: ObjectValue) => T): Promise<T> {
    const value = object(await request(path, method, input));
    const result = read(value);
    takeAlbum(albumId, value.album);
    return result;
  }
  async function changeTags(albumId: string, photoId: string, rest: readonly string[], method: string, input?: unknown) {
    try {
      return await change(albumId, at(albumId, "face-tags", photoId, ...rest), method, input, tagsFrom);
    } catch (reason) {
      if (isEdited(reason)) await reloadPhoto(albumId, photoId);
      throw reason;
    }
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
    addTag: (albumId, photoId, name, area, requestId, editVersion, join) => changeTags(albumId, photoId, [], "POST",
      { name, ...(area && { area, editVersion }), requestId, ...(join && { join }) }),
    changeTag: (albumId, photoId, tagId, input) => changeTags(albumId, photoId, [tagId], "PATCH", input),
    removeTag: (albumId, photoId, tagId) => changeTags(albumId, photoId, [tagId], "DELETE"),
    join: (albumId, personId, other) => change(albumId, at(albumId, "faces", personId, "join"), "POST",
      { albumId: other.albumId, personId: other.personId }, readPerson),
    separate: (albumId, personId) => change(albumId, at(albumId, "faces", personId, "separate"), "POST", undefined, readPerson),
    offers: async (albumId, personId) => list(object(await request(
      `${at(albumId, "people")}${personId ? `?person=${encodeURIComponent(personId)}` : ""}`)).items).map(offerFrom),
    everybody: async () => everybodyFrom(await request("/people")),
    async different(albumId, personId, other) {
      await request(at(albumId, "faces", personId, "different"), "POST", { albumId: other.albumId, personId: other.personId });
    },
    correct: (albumId, personId, photoIds, to) => change(albumId, at(albumId, "faces", personId, "correct"), "POST",
      { photoIds, ...(to && { to }) }, ({ items }) => list(items).map(correctionFrom)),
  };
}
