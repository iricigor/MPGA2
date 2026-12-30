import { choicesOf, joinChoices, matchingPhotos, noResults, searchParams } from "./search.ts";
import type { AlbumPerson, AlbumPersonPart, PeopleIn, SearchChoices, SearchQuery, SearchResults } from "./search.ts";
import type { Album, FavoritePhoto, Photo, Uploader } from "./store.ts";

/** The text to guess for, in one album or in every album when that is empty. */
export type GuessQuery = Pick<SearchQuery, "q" | "album">;

/** How well a photo matches the text. */
export type Match = "strong" | "possible" | "weak";

/** The match is absent when the gallery service does not tell it yet. */
export interface GuessedPhoto extends FavoritePhoto {
  readonly match?: Match;
}

/** Photos that may show what somebody typed, best first. Weak matches come after all others. */
export interface PhotoGuesses extends GuessQuery {
  readonly photos: readonly GuessedPhoto[];
  /** How well the first photo that is not here yet matches. */
  readonly nextMatch?: Match;
  /** How many photos cannot be found this way yet. */
  readonly waiting: number;
  readonly isComplete: boolean;
  /** How a text with AND, OR or NOT was understood, for example "(child or dog), without cat". */
  readonly understood?: string;
}

/** The part of a gallery store that finds photos in all albums of the signed-in person. */
export interface PhotoSearch {
  /** Whether the service can search; always true when absent. */
  hasSearch?(): boolean;
  /** What the latest search found so far. */
  found(): SearchResults;
  /** Starts a search, or continues the latest one when there is no query. Each call looks at a part of the photos. */
  search(query?: SearchQuery): void | Promise<void>;
  /** What the filters can be set to in one album, or in every album when empty; more complete each time. */
  searchChoices(albumId: string): Iterable<SearchChoices> | AsyncIterable<SearchChoices>;
  /** What the latest `guess` found so far; undefined until it has an answer. */
  guesses?(): PhotoGuesses | undefined;
  /** Looks for photos by what is in them, or for more of them when there is no query. Absent when the store cannot. */
  guess?(query?: GuessQuery): Promise<void>;
}

/** Searches the albums of a store that holds everything in memory. */
export function createMemorySearch(albums: () => readonly Album[], peopleIn?: PeopleIn): PhotoSearch {
  let latest: { query: SearchQuery; ids: ReadonlySet<string>; checked: number } | undefined;
  const chosen = (id: string) => albums().filter((album) => !id || album.id === id);

  return {
    found() {
      if (!latest) return noResults;
      const { query, ids, checked } = latest;
      // Read again each time, so that later changes of a photo show in the results.
      const photos = albums().flatMap(({ id, title, photos }) => photos
        .filter((photo) => ids.has(photo.id) && (photo.favorite || !query.favorite))
        .map((photo) => ({ ...photo, albumId: id, albumTitle: title })));
      return { photos, checked, isComplete: true };
    },
    search(query) {
      if (!query) return;
      const searched = chosen(query.album);
      const selected = query.person ? albums().flatMap(({ photos }) =>
        photos.flatMap(({ id }) => peopleIn?.(id) ?? [])).find(({ id }) => id === query.person) : undefined;
      const wanted = selected?.searchId ? { ...query, person: selected.searchId } : query;
      latest = {
        query, checked: searched.reduce((sum, { photos }) => sum + photos.length, 0),
        ids: new Set(searched.flatMap((album) => matchingPhotos(wanted, album, peopleIn)).map(({ id }) => id)),
      };
    },
    searchChoices: (albumId) => {
      const known = choicesOf(chosen(albumId), peopleIn);
      if (!albumId) return [known];
      const groups = choicesOf(albums(), peopleIn).people;
      return [{
        ...known,
        people: known.people.map((person) => {
          const connected = groups.find((group) => group.people?.some(({ id }) => id === person.id));
          return connected?.people
            ? { ...person, groupId: connected.id, people: connected.people }
            : person;
        }),
      }];
    },
  };
}

interface Service {
  readonly request: (path: string, timeout?: number) => Promise<unknown>;
  readonly photoFrom: (value: unknown) => FavoritePhoto;
  readonly personFrom: (value: unknown) => Uploader | undefined;
}

interface Search {
  readonly query: SearchQuery;
  results: SearchResults;
  cursor: string | null;
  running?: Promise<void>;
}

interface Guess {
  readonly query: GuessQuery;
  found?: PhotoGuesses;
  cursor: string | null;
  running?: Promise<void>;
}

/** After a quiet period, the service first has to start and load what it needs. */
const guessTimeout = 60_000;

const invalid = (): never => { throw new Error("The gallery API returned an invalid response."); };
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item: unknown) => typeof item === "string") : invalid();

const matchFrom = (value: unknown): Match | undefined =>
  value === "strong" || value === "possible" || value === "weak" ? value : undefined;

function taggedPeople(value: unknown): AlbumPerson[] {
  // A gallery service that does not know people yet leaves them out.
  if (value === undefined) return [];
  if (!Array.isArray(value)) return invalid();
  return value.flatMap((item: Partial<Record<keyof AlbumPerson, unknown>> | null) => {
    const { id, name, albumId, groupId, people } = item ?? {};
    if (typeof id !== "string" || typeof name !== "string" || typeof albumId !== "string") return [];
    const aliases = Array.isArray(people) ? people.flatMap((part: Partial<Record<keyof AlbumPersonPart, unknown>> | null) => {
      const { id: partId, name: partName, albumId: partAlbum, photoCount } = part ?? {};
      return typeof partId === "string" && typeof partName === "string" && typeof partAlbum === "string"
        ? [{ id: partId, name: partName, albumId: partAlbum, ...(typeof photoCount === "number" && { photoCount }) }]
        : [];
    }) : [];
    return [{
      id, name, albumId,
      ...(typeof groupId === "string" && { groupId }),
      ...(aliases.length && { people: aliases }),
    }];
  });
}

/** Lets the gallery service search, which answers in steps so that no request takes long. */
export function createApiSearch({ request, photoFrom, personFrom }: Service) {
  let latest: Search | undefined;
  let latestGuess: Guess | undefined;

  async function step(params: URLSearchParams, cursor: string | null, path = "/search", timeout?: number):
    Promise<Record<string, unknown> & { cursor: string | null }> {
    if (cursor) params.set("cursor", cursor);
    const value = await request(`${path}?${params}`, timeout);
    if (typeof value !== "object" || value === null || !("cursor" in value)) return invalid();
    if (value.cursor !== null && (typeof value.cursor !== "string" || value.cursor === cursor)) return invalid();
    return { ...value, cursor: value.cursor };
  }

  async function continueWith(search: Search): Promise<void> {
    const params = searchParams(search.query);
    params.set("zone", Intl.DateTimeFormat().resolvedOptions().timeZone);
    const { items, checked, cursor } = await step(params, search.cursor);
    if (!Array.isArray(items) || typeof checked !== "number") return invalid();
    // An album that moved in the order of the search meanwhile can come twice.
    const known = new Set(search.results.photos.map(({ id }) => id));
    search.results = {
      photos: [...search.results.photos, ...items.map(photoFrom).filter(({ id }) => !known.has(id))],
      checked: search.results.checked + checked, isComplete: cursor === null,
    };
    search.cursor = cursor;
  }

  async function continueGuess(guess: Guess): Promise<void> {
    const { q, album } = guess.query;
    const params = new URLSearchParams({ q, ...(album && { album }) });
    const { items, waiting, cursor, understood, nextMatch } = await step(params, guess.cursor, "/photo-search", guessTimeout);
    if (!Array.isArray(items) || typeof waiting !== "number") return invalid();
    const before = guess.found?.photos ?? [];
    // The order can change between two answers.
    const known = new Set(before.map(({ id }) => id));
    const photos = items.map((item: { match?: unknown }): GuessedPhoto => ({ ...photoFrom(item), match: matchFrom(item.match) }));
    guess.found = {
      q, album, photos: [...before, ...photos.filter(({ id }) => !known.has(id))], nextMatch: matchFrom(nextMatch),
      waiting, isComplete: cursor === null, ...(typeof understood === "string" && { understood }),
    };
    guess.cursor = cursor;
  }

  function change(update: <T extends FavoritePhoto>(photos: readonly T[]) => readonly T[]): void {
    if (latest) latest.results = { ...latest.results, photos: update(latest.results.photos) };
    if (latestGuess?.found) latestGuess.found = { ...latestGuess.found, photos: update(latestGuess.found.photos) };
  }

  return {
    found(): SearchResults {
      if (!latest) return noResults;
      const { query, results } = latest;
      return query.favorite ? { ...results, photos: results.photos.filter(({ favorite }) => favorite) } : results;
    },
    /** A failed step keeps what was found, and the next call repeats it. */
    async search(query?: SearchQuery): Promise<void> {
      if (query) latest = { query, results: noResults, cursor: null };
      const search = latest;
      if (!search || search.results.isComplete) return;
      search.running ??= continueWith(search).finally(() => { search.running = undefined; });
      await search.running;
    },
    guesses: (): PhotoGuesses | undefined => latestGuess?.found,
    /** A failed call keeps what was found, and the next call repeats it. */
    async guess(query?: GuessQuery): Promise<void> {
      if (query) latestGuess = { query, cursor: null };
      const guess = latestGuess;
      if (!guess || guess.found?.isComplete) return;
      guess.running ??= continueGuess(guess).finally(() => { guess.running = undefined; });
      await guess.running;
    },
    async *searchChoices(albumId: string): AsyncGenerator<SearchChoices> {
      let known: SearchChoices = joinChoices();
      let cursor: string | null = null;
      do {
        const value = await step(new URLSearchParams({ choices: "1", ...(albumId && { album: albumId }) }), cursor);
        if (!Array.isArray(value.uploaders)) return invalid();
        known = joinChoices(known, {
          tags: texts(value.tags), cameras: texts(value.cameras),
          uploaders: value.uploaders.flatMap((person: unknown) => personFrom(person) ?? []),
          people: taggedPeople(value.people),
        });
        yield known;
        cursor = value.cursor;
      } while (cursor);
    },
    /** Takes over what changed in a photo after it was found. */
    changePhoto: (albumId: string, photoId: string, changes: Partial<Photo>): void => change((photos) =>
      photos.map((photo) => photo.albumId === albumId && photo.id === photoId ? { ...photo, ...changes } : photo)),
    /** Forgets one photo, or every photo of an album. */
    forget: (albumId: string, photoId?: string): void => change((photos) =>
      photos.filter((photo) => photo.albumId !== albumId || (photoId !== undefined && photo.id !== photoId))),
    clear(): void {
      latest = undefined;
      latestGuess = undefined;
    },
  };
}
