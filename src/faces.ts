import { createDemoId } from "./addresses.ts";
import { roundArea, sameArea } from "./face-areas.ts";
import type { FaceArea } from "./face-areas.ts";
import { shownArea, sourceArea } from "./photo-edit.ts";
import { ValidationError } from "./store.ts";
import type { Album, Deletion } from "./store.ts";

/** What members of an album can do with the people in its photos. */
export interface FaceOptions {
  readonly nameLength: number;
}

/** Somebody in the photos of one album. This is only a name: it has nothing to do with members and accounts. */
export interface PersonName {
  readonly id: string;
  readonly name: string;
}

export interface Person extends PersonName {
  readonly photoCount: number;
  /** The photo that shows the face best. The area is missing when nobody marked the face. */
  readonly face: { readonly photoId: string; readonly area: FaceArea | null } | null;
}

export interface PersonPhotos extends Person {
  readonly photoIds: readonly string[];
}

/** A person in one photo, with or without a marked face. */
export interface FaceTag {
  readonly id: string;
  readonly person: PersonName;
  /** Relative to the photo as members see it, which may be edited. */
  readonly area: FaceArea | null;
  /** The face was marked, but the photo was cropped without it. Reverting the edit brings the area back. */
  readonly hidden?: boolean;
}

/** The people in the photos of an album. Changes of a photo's tags return all its tags. */
export interface PhotoFaces {
  /** Those in most photos first. */
  people(albumId: string): Promise<readonly Person[]>;
  person(albumId: string, personId: string): Promise<PersonPhotos>;
  rename(albumId: string, personId: string, name: string): Promise<PersonPhotos>;
  /** Puts everything of one person under the name of the other. */
  merge(albumId: string, personId: string, into: string): Promise<PersonPhotos>;
  /** Removes the person from all photos. */
  remove(albumId: string, personId: string): Promise<Deletion>;
  tags(albumId: string, photoId: string): Promise<readonly FaceTag[]>;
  /** Repeating a request with the same ID does not add the tag again. */
  addTag(albumId: string, photoId: string, name: string, area: FaceArea | null, requestId: string, editVersion?: number): Promise<readonly FaceTag[]>;
  /** `editVersion` is the one of the picture on which the area was drawn. */
  changeTag(albumId: string, photoId: string, tagId: string, change: { name?: string; area?: FaceArea; editVersion?: number }):
  Promise<readonly FaceTag[]>;
  removeTag(albumId: string, photoId: string, tagId: string): Promise<readonly FaceTag[]>;
}

export const faceOptions: FaceOptions = { nameLength: 80 };

/** The smallest share of a photo's width and height that an area can have. */
export const smallestSide = 0.005;

export const personGone = "This person is no longer in the album.";

export const tidyName = (name: string): string => name.normalize("NFC").replace(/\s+/g, " ").trim();
/** The same name in another case or with other spaces is the same person. */
const nameKey = (name: string): string => tidyName(name).toLowerCase();
export const samePerson = (a: string, b: string): boolean => nameKey(a) === nameKey(b);

interface StoredTag {
  readonly id: string;
  readonly albumId: string;
  readonly photoId: string;
  readonly personId: string;
  /** Always relative to the unedited photo, so that it is right again after a revert. */
  readonly area: FaceArea | null;
}

/** Told before names change, because what recognition stored for a face has to follow. */
export interface NameChanges {
  /** Somebody took the name off a face or gave it another one. */
  corrected(photoId: string, tag: { readonly id: string }): void;
  /** The person of this tag is deleted. */
  removed(photoId: string, tag: { readonly id: string }): void;
  merged(personId: string, into: string): void;
}

/** Keeps the people in memory, apart from the photos so that tags stay while a photo is in the recycle bin. */
export function createFaces(album: (id: string) => Album, changes?: NameChanges) {
  let people: readonly (PersonName & { readonly albumId: string })[] = [];
  let tags: readonly StoredTag[] = [];

  function cleanName(name: string): string {
    const clean = tidyName(name);
    if (!clean || clean.length > faceOptions.nameLength || /[\p{Cc}\p{Cf}]/u.test(clean.replace(/[\u200c\u200d]/g, ""))) {
      throw new ValidationError("name", `Enter a name of up to ${faceOptions.nameLength} characters.`);
    }
    return clean;
  }

  const named = (albumId: string, name: string) => people.find((person) => person.albumId === albumId && samePerson(person.name, name));

  function requirePerson(albumId: string, personId: string) {
    const person = people.find(({ id, albumId: at }) => id === personId && at === albumId);
    if (!person) throw new Error(personGone);
    return person;
  }

  function requirePhoto(albumId: string, photoId: string): void {
    if (!album(albumId).photos.some(({ id }) => id === photoId)) throw new Error("Photo not found.");
  }

  /** Edited photos have another shape and other parts than the photo to which stored areas belong. */
  const areasOf = (albumId: string, photoId: string) => {
    const { edit, unedited } = album(albumId).photos.find(({ id }) => id === photoId) ?? {};
    return {
      shown: (area: FaceArea | null) => area && edit && unedited ? shownArea(unedited, edit, area) : area,
      stored: (area: FaceArea) => roundArea(edit && unedited ? sourceArea(unedited, edit, area) : area),
    };
  };

  /** People exist only through their tags. */
  function setTags(changed: readonly StoredTag[]): void {
    tags = changed;
    people = people.filter(({ id }) => tags.some(({ personId }) => personId === id));
  }

  /** A person marked with an area needs no second mention without one. */
  const visible = (all: readonly StoredTag[]) => all.filter((tag, index) => tag.area || !all.some((other, at) =>
    other !== tag && other.photoId === tag.photoId && other.personId === tag.personId && (other.area || at < index)));

  function tagsOf(albumId: string, photoId: string): readonly FaceTag[] {
    const { shown } = areasOf(albumId, photoId);
    const all = visible(tags.filter((tag) => tag.photoId === photoId)).map(({ id, personId, area: stored }): FaceTag => {
      const { name } = people.find((person) => person.id === personId)!;
      const area = shown(stored);
      return { id, person: { id: personId, name }, area, ...(stored && !area && { hidden: true }) };
    });
    // Somebody whose face is still in the picture, or who is hidden twice, is not listed again.
    return all.filter((tag, index) => !tag.hidden || !all.some((other, at) =>
      other !== tag && other.person.id === tag.person.id && (other.area || at < index)));
  }

  function describe({ id, name, albumId }: (typeof people)[number]): PersonPhotos {
    const photos = new Set(album(albumId).photos.map((photo) => photo.id));
    const own = visible(tags).filter(({ personId, photoId }) => personId === id && photos.has(photoId));
    const size = ({ area }: StoredTag) => area ? area.width * area.height : 0;
    const best = own.map((tag) => ({ ...tag, area: areasOf(albumId, tag.photoId).shown(tag.area) }))
      .reduce<StoredTag | undefined>((largest, tag) => largest && size(largest) >= size(tag) ? largest : tag, undefined);
    const photoIds = [...new Set(own.map(({ photoId }) => photoId))];
    return { id, name, photoCount: photoIds.length, face: best ? { photoId: best.photoId, area: best.area } : null, photoIds };
  }

  /** The ID of the person with this name, who joins the album if necessary. */
  function personFor(albumId: string, name: string): string {
    const known = named(albumId, name);
    if (known) return known.id;
    const person = { id: createDemoId(), albumId, name };
    people = [...people, person];
    return person.id;
  }

  /** `place` belongs to the unedited photo. */
  function addTag(albumId: string, photoId: string, name: string, place: FaceArea | null, id: string): readonly FaceTag[] {
    requirePhoto(albumId, photoId);
    const clean = cleanName(name);
    if (tags.some((tag) => tag.id === id)) return tagsOf(albumId, photoId);
    const personId = personFor(albumId, clean);
    const own = visible(tags.filter((tag) => tag.photoId === photoId && tag.personId === personId));
    if (own.some((tag) => !place || sameArea(tag.area, place))) return tagsOf(albumId, photoId);
    const unmarked = own.find((tag) => !tag.area);
    setTags(unmarked ? tags.map((tag) => tag === unmarked ? { ...tag, area: place } : tag)
      : [...tags, { id, albumId, photoId, personId, area: place }]);
    return tagsOf(albumId, photoId);
  }

  const faces: PhotoFaces = {
    async people(albumId) {
      return people.filter((person) => person.albumId === albumId).map(describe).map(({ photoIds: _, ...person }) => person)
        .sort((a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name));
    },
    person: async (albumId, personId) => describe(requirePerson(albumId, personId)),
    async rename(albumId, personId, name) {
      const person = requirePerson(albumId, personId);
      const clean = cleanName(name);
      const other = named(albumId, clean);
      if (other && other !== person) {
        throw new ValidationError("name", `“${other.name}” is already a person in this album. Merge the two people instead.`);
      }
      const renamed = { ...person, name: clean };
      people = people.map((candidate) => candidate === person ? renamed : candidate);
      return describe(renamed);
    },
    async merge(albumId, personId, into) {
      const person = requirePerson(albumId, personId);
      const target = requirePerson(albumId, into);
      changes?.merged(person.id, target.id);
      setTags(tags.map((tag) => tag.personId === person.id ? { ...tag, personId: target.id } : tag));
      return describe(target);
    },
    async remove(albumId, personId) {
      const person = requirePerson(albumId, personId);
      for (const tag of tags) if (tag.personId === person.id) changes?.removed(tag.photoId, tag);
      setTags(tags.filter((tag) => tag.personId !== person.id));
      return { cleanupPending: false };
    },
    async tags(albumId, photoId) {
      requirePhoto(albumId, photoId);
      return tagsOf(albumId, photoId);
    },
    addTag: async (albumId, photoId, name, area, requestId) =>
      addTag(albumId, photoId, name, area && areasOf(albumId, photoId).stored(area), requestId),
    async changeTag(albumId, photoId, tagId, change) {
      requirePhoto(albumId, photoId);
      const tag = tags.find(({ id }) => id === tagId);
      if (!tag) throw new Error("This tag was removed.");
      const personId = change.name === undefined ? tag.personId : personFor(albumId, cleanName(change.name));
      const area = change.area ? areasOf(albumId, photoId).stored(change.area) : tag.area;
      if (personId !== tag.personId) changes?.corrected(photoId, tag);
      setTags(tags.map((candidate) => candidate === tag ? { ...tag, personId, area } : candidate));
      return tagsOf(albumId, photoId);
    },
    async removeTag(albumId, photoId, tagId) {
      requirePhoto(albumId, photoId);
      const tag = tags.find(({ id }) => id === tagId);
      // Mentions without an area are hidden behind this tag and would appear once it is gone.
      if (tag) {
        changes?.corrected(photoId, tag);
        setTags(tags.filter((other) => other !== tag &&
          !(other.photoId === photoId && other.personId === tag.personId && !other.area)));
      }
      return tagsOf(albumId, photoId);
    },
  };

  return {
    faces,
    addTag,
    /** The tags of a photo with their places in the unedited photo. */
    storedTagsOf: (photoId: string): readonly FaceTag[] => visible(tags.filter((tag) => tag.photoId === photoId))
      .map(({ id, personId, area }) => ({ id, person: { id: personId, name: people.find((person) => person.id === personId)!.name }, area })),
    /** The place of a face in the photo as it looks now; null if it was cropped out. */
    shownArea: (albumId: string, photoId: string, area: FaceArea): FaceArea | null => areasOf(albumId, photoId).shown(area),
    peopleOf: (albumId: string): readonly PersonName[] =>
      people.filter((person) => person.albumId === albumId).map(({ id, name }) => ({ id, name })),
    /** Who is in a photo, each person once. */
    peopleIn: (photoId: string): readonly PersonName[] =>
      people.filter(({ id }) => tags.some((tag) => tag.photoId === photoId && tag.personId === id)).map(({ id, name }) => ({ id, name })),
    /** Marks the fictional people of the demo. */
    addFaceSamples(albumId: string, photoId: string, samples: readonly (readonly [name: string, area: FaceArea | null])[]): void {
      for (const [name, area] of samples) addTag(albumId, photoId, name, area && roundArea(area), createDemoId());
    },
    /** For photos that are deleted permanently. */
    forgetFaces(photoIds: readonly string[]): void {
      setTags(tags.filter(({ photoId }) => !photoIds.includes(photoId)));
    },
  };
}
