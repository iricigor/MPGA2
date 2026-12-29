import { formatDate, photoDate } from "./photo-dates.ts";
import { nameKey } from "./faces.ts";
import type { PersonName } from "./faces.ts";
import type { Album, FavoritePhoto, Photo, Uploader } from "./store.ts";

/** What can be asked for, under the names used by the address of the page and by the gallery service. */
const fields = {
  q: (value: string) => value.slice(0, 200),
  album: (value: string) => /^[\w-]{1,100}$/.test(value) ? value : "",
  from: (value: string) => dayOrNothing(value),
  to: (value: string) => dayOrNothing(value),
  uploader: (value: string) => /^[\w-]{1,100}$/.test(value) ? value : "",
  person: (value: string) => /^[\w-]{1,100}$/.test(value) ? value : "",
  tag: (value: string) => value.slice(0, 50),
  camera: (value: string) => value.slice(0, 1024),
  location: (value: string) => value === "1" ? value : "",
  favorite: (value: string) => value === "1" ? value : "",
};

export type SearchField = keyof typeof fields;
/** Every value is empty when it is not used; "location" and "favorite" are "1" when they are. */
export type SearchQuery = Readonly<Record<SearchField, string>>;

const names = Object.keys(fields) as SearchField[];

function dayOrNothing(value: string): string {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "");
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : "";
}

/** Keeps what can be searched for. Text typed by hand, in the address too, can contain anything. */
function clean(read: (field: SearchField) => string | null | undefined): SearchQuery {
  const query = Object.fromEntries(names.map((name) => [name, fields[name]((read(name) ?? "").trim())])) as Record<SearchField, string>;
  return query.from && query.to && query.from > query.to ? { ...query, from: query.to, to: query.from } : query;
}

export const searchQuery = (values: Partial<SearchQuery> = {}): SearchQuery => clean((name) => values[name]);

export const searchPath = "/search";

/** The query in the part of an address after the path. */
export function parseSearch(search: string): SearchQuery {
  const params = new URLSearchParams(search);
  return clean((name) => params.get(name));
}

export const searchParams = (query: SearchQuery): URLSearchParams =>
  new URLSearchParams(names.filter((name) => query[name]).map((name) => [name, query[name]]));

export function searchAddress(query: SearchQuery): string {
  const params = searchParams(query).toString();
  return searchPath + (params && `?${params}`);
}

export const isEmptyQuery = (query: SearchQuery): boolean => names.every((name) => !query[name]);

/** The album-local part of a person offered by the search filter. */
export interface AlbumPersonPart extends PersonName {
  readonly albumId: string;
  readonly photoCount?: number;
}

/** Somebody in the photos, grouped across albums only when the same human is connected. */
export interface AlbumPerson extends AlbumPersonPart {
  readonly groupId?: string;
  readonly people?: readonly AlbumPersonPart[];
}

/** What the filters can be set to. */
export interface SearchChoices {
  readonly tags: readonly string[];
  readonly cameras: readonly string[];
  readonly uploaders: readonly Uploader[];
  readonly people: readonly AlbumPerson[];
}

export interface SearchResults {
  readonly photos: readonly FavoritePhoto[];
  /** How many of the person's photos were looked at so far. */
  readonly checked: number;
  readonly isComplete: boolean;
}

export const noResults: SearchResults = { photos: [], checked: 0, isComplete: false };

const letters: Record<string, string> = { đ: "d", ð: "d", ł: "l", ø: "o", ħ: "h", ı: "i", ß: "ss", æ: "ae", œ: "oe", þ: "th" };

/** Texts that differ only in letter case or accents become the same. The gallery service has the same rule. */
export const fold = (value: string): string => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[đðłøħıßæœþ]/g, (letter) => letters[letter]);

const wordsOf = (text: string): string[] => fold(text).split(/\s+/).filter(Boolean);

export interface SearchNames {
  readonly album: (id: string) => string | undefined;
  readonly uploader: (id: string) => string | undefined;
  readonly person: (id: string) => string | undefined;
}

/** Tells who is in a photo. `searchId` is shared by connected people in memory-backed stores. */
export type SearchPerson = PersonName & { readonly searchId?: string };
export type PeopleIn = (photoId: string) => readonly SearchPerson[];

interface Filter {
  readonly fields: readonly SearchField[];
  readonly label: (query: SearchQuery, names: SearchNames) => string;
  /** The test for the photos of one album. The album itself is chosen before its photos are looked at. */
  readonly test: (query: SearchQuery, album: Album, peopleIn: PeopleIn) => (photo: Photo) => boolean;
}

/** The filters in the order of their labels. The search text is not one of them. */
const filters: readonly Filter[] = [
  {
    fields: ["album"],
    label: ({ album }, { album: title }) => `Album: ${title(album) ?? "not found"}`,
    test: ({ album }, { id }) => () => id === album,
  },
  {
    fields: ["from", "to"],
    label: ({ from, to }) => from && from === to ? formatDate(from)
      : from && to ? `From ${formatDate(from)} to ${formatDate(to)}` : from ? `From ${formatDate(from)}` : `Until ${formatDate(to)}`,
    test: ({ from, to }, album) => (photo) => {
      // A photo known only by its month or year is found when that touches the period.
      const value = photoDate(photo, album)?.value.slice(0, 10) ?? "";
      return value !== "" && value >= from.slice(0, value.length) && value <= (to || "9999-12-31").slice(0, value.length);
    },
  },
  {
    fields: ["uploader"],
    label: ({ uploader }, { uploader: name }) => `Added by ${name(uploader) ?? "one person"}`,
    test: ({ uploader }) => (photo) => photo.uploader?.id === uploader,
  },
  {
    fields: ["person"],
    label: ({ person }, { person: nameOf }) => {
      const name = nameOf(person);
      return name === undefined ? "One person" : `Person: ${name}`;
    },
    test: ({ person }, _, peopleIn) => ({ id }) =>
      peopleIn(id).some((candidate) => candidate.id === person || candidate.searchId === person),
  },
  {
    fields: ["tag"],
    label: ({ tag }) => `Tag: ${tag}`,
    test: ({ tag }) => ({ tags = [] }) => tags.some((candidate) => fold(candidate) === fold(tag)),
  },
  {
    fields: ["camera"],
    label: ({ camera }) => `Camera: ${camera}`,
    test: ({ camera }) => (photo) => fold(photo.camera ?? "") === fold(camera),
  },
  { fields: ["location"], label: () => "Has a location", test: () => ({ location }) => location !== undefined },
  { fields: ["favorite"], label: () => "My favorites", test: () => ({ favorite }) => favorite === true },
];

const without = (query: SearchQuery, fields: readonly SearchField[]): SearchQuery =>
  ({ ...query, ...Object.fromEntries(fields.map((name) => [name, ""])) });

const usedFilters = (query: SearchQuery) => filters.filter(({ fields }) => fields.some((name) => query[name]));

/** The filters in use, each with the query that remains when it is removed. */
export const activeFilters = (query: SearchQuery, names: SearchNames): { label: string; rest: SearchQuery }[] =>
  usedFilters(query).map(({ fields, label }) => ({ label: label(query, names), rest: without(query, fields) }));

export const withoutFilters = (query: SearchQuery): SearchQuery => searchQuery({ q: query.q });

/** Finds the photos of one album that pass everything in the query. */
export function matchingPhotos(query: SearchQuery, album: Album, peopleIn: PeopleIn = () => []): Photo[] {
  const words = wordsOf(query.q);
  const title = fold(album.title);
  const tests = usedFilters(query).map(({ test }) => test(query, album, peopleIn));
  return album.photos.filter((photo) => {
    const content = fold([photo.name, photo.caption ?? "", photo.camera ?? "", ...photo.tags ?? []].join("\n"));
    return words.every((word) => title.includes(word) || content.includes(word)) && tests.every((test) => test(photo));
  });
}

/** The person's own albums that the text describes. Filters are about photos, so they find no albums. */
export function matchingAlbums(albums: readonly Album[], query: SearchQuery, dateLabel: (album: Album) => string): Album[] {
  const words = wordsOf(query.q);
  if (!words.length || usedFilters(query).length) return [];
  return albums.filter((album) => {
    const content = fold([album.title, album.location, album.description, dateLabel(album)].join("\n"));
    return album.role !== null && words.every((word) => content.includes(word));
  }).sort((a, b) => a.title.localeCompare(b.title));
}

function unique<T>(items: readonly T[], keyOf: (item: T) => string, textOf: (item: T) => string): T[] {
  const known = new Map<string, T>();
  for (const item of items) if (!known.has(keyOf(item))) known.set(keyOf(item), item);
  return [...known.values()].sort((a, b) => textOf(a).localeCompare(textOf(b)));
}

const same = (text: string) => text;

function joinPeople(items: readonly AlbumPerson[]): AlbumPerson[] {
  const known = new Map<string, { people: Map<string, AlbumPersonPart>; fallback: AlbumPerson }>();
  for (const item of items) {
    const group = known.get(item.id) ?? { people: new Map(), fallback: item };
    const parts = item.people ?? [{ id: item.id, name: item.name, albumId: item.albumId, photoCount: 1 }];
    for (const part of parts) {
      const before = group.people.get(part.id);
      group.people.set(part.id, {
        ...part, photoCount: (before?.photoCount ?? 0) + (part.photoCount ?? 1),
      });
    }
    known.set(item.id, group);
  }
  return [...known].map(([id, { people, fallback }]) => {
    const parts = [...people.values()];
    if (parts.length === 1 && !fallback.people) return fallback;
    const names = new Map<string, { name: string; count: number }>();
    for (const { name, photoCount = 0 } of parts) {
      const key = nameKey(name);
      const found = names.get(key);
      if (found) found.count += photoCount;
      else names.set(key, { name, count: photoCount });
    }
    const own = people.get(id);
    const name = own?.name ?? [...names.values()].sort((a, b) => b.count - a.count)[0].name;
    const albumId = own?.albumId ??
      [...parts].sort((a, b) => (b.photoCount ?? 0) - (a.photoCount ?? 0))[0].albumId;
    return { id, name, albumId, ...(fallback.groupId && { groupId: fallback.groupId }), people: parts };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export const joinChoices = (...parts: readonly SearchChoices[]): SearchChoices => ({
  tags: unique(parts.flatMap(({ tags }) => tags), fold, same),
  cameras: unique(parts.flatMap(({ cameras }) => cameras), fold, same),
  uploaders: unique(parts.flatMap(({ uploaders }) => uploaders), ({ id }) => id, ({ name }) => name),
  people: joinPeople(parts.flatMap(({ people }) => people)),
});

export const choicesOf = (albums: readonly Album[], peopleIn: PeopleIn = () => []): SearchChoices => {
  const acrossAlbums = new Set(albums.map(({ id }) => id)).size > 1;
  return joinChoices(...albums.flatMap(({ id: albumId, photos }) => photos.map(({ id, tags = [], camera, uploader }) => ({
    tags, cameras: camera ? [camera] : [], uploaders: uploader ? [uploader] : [],
    people: peopleIn(id).map(({ id: personId, name, searchId }) => {
      const choiceId = acrossAlbums && searchId ? searchId : personId;
      return {
        id: choiceId, name, albumId,
        ...(choiceId !== personId && { people: [{ id: personId, name, albumId, photoCount: 1 }] }),
      };
    }),
  }))));
};
