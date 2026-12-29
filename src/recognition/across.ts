/**
 * Compares the people of several albums on the device of somebody who may change all of them. The Android app has
 * the same steps in AcrossAlbums.kt, and recognition/tests/expected.json holds an example that both must reproduce.
 */
import { nameKey } from "../faces.ts";
import type { Everybody, Human, HumanPerson } from "../faces.ts";
import { Middle, unitOf } from "./match.ts";
import type { RecognizedPhoto } from "./recognition.ts";

/**
 * From here on, faces of two albums are suggested to be the same person. Higher than within one album, because all
 * albums together have many more people: among 200, a stranger resembled somebody in up to 8 of 100 cases with the
 * limit of one album, and in at most 1 with this one.
 */
export const acrossLimit = 0.5;
/** The service connects a person in at most this many albums. */
const mostAlbums = 45;

/** "Are these two the same person?" */
export interface SamePerson {
  /** Somebody in the album on the page. */
  readonly own: Human;
  readonly other: Human;
  /** Their faces could not be compared, so that only the names tell. */
  readonly byName: boolean;
}

export interface AcrossAlbums {
  /** The most similar first, and everybody at most once: the next question depends on the answer. */
  readonly questions: readonly SamePerson[];
  /** Who the faces without a name could be, by face ID. */
  readonly suggestions: ReadonlyMap<string, Human>;
}

/** The same for both orders, so that an answer counts from either album. */
const pairKey = (a: string, b: string): string => a < b ? `${a} ${b}` : `${b} ${a}`;

/** Every pair of people that a question is about. */
export const pairsOf = ({ own, other }: Pick<SamePerson, "own" | "other">): readonly string[] =>
  own.people.flatMap((a) => other.people.map((b) => pairKey(a.id, b.id)));

/** Who stands for a human of other albums: the person with the most photos. */
export const mainPerson = ({ people }: Human): HumanPerson =>
  people.reduce((most, person) => person.photoCount > most.photoCount ? person : most);

/**
 * Finds out who of other albums is also in this one.
 *
 * `names` are the people of this album, `photos` the scanned photos of every album whose faces may be compared,
 * and `suggested` the faces that already have a suggestion from this album. Pairs in `later` are not asked about.
 */
export function compareAlbums({ albumId, names, everybody: { humans, different }, photos, suggested, later }: {
  albumId: string;
  names: readonly string[];
  everybody: Everybody;
  photos: ReadonlyMap<string, readonly RecognizedPhoto[]>;
  suggested: ReadonlySet<string>;
  later: ReadonlySet<string>;
}): AcrossAlbums {
  const middles = humans.map(({ people }) => {
    const middle = new Middle();
    for (const { albumId: at, id } of people) {
      for (const { faces } of photos.get(at) ?? []) {
        for (const { personId, data } of faces) if (personId === id) middle.add(unitOf(data));
      }
    }
    return middle;
  });
  const answered = new Set(different.map(([a, b]) => pairKey(String(a), String(b))));
  const own: number[] = [];
  const others: number[] = [];
  for (const [index, { albumIds, people }] of humans.entries()) {
    if (people.some((person) => person.albumId === albumId)) own.push(index);
    else if (!albumIds.includes(albumId)) others.push(index);
  }

  const similar: { readonly a: number; readonly b: number; readonly value: number }[] = [];
  const namesakes: { readonly a: number; readonly b: number; readonly value: number }[] = [];
  /** People who resemble somebody with a name here. Unnamed faces would only repeat that question. */
  const resembling = new Set<number>();
  for (const a of own) {
    const albumIds = new Set(humans[a].albumIds);
    const keys = new Set(humans[a].people.map(({ name }) => nameKey(name)));
    for (const b of others) {
      const known = middles[a].length > 0 && middles[b].length > 0;
      const value = known ? middles[a].similarity(middles[b]) : 0;
      if (known ? value < acrossLimit : !humans[b].people.some(({ name }) => keys.has(nameKey(name)))) continue;
      if (answered.has(pairKey(String(a), String(b)))) continue;
      if (known) resembling.add(b);
      if (humans[b].albumIds.some((id) => albumIds.has(id)) || humans[a].albumIds.length + humans[b].albumIds.length > mostAlbums) continue;
      if (pairsOf({ own: humans[a], other: humans[b] }).some((pair) => later.has(pair))) continue;
      (known ? similar : namesakes).push({ a, b, value });
    }
  }
  const asked = new Set<number>();
  const questions: SamePerson[] = [];
  for (const [pairs, byName] of [[similar.sort((x, y) => y.value - x.value), false], [namesakes, true]] as const) {
    for (const { a, b } of pairs) {
      if (asked.has(a) || asked.has(b)) continue;
      asked.add(a).add(b);
      questions.push({ own: humans[a], other: humans[b], byName });
    }
  }

  // Naming a face here must not give it to somebody else who already has that name.
  const taken = new Set(names.map(nameKey));
  const candidates = others.filter((index) => middles[index].length > 0 && !resembling.has(index) &&
    humans[index].albumIds.length < mostAlbums && !taken.has(nameKey(mainPerson(humans[index]).name)));
  const suggestions = new Map<string, Human>();
  for (const { faces } of candidates.length ? photos.get(albumId) ?? [] : []) {
    const pairs = faces.flatMap(({ id, area, personId, data, rejected }) => {
      if (personId || !area || suggested.has(id)) return [];
      const unit = unitOf(data);
      return candidates.filter((index) => !humans[index].people.some((person) => rejected.includes(person.id)))
        .map((index) => ({ face: id, index, value: middles[index].similarityTo(unit) }))
        .filter(({ value }) => value >= acrossLimit);
    });
    const present = new Set<number>();
    for (const { face, index } of pairs.sort((a, b) => b.value - a.value)) {
      if (suggestions.has(face) || present.has(index)) continue;
      suggestions.set(face, humans[index]);
      present.add(index);
    }
  }
  return { questions, suggestions };
}