import { createDemoId } from "./addresses.ts";
import { roundArea, sameArea } from "./face-areas.ts";
import type { FaceArea } from "./face-areas.ts";
import { shownArea, sourceArea } from "./photo-edit.ts";
import { ValidationError } from "./store.ts";
import type { Album, Deletion } from "./store.ts";

/** What members of an album can do with the people in its photos. */
export interface FaceOptions {
  readonly nameLength: number;
  /** People can be connected across albums, and Contributors can change them in every photo. Older services lack this. */
  readonly connect?: boolean;
  /** The service lists people of all albums and remembers who is not the same person, which suggestions across albums need. */
  readonly compare?: boolean;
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
  /** The same human in all albums that the viewer can open. Missing in answers to changes and from older services. */
  readonly connected?: Connected;
}

/** Names a person of another album. */
export interface PersonPlace {
  readonly albumId: string;
  readonly personId: string;
}

export interface Connected {
  /** The name used on most photos. */
  readonly name: string;
  readonly photoCount: number;
  readonly face: (NonNullable<Person["face"]> & { readonly albumId: string }) | null;
  /** The person of the album that was asked about comes first. */
  readonly people: readonly ConnectedPerson[];
}

export interface ConnectedPerson extends Person {
  readonly albumId: string;
  readonly albumTitle: string;
  readonly photoIds: readonly string[];
  /** Whether the viewer may correct people in that album. */
  readonly mayChange: boolean;
}

/** Somebody in other albums who can be connected with a person of this one. */
export interface Offer extends PersonPlace {
  readonly name: string;
  /** The titles of the albums that use this name. */
  readonly albums: readonly string[];
  readonly face: Person["face"];
}

/** Somebody in one of several albums. */
export interface HumanPerson extends Person {
  readonly albumId: string;
  readonly albumTitle: string;
}

/** The same human in all albums, for viewers who may connect them with others. */
export interface Human {
  /** Includes albums where all their photos are in the recycle bin. */
  readonly albumIds: readonly string[];
  /** Those with photos on show, at least one. */
  readonly people: readonly HumanPerson[];
}

export interface Everybody {
  readonly humans: readonly Human[];
  /** Who is not the same person, according to somebody; positions in `humans`. */
  readonly different: readonly (readonly [number, number])[];
}

/** What became of a photo when several were corrected. */
export interface Correction {
  readonly photoId: string;
  readonly status: "changed" | "skipped";
  /** The photo is gone, or the person is no longer tagged in it. */
  readonly reason?: "gone" | "untagged";
}

/** Who somebody really is. With `join`, it is the same human as that person of another album. */
export interface NewName {
  readonly name: string;
  readonly join?: PersonPlace;
}

/** Whom a face resembles, according to recognition. */
export interface Resembled extends PersonName {
  /** Set for somebody of another album. Confirming also connects the two. */
  readonly from?: PersonPlace & { readonly albumTitle: string };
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
  addTag(albumId: string, photoId: string, name: string, area: FaceArea | null, requestId: string, editVersion?: number,
    join?: PersonPlace): Promise<readonly FaceTag[]>;
  /** `editVersion` is the one of the picture on which the area was drawn. */
  changeTag(albumId: string, photoId: string, tagId: string,
    change: { name?: string; area?: FaceArea; editVersion?: number; join?: PersonPlace }): Promise<readonly FaceTag[]>;
  removeTag(albumId: string, photoId: string, tagId: string): Promise<readonly FaceTag[]>;
  /** Connects a person with one of another album, and everybody who is connected to either. */
  join(albumId: string, personId: string, other: PersonPlace): Promise<PersonPhotos>;
  /** Separates a person from the same human in other albums. */
  separate(albumId: string, personId: string): Promise<PersonPhotos>;
  /** People of other albums who can be connected with this person, or with somebody who gets tagged here. */
  offers(albumId: string, personId?: string): Promise<readonly Offer[]>;
  /** Everybody whom the viewer may connect with others, from all albums. */
  everybody(): Promise<Everybody>;
  /** Remembers that two people are not the same human, so that nobody is asked again. They can still be connected. */
  different(albumId: string, personId: string, other: PersonPlace): Promise<void>;
  /** Takes the person off up to 50 photos, or gives their faces to somebody else. */
  correct(albumId: string, personId: string, photoIds: readonly string[], to?: NewName): Promise<readonly Correction[]>;
}

export const faceOptions: FaceOptions = { nameLength: 80, connect: true, compare: true };

/** How many photos one correction can have. */
export const correctionLimit = 50;

/** The smallest share of a photo's width and height that an area can have. */
export const smallestSide = 0.005;

export const personGone = "This person is no longer in the album.";

export const tidyName = (name: string): string => name.normalize("NFC").replace(/\s+/g, " ").trim();
/** The same name in another case or with other spaces is the same person. */
export const nameKey = (name: string): string => tidyName(name).toLowerCase();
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
  type StoredPerson = PersonName & { readonly albumId: string; readonly sharedId?: string };
  let people: readonly StoredPerson[] = [];
  let tags: readonly StoredTag[] = [];
  /** People who are not the same human, by ID. */
  let different: readonly (readonly [string, string])[] = [];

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
    different = different.filter((pair) => pair.every((id) => people.some((person) => person.id === id)));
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

  function describe({ id, name, albumId }: StoredPerson): PersonPhotos {
    const photos = new Set(album(albumId).photos.map((photo) => photo.id));
    const own = visible(tags).filter(({ personId, photoId }) => personId === id && photos.has(photoId));
    const size = ({ area }: StoredTag) => area ? area.width * area.height : 0;
    const best = own.map((tag) => ({ ...tag, area: areasOf(albumId, tag.photoId).shown(tag.area) }))
      .reduce<StoredTag | undefined>((largest, tag) => largest && size(largest) >= size(tag) ? largest : tag, undefined);
    const photoIds = [...new Set(own.map(({ photoId }) => photoId))];
    return { id, name, photoCount: photoIds.length, face: best ? { photoId: best.photoId, area: best.area } : null, photoIds };
  }

  /** Undefined once the album is deleted. */
  function liveAlbum(albumId: string): Album | undefined {
    try { return album(albumId); } catch { return undefined; }
  }

  /** Everybody who is the same human as this person, who comes first. */
  const groupOf = (person: StoredPerson): readonly StoredPerson[] => [person, ...people.filter((other) =>
    other.id !== person.id && person.sharedId && other.sharedId === person.sharedId && liveAlbum(other.albumId))];

  /** Makes two groups one. Nobody can be two people of the same album. */
  function connect(group: readonly StoredPerson[], other: readonly StoredPerson[]): void {
    const shared = group[0].sharedId;
    if (shared && shared === other[0].sharedId) return;
    const all = [...group, ...other];
    for (const [index, person] of all.entries()) {
      const twin = all.slice(0, index).find(({ albumId }) => albumId === person.albumId);
      if (!twin) continue;
      const both = twin.name === person.name ? `two people called “${person.name}”` : `“${twin.name}” and “${person.name}”`;
      throw new Error(`This would connect ${both} in the album “${album(person.albumId).title}”. If they are the same person, merge them there first.`);
    }
    const sharedId = shared ?? other[0].sharedId ?? createDemoId();
    people = people.map((person) => all.some(({ id }) => id === person.id) ? { ...person, sharedId } : person);
  }

  function describeConnected(person: StoredPerson): PersonPhotos {
    const [own, ...others] = groupOf(person).map((entry): ConnectedPerson =>
      ({ ...describe(entry), albumId: entry.albumId, albumTitle: album(entry.albumId).title, mayChange: true }));
    const all = [own, ...others.filter(({ photoCount }) => photoCount).sort((a, b) => a.albumTitle.localeCompare(b.albumTitle))];
    const uses = (name: string) => all.reduce((total, entry) => total + (samePerson(entry.name, name) ? entry.photoCount : 0), 0);
    const size = ({ face }: Person) => face?.area ? face.area.width * face.area.height : face ? 0 : -1;
    const best = [...all].sort((a, b) => size(b) - size(a))[0];
    return {
      ...describe(person),
      connected: {
        name: [...all].sort((a, b) => uses(b.name) - uses(a.name))[0].name,
        photoCount: all.reduce((total, { photoCount }) => total + photoCount, 0),
        face: best.face && { ...best.face, albumId: best.albumId },
        people: all,
      },
    };
  }

  /**
   * The ID of the person with this name, who joins the album if necessary. With `join`, it is whoever is connected
   * to that person of another album.
   */
  function personFor(albumId: string, name: string, join?: PersonPlace): string {
    const other = join && groupOf(requirePerson(join.albumId, join.personId));
    const connected = other?.find((entry) => entry.albumId === albumId);
    if (connected) return connected.id;
    const known = named(albumId, name);
    const person = known ?? { id: createDemoId(), albumId, name };
    if (!known) people = [...people, person];
    if (other) {
      try {
        connect(groupOf(person), other);
      } catch (reason) {
        if (!known) people = people.filter((candidate) => candidate !== person);
        throw reason;
      }
    }
    return person.id;
  }

  /** `place` belongs to the unedited photo. */
  function addTag(albumId: string, photoId: string, name: string, place: FaceArea | null, id: string, join?: PersonPlace): readonly FaceTag[] {
    requirePhoto(albumId, photoId);
    const clean = cleanName(name);
    if (tags.some((tag) => tag.id === id)) return tagsOf(albumId, photoId);
    const personId = personFor(albumId, clean, join);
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
    person: async (albumId, personId) => describeConnected(requirePerson(albumId, personId)),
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
      const [, ...connected] = groupOf(person);
      if (connected.length && person.sharedId !== target.sharedId) connect(groupOf(target), connected);
      changes?.merged(person.id, target.id);
      different = different.map(([a, b]) => [a === person.id ? target.id : a, b === person.id ? target.id : b] as const)
        .filter(([a, b]) => a !== b);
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
    addTag: async (albumId, photoId, name, area, requestId, _editVersion, join) =>
      addTag(albumId, photoId, name, area && areasOf(albumId, photoId).stored(area), requestId, join),
    async changeTag(albumId, photoId, tagId, change) {
      requirePhoto(albumId, photoId);
      const tag = tags.find(({ id }) => id === tagId);
      if (!tag) throw new Error("This tag was removed.");
      const personId = change.name === undefined ? tag.personId : personFor(albumId, cleanName(change.name), change.join);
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
    async join(albumId, personId, other) {
      const person = requirePerson(albumId, personId);
      connect(groupOf(person), groupOf(requirePerson(other.albumId, other.personId)));
      return describeConnected(requirePerson(albumId, personId));
    },
    async separate(albumId, personId) {
      const [person, ...others] = groupOf(requirePerson(albumId, personId));
      const separated = others.length < 2 ? [person, ...others] : [person];
      // Otherwise they would be suggested again at once.
      different = [...different, ...others.map(({ id }) => [person.id, id] as const)];
      people = people.map((candidate) => {
        if (!separated.some(({ id }) => id === candidate.id)) return candidate;
        const { sharedId: _, ...rest } = candidate;
        return rest;
      });
      return describeConnected(requirePerson(albumId, personId));
    },
    async offers(albumId, personId) {
      const own = personId === undefined ? undefined : groupOf(requirePerson(albumId, personId));
      const isListed = (person: StoredPerson) => {
        if (person.albumId === albumId || !liveAlbum(person.albumId) || !describe(person).photoCount) return false;
        const group = groupOf(person);
        if (own) return !own.some(({ id }) => id === person.id);
        if (group.some((other) => other.albumId === albumId)) return false;
        const namesake = named(albumId, person.name);
        return !namesake || !groupOf(namesake).some((twin) => group.some((other) => other.albumId === twin.albumId));
      };
      const offers = new Map<string, Offer>();
      for (const person of people.filter(isListed)) {
        const key = `${person.sharedId ?? person.id} ${nameKey(person.name)}`;
        const known = offers.get(key);
        const { title } = album(person.albumId);
        offers.set(key, known ? { ...known, albums: [...known.albums, title] }
          : { albumId: person.albumId, personId: person.id, name: person.name, albums: [title], face: describe(person).face });
      }
      return [...offers.values()].sort((a, b) => a.name.localeCompare(b.name) || a.albums[0].localeCompare(b.albums[0]));
    },
    async everybody() {
      const groups: (readonly StoredPerson[])[] = [];
      for (const person of people) {
        if (liveAlbum(person.albumId) && !groups.some((group) => group.some(({ id }) => id === person.id))) groups.push(groupOf(person));
      }
      const listed = groups.map((group) => ({ group, shown: group.map((person): HumanPerson => {
        const { photoIds: _, ...rest } = describe(person);
        return { ...rest, albumId: person.albumId, albumTitle: album(person.albumId).title };
      }).filter(({ photoCount }) => photoCount) })).filter(({ shown }) => shown.length);
      const position = (personId: string) => listed.findIndex(({ group }) => group.some(({ id }) => id === personId));
      return {
        humans: listed.map(({ group, shown }) => ({ albumIds: group.map(({ albumId }) => albumId), people: shown })),
        different: different.map(([a, b]) => [position(a), position(b)] as const).filter(([a, b]) => a >= 0 && b >= 0 && a !== b),
      };
    },
    async different(albumId, personId, other) {
      different = [...different, [requirePerson(albumId, personId).id, requirePerson(other.albumId, other.personId).id]];
    },
    async correct(albumId, personId, photoIds, to) {
      const person = requirePerson(albumId, personId);
      const here = new Set(album(albumId).photos.map(({ id }) => id));
      const isWrong = (tag: StoredTag) => tag.personId === person.id && here.has(tag.photoId) && photoIds.includes(tag.photoId);
      const wrong = tags.filter(isWrong);
      const results = photoIds.map((photoId): Correction => !here.has(photoId) ? { photoId, status: "skipped", reason: "gone" }
        : wrong.some((tag) => tag.photoId === photoId) ? { photoId, status: "changed" } : { photoId, status: "skipped", reason: "untagged" });
      const name = to && cleanName(to.name);
      if (!wrong.length) return results;
      const target = to && personFor(albumId, name!, to.join);
      if (target === person.id) throw new ValidationError("name", "Choose somebody else.");
      for (const tag of visible(wrong)) changes?.corrected(tag.photoId, tag);
      setTags(target ? tags.map((tag) => isWrong(tag) ? { ...tag, personId: target } : tag) : tags.filter((tag) => !isWrong(tag)));
      return results;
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
    peopleIn: (photoId: string) =>
      people.filter(({ id }) => tags.some((tag) => tag.photoId === photoId && tag.personId === id))
        .map(({ id, name, sharedId }) => ({ id, name, ...(sharedId && { searchId: sharedId }) })),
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
