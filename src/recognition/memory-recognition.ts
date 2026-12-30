import { createDemoId } from "../addresses.ts";
import type { FaceArea } from "../face-areas.ts";
import { roundArea } from "../face-areas.ts";
import { samePerson } from "../faces.ts";
import type { FaceTag, NameChanges, PersonName } from "../faces.ts";
import type { Album, Photo } from "../store.ts";
import { matchTags } from "./match.ts";
import { recognitionVersion } from "./models.ts";
import type { FaceKey, FaceRecognition, NamingResult, RecognizedPhoto, ScannedFace } from "./recognition.ts";

interface StoredFace extends ScannedFace {
  readonly id: string;
  readonly rejected: readonly string[];
}

interface Surroundings {
  album(id: string): Album;
  changeAlbum(id: string, changes: Partial<Album>): void;
  peopleOf(albumId: string): readonly PersonName[];
  /** Like the faces, these tags have their places in the unedited photo. */
  tagsOf(photoId: string): readonly FaceTag[];
  addTag(albumId: string, photoId: string, name: string, area: FaceArea): readonly FaceTag[];
  /** Where a face is in the photo as it looks now. */
  shownArea(albumId: string, photoId: string, area: FaceArea): FaceArea | null;
}

/** Keeps face data in memory by the rules of api/recognition.js: names exist only as tags, and suggestions are never stored. */
export function createRecognition({ album, changeAlbum, peopleOf, tagsOf, addTag, shownArea }: Surroundings) {
  const scans = new Map<string, { readonly albumId: string; readonly faces: readonly StoredFace[] }>();
  const facesIn = (photoId: string): readonly StoredFace[] => scans.get(photoId)?.faces ?? [];

  function requireOn(albumId: string): void {
    if (!album(albumId).recognition?.on) throw new Error("Face recognition is turned off for this album.");
  }

  function describe(albumId: string, { id: photoId, editVersion = 0 }: Photo): RecognizedPhoto {
    const faces = facesIn(photoId);
    const names = matchTags(faces, tagsOf(photoId));
    return {
      photoId, editVersion,
      faces: faces.map((face) => ({ ...face, area: shownArea(albumId, photoId, face.area), personId: names.get(face.id)?.person.id ?? null })),
    };
  }

  const changeFaces = (photoId: string, change: (face: StoredFace) => StoredFace | undefined) => {
    const scan = scans.get(photoId);
    if (scan) scans.set(photoId, { ...scan, faces: scan.faces.flatMap((face) => change(face) ?? []) });
  };
  const withRejected = (face: StoredFace, personId: string): StoredFace =>
    ({ ...face, rejected: [...new Set([...face.rejected, personId])] });

  /** Finds the face that a tag names, before the tag changes. */
  const faceOf = (photoId: string, tagId: string) =>
    [...matchTags(facesIn(photoId), tagsOf(photoId))].find(([, tag]) => tag.id === tagId);

  function choose(albumId: string, chosen: readonly FaceKey[], act: (key: FaceKey, face: StoredFace) => string | undefined): Omit<NamingResult, "person"> {
    requireOn(albumId);
    const here = new Set(album(albumId).photos.map(({ id }) => id));
    const results = chosen.map((key) => {
      const face = here.has(key.photoId) && facesIn(key.photoId).find(({ id }) => id === key.id);
      return { ...key, reason: face ? act(key, face) : "gone" };
    });
    return {
      done: results.filter(({ reason }) => !reason).map(({ photoId, id }) => ({ photoId, id })),
      skipped: results.flatMap(({ reason, ...key }) => reason ? [{ ...key, reason }] : []),
    };
  }

  const recognition: FaceRecognition = {
    async switch(albumId, on) {
      if (!on) for (const [photoId, scan] of scans) if (scan.albumId === albumId) scans.delete(photoId);
      changeAlbum(albumId, { recognition: { version: recognitionVersion, on } });
      return { cleanupPending: false };
    },
    async read(albumId) {
      requireOn(albumId);
      return {
        photos: album(albumId).photos.filter(({ id }) => scans.has(id)).map((photo) => describe(albumId, photo)),
        people: peopleOf(albumId),
      };
    },
    async pending(albumId) {
      requireOn(albumId);
      const own = album(albumId).photos.filter(({ canDescribe }) => canDescribe).map(({ id }) => id);
      return { photoIds: own.filter((id) => !scans.has(id)), canScan: own.length > 0 };
    },
    async save(albumId, photoId, faces) {
      requireOn(albumId);
      const photo = album(albumId).photos.find(({ id }) => id === photoId);
      if (!photo) throw new Error("Photo not found.");
      if (!scans.has(photoId)) {
        scans.set(photoId, { albumId, faces: faces.map(({ area, data }) => ({ id: createDemoId(), area: roundArea(area), data, rejected: [] })) });
      }
      return describe(albumId, photo);
    },
    async name(albumId, name, faces) {
      const result = choose(albumId, faces, ({ photoId }, face) => {
        const owner = matchTags(facesIn(photoId), tagsOf(photoId)).get(face.id)?.person;
        if (!owner) addTag(albumId, photoId, name, face.area);
        return owner && !samePerson(owner.name, name) ? "taken" : undefined;
      });
      const person = result.done.length ? peopleOf(albumId).find((candidate) => samePerson(candidate.name, name)) : undefined;
      return { ...result, person: person ?? null };
    },
    async reject(albumId, personId, faces) {
      const result = choose(albumId, faces, ({ photoId }, face) => {
        changeFaces(photoId, (candidate) => candidate === face ? withRejected(face, personId) : candidate);
        return undefined;
      });
      return { ...result, person: null };
    },
  };

  const changes: NameChanges = {
    corrected(photoId, tag) {
      const found = faceOf(photoId, tag.id);
      if (found) changeFaces(photoId, (face) => face.id === found[0] ? withRejected(face, found[1].person.id) : face);
    },
    removed(photoId, tag) {
      const found = faceOf(photoId, tag.id);
      if (found) changeFaces(photoId, (face) => face.id === found[0] ? undefined : face);
    },
    merged(personId, into) {
      for (const photoId of scans.keys()) {
        changeFaces(photoId, (face) => face.rejected.includes(personId) ? withRejected(face, into) : face);
      }
    },
  };

  return {
    recognition,
    changes,
    /** For photos that are deleted permanently or move to another album. */
    forgetFaceData: (photoIds: readonly string[]): void => { for (const id of photoIds) scans.delete(id); },
  };
}