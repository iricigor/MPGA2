/**
 * Compares face data on the device of the person who looks at it. The Android app has the same steps
 * in FaceMatching.kt, and recognition/tests/expected.json holds an example that both must reproduce.
 */
import type { FaceArea } from "../face-areas.ts";
import type { RecognizedFace, RecognizedPhoto } from "./recognition.ts";

/** A drawn area is usually larger than the found one, so a moderate overlap is enough. As in api\recognition.js. */
const smallestOverlap = 0.2;
/** From here on, a face is suggested to be a person. In measurements, 1 of 300 strangers got a suggestion. */
export const suggestionLimit = 0.42;
/** From here on, faces without a name count as one person. Higher, because nobody checks a group face by face. */
export const groupLimit = 0.5;

export interface FoundFace {
  readonly photoId: string;
  readonly face: RecognizedFace;
}

/** Called now and then during long calculations, so that the page can react meanwhile. */
type Breathe = () => Promise<void> | void;

function overlap(a: FaceArea, b: FaceArea): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  return width * height / (a.width * a.height + b.width * b.height - width * height);
}

/** Finds the tag that names each face of one photo: the best overlaps first, and every tag names one face. */
export function matchTags<Tag extends { readonly id: string; readonly area: FaceArea | null }>(
  faces: readonly { readonly id: string; readonly area: FaceArea | null }[], tags: readonly Tag[],
): Map<string, Tag> {
  const pairs = faces.flatMap((face) => tags.map((tag) => ({ face, tag, value: face.area && tag.area ? overlap(face.area, tag.area) : 0 })))
    .filter(({ value }) => value >= smallestOverlap)
    .sort((a, b) => b.value - a.value || (a.face.id + a.tag.id < b.face.id + b.tag.id ? -1 : 1));
  const matches = new Map<string, Tag>();
  const used = new Set<string>();
  for (const { face, tag } of pairs) {
    if (matches.has(face.id) || used.has(tag.id)) continue;
    matches.set(face.id, tag);
    used.add(tag.id);
  }
  return matches;
}

/** The sum of face data scaled to the same length; it points to the middle of the faces. */
export class Middle {
  readonly sum = new Float64Array(128);
  length = 0;

  add(unit: Float64Array, factor = 1): void {
    let squares = 0;
    for (let i = 0; i < 128; i++) {
      const value = this.sum[i] + factor * unit[i];
      this.sum[i] = value;
      squares += value * value;
    }
    this.length = Math.sqrt(squares);
  }

  /** The cosine similarity: 1 for the same direction, about 0 for unrelated faces. */
  similarity(other: Middle): number {
    return this.length && other.length ? dot(this.sum, other.sum) / (this.length * other.length) : 0;
  }

  similarityTo(unit: Float64Array): number {
    return this.length ? dot(this.sum, unit) / this.length : 0;
  }
}

function dot(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < 128; i++) sum += a[i] * b[i];
  return sum;
}

export function unitOf(data: Int8Array): Float64Array {
  let squares = 0;
  for (let i = 0; i < 128; i++) squares += data[i] * data[i];
  const length = Math.sqrt(squares);
  const unit = new Float64Array(128);
  for (let i = 0; i < 128; i++) unit[i] = data[i] / length;
  return unit;
}

/**
 * Who the faces without a name could be, by face ID. A person is suggested once per photo at most. Faces
 * outside of an edited picture still tell how a named person looks, but nobody is asked about them.
 */
export function suggestPeople(photos: readonly RecognizedPhoto[]): Map<string, string> {
  const people = new Map<string, Middle>();
  for (const { faces } of photos) {
    for (const { personId, data } of faces) {
      if (!personId) continue;
      if (!people.has(personId)) people.set(personId, new Middle());
      people.get(personId)!.add(unitOf(data));
    }
  }
  const suggestions = new Map<string, string>();
  if (!people.size) return suggestions;
  for (const { faces } of photos) {
    const present = new Set(faces.map(({ personId }) => personId));
    const pairs: { readonly face: string; readonly person: string; readonly value: number }[] = [];
    for (const { id, area, personId, data, rejected } of faces) {
      if (personId || !area) continue;
      const unit = unitOf(data);
      for (const [person, middle] of people) {
        if (present.has(person) || rejected.includes(person)) continue;
        const value = middle.similarityTo(unit);
        if (value >= suggestionLimit) pairs.push({ face: id, person, value });
      }
    }
    for (const { face, person } of pairs.sort((a, b) => b.value - a.value)) {
      if (suggestions.has(face) || present.has(person)) continue;
      suggestions.set(face, person);
      present.add(person);
    }
  }
  return suggestions;
}

interface Group extends Middle {
  members: number[];
  photos: Set<string>;
}

function newGroup(): Group {
  return Object.assign(new Middle(), { members: [], photos: new Set<string>() });
}

/** Puts similar faces together, largest group first. Nobody is twice in one photo. */
export async function groupFaces(found: readonly FoundFace[], breathe: Breathe = () => {}): Promise<readonly (readonly FoundFace[])[]> {
  const units = found.map(({ face }) => unitOf(face.data));
  let groups: Group[] = [];
  const home: Group[] = [];

  function join(index: number, group: Group): void {
    group.add(units[index]);
    group.members.push(index);
    group.photos.add(found[index].photoId);
    home[index] = group;
  }
  function place(index: number): void {
    let best: Group | undefined;
    let most = groupLimit;
    for (const group of groups) {
      if (group.photos.has(found[index].photoId)) continue;
      const value = group.similarityTo(units[index]);
      if (value > most) [best, most] = [group, value];
    }
    if (!best) groups.push(best = newGroup());
    join(index, best);
  }

  for (let index = 0; index < found.length; index++) {
    place(index);
    await breathe();
  }

  // The first faces of a person can have started two groups.
  let pairs: { readonly a: Group; readonly b: Group; readonly value: number }[] = [];
  const compare = (a: Group, b: Group) => {
    for (const photo of b.photos) if (a.photos.has(photo)) return;
    const value = a.similarity(b);
    if (value > groupLimit) pairs.push({ a, b, value });
  };
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) compare(groups[i], groups[j]);
    await breathe();
  }
  for (;;) {
    let best: (typeof pairs)[number] | undefined;
    for (const pair of pairs) {
      if (!best || pair.value > best.value) best = pair;
    }
    if (!best) break;
    const { a, b } = best;
    for (const index of b.members) join(index, a);
    groups = groups.filter((group) => group !== b);
    pairs = pairs.filter((pair) => ![pair.a, pair.b].some((group) => group === a || group === b));
    for (const group of groups) if (group !== a) compare(a, group);
    await breathe();
  }

  // Early faces were placed before their group was complete.
  for (let round = 0; round < 2; round++) {
    for (let index = 0; index < found.length; index++) {
      const group = home[index];
      if (group.members.length > 1) {
        group.add(units[index], -1);
        group.members = group.members.filter((member) => member !== index);
        group.photos.delete(found[index].photoId);
        place(index);
      }
      await breathe();
    }
  }
  return groups.map(({ members }) => members.sort((a, b) => a - b))
    .sort((a, b) => b.length - a.length || a[0] - b[0])
    .map((members) => members.map((index) => found[index]));
}