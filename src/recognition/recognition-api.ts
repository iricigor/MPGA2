import type { FaceArea } from "../face-areas.ts";
import { roundArea } from "../face-areas.ts";
import type { PersonName } from "../faces.ts";
import { recognitionVersion } from "./models.ts";
import type { FaceKey, FaceRecognition, NamingResult, RecognitionOptions, RecognizedPhoto } from "./recognition.ts";

type ObjectValue = Record<string, unknown>;

/** The service accepts at most this many faces in one request. */
const facesAtOnce = 50;

function invalid(): never { throw new Error("The gallery API returned an invalid response."); }
const object = (value: unknown): ObjectValue =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as ObjectValue : invalid();
const string = (value: unknown): string => typeof value === "string" ? value : invalid();
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : invalid();
const fraction = (value: unknown): number => typeof value === "number" && value >= 0 && value <= 1 ? value : invalid();

/** Absent from services that do not know face recognition. */
export function recognitionFrom(value: unknown): RecognitionOptions | undefined {
  if (typeof value !== "object" || value === null || !("version" in value) || typeof value.version !== "string") return undefined;
  return { version: value.version, on: "on" in value && value.on === true };
}

/** The text form in which face data is stored and sent. */
export const encodeFaceData = (data: Int8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(data.buffer, data.byteOffset, data.length)));

export function decodeFaceData(text: string): Int8Array {
  const data = Int8Array.from(atob(text), (character) => character.charCodeAt(0));
  return data.length === 128 ? data : invalid();
}

function areaFrom(value: unknown): FaceArea {
  const { x, y, width, height } = object(value);
  return { x: fraction(x), y: fraction(y), width: fraction(width), height: fraction(height) };
}

function photoFrom(value: unknown): RecognizedPhoto {
  const { photoId, editVersion, faces } = object(value);
  if (typeof editVersion !== "number") invalid();
  return {
    photoId: string(photoId), editVersion,
    faces: list(faces).map((face) => {
      const { id, area, data, personId, rejected } = object(face);
      return {
        id: string(id), area: area === null ? null : areaFrom(area), data: decodeFaceData(string(data)),
        personId: personId === null ? null : string(personId), rejected: list(rejected).map(string),
      };
    }),
  };
}

function personFrom(value: unknown): PersonName {
  const { id, name } = object(value);
  return { id: string(id), name: string(name) };
}

/** Face data as the gallery service keeps it. `takeAlbum` gets the album that changes return. */
export function createRecognitionApi(
  request: (path: string, method?: string, input?: unknown) => Promise<unknown>,
  takeAlbum: (albumId: string, value: unknown) => void,
): FaceRecognition {
  const at = (albumId: string, ...rest: string[]) =>
    ["/albums", ...[albumId, "recognition", ...rest].map(encodeURIComponent)].join("/");

  /** Changes many faces in several requests. */
  async function change(albumId: string, resource: "names" | "rejections", input: ObjectValue, faces: readonly FaceKey[]): Promise<NamingResult> {
    const done: FaceKey[] = [];
    const skipped: (FaceKey & { readonly reason: string })[] = [];
    let person: PersonName | null = null;
    for (let start = 0; start < faces.length; start += facesAtOnce) {
      const chosen = faces.slice(start, start + facesAtOnce).map(({ photoId, id }) => ({ photoId, id }));
      const value = object(await request(at(albumId, resource), "POST", { ...input, faces: chosen }));
      for (const item of list(value.items)) {
        const { photoId, id, status, reason } = object(item);
        const key = { photoId: string(photoId), id: string(id) };
        if (status === "skipped") skipped.push({ ...key, reason: string(reason) });
        else done.push(key);
      }
      if (value.person) person = personFrom(value.person);
      takeAlbum(albumId, value.album);
    }
    return { done, skipped, person };
  }

  return {
    async switch(albumId, on) {
      const value = object(await request(at(albumId), "PUT", { enabled: on, ...(on && { version: recognitionVersion }) }));
      takeAlbum(albumId, value.album);
      return { cleanupPending: value.cleanupPending === true };
    },
    async read(albumId) {
      const photos: RecognizedPhoto[] = [];
      let people: readonly PersonName[] = [];
      let after: string | null = null;
      do {
        const value = object(await request(`${at(albumId)}${after === null ? "" : `?after=${encodeURIComponent(after)}`}`));
        photos.push(...list(value.items).map(photoFrom));
        people = list(value.people).map(personFrom);
        const next: string | null = value.next === null ? null : string(value.next);
        if (next !== null && after !== null && next <= after) invalid();
        after = next;
      } while (after !== null);
      return { photos, people };
    },
    async pending(albumId) {
      const { items, canScan } = object(await request(at(albumId, "pending")));
      return { photoIds: list(items).map(string), canScan: typeof canScan === "boolean" ? canScan : undefined };
    },
    save: async (albumId, photoId, faces) => photoFrom(await request(at(albumId, "photos", photoId), "PUT", {
      version: recognitionVersion, faces: faces.map(({ area, data }) => ({ area: roundArea(area), data: encodeFaceData(data) })),
    })),
    name: (albumId, name, faces) => change(albumId, "names", { name }, faces),
    reject: (albumId, personId, faces, personAlbumId = albumId) =>
      change(albumId, "rejections", { personId, ...(personAlbumId !== albumId && { albumId: personAlbumId }) }, faces),
  };
}