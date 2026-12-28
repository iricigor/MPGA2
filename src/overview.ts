import { localDay, photoDate } from "./photo-dates.ts";
import type { Album, FavoritePhoto, MediaLink, Photo } from "./store.ts";

/** Latitude and longitude in degrees. */
export type Coordinates = readonly [latitude: number, longitude: number];

/** What the map, the calendar and "On this day" need to know about a photo. */
export interface OverviewPhoto {
  readonly id: string;
  readonly albumId: string;
  readonly albumTitle: string;
  /** yyyy, yyyy-mm or yyyy-mm-dd, as precise as it is known. */
  readonly date: string;
  readonly location?: Coordinates;
  readonly media?: MediaLink;
  readonly url: string;
}

/** The location in the details of a photo, or nothing when it is not a place on earth. */
export function coordinatesFrom(text: unknown): Coordinates | undefined {
  const match = typeof text === "string" ? /^(-?\d{1,2}(?:\.\d+)?), (-?\d{1,3}(?:\.\d+)?)$/.exec(text) : null;
  if (!match) return undefined;
  const [latitude, longitude] = [Number(match[1]), Number(match[2])];
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? [latitude, longitude] : undefined;
}

/** What is known about the photos of an album that is already loaded. */
export const overviewOf = (album: Album): OverviewPhoto[] => album.photos.map((photo) => ({
  id: photo.id, albumId: album.id, albumTitle: album.title, date: photoDate(photo, album)?.value.slice(0, 10) ?? "",
  location: photo.location, media: photo.media, url: photo.url,
}));

// Addresses

export const mapPath = "/map";
export const calendarPath = "/calendar";

export interface MapQuery {
  /** Empty for all albums. */
  readonly albumId: string;
  /** The opened photos: a group of the map, `unplaced`, or empty for the map itself. */
  readonly group: string;
}

export interface CalendarQuery {
  readonly albumId: string;
  /** yyyy-mm, or empty for the latest month with photos. */
  readonly month: string;
  /** The opened photos: those with exactly this date, which can be a month or year. Empty for the calendar itself. */
  readonly date: string;
}

/** The photos without a location, as a group of the map. */
export const unplaced = "none";

const identifier = /^[\w-]{1,100}$/;
const groupPattern = /^(?:none|(?:\d|1[0-4])-[\w-]{1,100})$/;
const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/;

function isDate(value: string): boolean {
  if (value.length <= 7) return /^\d{4}$/.test(value) || monthPattern.test(value);
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const valid = (value: string | null, test: (value: string) => boolean): string => value && test(value) ? value : "";

/** Leaves out everything that is not a known parameter with a usable value. */
export function parseMap(search: string): MapQuery {
  const params = new URLSearchParams(search);
  return {
    albumId: valid(params.get("album"), (value) => identifier.test(value)),
    group: valid(params.get("photos"), (value) => groupPattern.test(value)),
  };
}

export function parseCalendar(search: string): CalendarQuery {
  const params = new URLSearchParams(search);
  return {
    albumId: valid(params.get("album"), (value) => identifier.test(value)),
    month: valid(params.get("month"), (value) => monthPattern.test(value)),
    date: valid(params.get("date"), isDate),
  };
}

function address(path: string, params: Record<string, string>): string {
  const used = new URLSearchParams(Object.entries(params).filter(([, value]) => value)).toString();
  return used ? `${path}?${used}` : path;
}

export const mapAddress = ({ albumId, group }: MapQuery): string => address(mapPath, { album: albumId, photos: group });
export const calendarAddress = ({ albumId, month, date }: CalendarQuery): string =>
  address(calendarPath, { album: albumId, month, date });

// Places

/** Close enough to recognize a neighborhood; closer tiles would tell the map service more than is needed. */
export const closestZoom = 14;
/** At this zoom a group covers about a town, which is how the list names places. */
export const placeZoom = 10;
/** Groups are at least this far apart, in pixels of the map. */
const groupDistance = 64;

export interface PlaceGroup {
  /** The same for the same photos, so that it can be part of an address. */
  readonly key: string;
  /** Where its latest photo was taken. */
  readonly location: Coordinates;
  /** Latest first. */
  readonly photos: readonly OverviewPhoto[];
}

/** The position on a square map of the world, in pixels from its top left corner. */
export function project([latitude, longitude]: Coordinates, zoom: number): readonly [x: number, y: number] {
  const size = 256 * 2 ** zoom;
  const sine = Math.sin(Math.max(-85.05, Math.min(85.05, latitude)) * Math.PI / 180);
  return [(longitude / 360 + 0.5) * size, (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * size];
}

export const latestFirst = (photos: readonly OverviewPhoto[]): OverviewPhoto[] =>
  [...photos].sort((a, b) => a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? 1 : -1);

/** Groups the photos that would overlap at this zoom around the latest one of them. */
export function groupPlaces(photos: readonly OverviewPhoto[], zoom: number): PlaceGroup[] {
  const groups: (PlaceGroup & { readonly photos: OverviewPhoto[] })[] = [];
  const cells = new Map<string, { x: number; y: number; group: (typeof groups)[number] }[]>();
  for (const photo of latestFirst(photos)) {
    if (!photo.location) continue;
    const [x, y] = project(photo.location, zoom);
    const [column, row] = [Math.floor(x / groupDistance), Math.floor(y / groupDistance)];
    let nearest: { distance: number; group: (typeof groups)[number] } | undefined;
    for (let near = 0; near < 9; near++) {
      for (const other of cells.get(`${column - 1 + near % 3} ${row - 1 + Math.floor(near / 3)}`) ?? []) {
        const distance = Math.hypot(other.x - x, other.y - y);
        if (distance < groupDistance && (!nearest || distance < nearest.distance)) nearest = { distance, group: other.group };
      }
    }
    if (nearest) {
      nearest.group.photos.push(photo);
      continue;
    }
    const group = { key: `${zoom}-${photo.id}`, location: photo.location, photos: [photo] };
    groups.push(group);
    const cell = `${column} ${row}`;
    cells.set(cell, [...cells.get(cell) ?? [], { x, y, group }]);
  }
  return groups;
}

/** The photos of an opened group, also when a newer photo joined it since its address was made. */
export function photosOfGroup(photos: readonly OverviewPhoto[], key: string): readonly OverviewPhoto[] {
  if (key === unplaced) return photos.filter(({ location }) => !location);
  const [, zoom, id] = /^(\d+)-(.+)$/.exec(key) ?? [];
  return groupPlaces(photos, Number(zoom)).find((group) => group.photos.some((photo) => photo.id === id))?.photos ?? [];
}

/** Rounded, because a group is not one exact place. */
export const placeLabel = ([latitude, longitude]: Coordinates): string =>
  `${Math.abs(latitude).toFixed(2)}° ${latitude < 0 ? "S" : "N"}, ${Math.abs(longitude).toFixed(2)}° ${longitude < 0 ? "W" : "E"}`;

// Calendar

export interface CalendarMonth {
  /** The photos of each day, by yyyy-mm-dd. */
  readonly days: ReadonlyMap<string, readonly OverviewPhoto[]>;
  /** Photos of this month whose day nobody knows. */
  readonly withoutDay: readonly OverviewPhoto[];
  /** Photos of this year whose month nobody knows. */
  readonly withoutMonth: readonly OverviewPhoto[];
}

export function calendarMonth(photos: readonly OverviewPhoto[], month: string): CalendarMonth {
  const days = new Map<string, OverviewPhoto[]>();
  const withoutDay: OverviewPhoto[] = [];
  const withoutMonth: OverviewPhoto[] = [];
  for (const photo of photos) {
    if (photo.date === month) withoutDay.push(photo);
    else if (photo.date === month.slice(0, 4)) withoutMonth.push(photo);
    else if (photo.date.startsWith(month)) {
      const day = days.get(photo.date);
      if (day) day.push(photo);
      else days.set(photo.date, [photo]);
    }
  }
  return { days, withoutDay, withoutMonth };
}

/** The months to go through, oldest first. A year without any known month is shown at its January. */
export function calendarMonths(photos: readonly OverviewPhoto[]): string[] {
  const months = new Set(photos.flatMap(({ date }) => date.length >= 7 ? [date.slice(0, 7)] : []));
  const years = new Set([...months].map((month) => month.slice(0, 4)));
  for (const { date } of photos) if (date.length === 4 && !years.has(date)) months.add(`${date}-01`);
  return [...months].sort();
}

/** The month to show for a date of any precision. */
export function monthFor(date: string, months: readonly string[]): string {
  return date.length >= 7 ? date.slice(0, 7) : months.filter((month) => month.startsWith(date)).pop() ?? `${date}-01`;
}

/** The days of a month in weeks of seven, with empty text around them. `firstDay` is 1 for Monday to 7 for Sunday. */
export function weeksOf(month: string, firstDay: number): string[][] {
  const first = new Date(`${month}-01T12:00:00Z`);
  const before = (first.getUTCDay() - firstDay % 7 + 7) % 7;
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const days: string[] = Array.from({ length: before }, () => "");
  for (let day = 1; day <= last.getUTCDate(); day++) days.push(`${month}-${String(day).padStart(2, "0")}`);
  while (days.length % 7) days.push("");
  return Array.from({ length: days.length / 7 }, (_, week) => days.slice(week * 7, week * 7 + 7));
}

// On this day

const isLeapYear = (year: number): boolean => new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;

/** Whether a date is the same day of an earlier year. A year without 29 February shows those photos on the 28th. */
export function isSameDayBefore(date: string, today: string): boolean {
  if (date.length !== 10 || date.slice(0, 4) >= today.slice(0, 4)) return false;
  const [day, thisDay] = [date.slice(5), today.slice(5)];
  return day === thisDay || (thisDay === "02-28" && day === "02-29" && !isLeapYear(Number(today.slice(0, 4))));
}

/** Today where the person is. */
export const localToday = (): string => localDay(new Date().toISOString());

// Both kinds of stores

export interface PhotoPlace {
  readonly albumId: string;
  readonly photoId: string;
}

/** How many photos can be opened at once. */
export const openedAtOnce = 50;

/** The part of a gallery store that knows when and where the photos of all albums were taken. */
export interface PhotoOverview {
  /** Whether the service can tell; always true when absent. */
  hasOverview?(): boolean;
  /** What is known about the photos of every album of the signed-in person; more complete each time. */
  overview(): Iterable<readonly OverviewPhoto[]> | AsyncIterable<readonly OverviewPhoto[]>;
  /** The photos that were certainly taken on this day of the year in earlier years. */
  onThisDay(today: string): Promise<readonly OverviewPhoto[]>;
  /** The listed photos, at most `openedAtOnce`, with all that a grid and the viewer show; without those that are gone. */
  openPhotos(places: readonly PhotoPlace[]): Promise<readonly FavoritePhoto[]>;
}

/** Finds the listed photos in albums that are already loaded. */
export function photosIn(albums: readonly Album[], places: readonly PhotoPlace[]): FavoritePhoto[] {
  const known = new Map<string, { album: Album; photo: Photo }>();
  for (const album of albums) for (const photo of album.photos) known.set(`${album.id}/${photo.id}`, { album, photo });
  return places.flatMap(({ albumId, photoId }) => {
    const found = known.get(`${albumId}/${photoId}`);
    return found ? [{ ...found.photo, albumId, albumTitle: found.album.title }] : [];
  });
}

export function createMemoryOverview(albums: () => readonly Album[]): PhotoOverview {
  return {
    overview: () => [albums().flatMap(overviewOf)],
    onThisDay: async (today) => albums().flatMap((album) => {
      const certain = new Set(album.photos.filter((photo) =>
        ["assigned", "captured", "album"].includes(photoDate(photo, album)?.source ?? "")).map(({ id }) => id));
      return overviewOf(album).filter(({ id, date }) => certain.has(id) && isSameDayBefore(date, today));
    }),
    openPhotos: async (places) => photosIn(albums(), places),
  };
}

const invalid = (): never => { throw new Error("The gallery API returned an invalid response."); };
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** What was loaded for the start page is shown again for this long. */
const freshFor = 10 * 60_000;

/** Lets the gallery service tell, which answers in steps so that no request takes long. */
export function createApiOverview({ request, photoFrom, media }: {
  request: (path: string, method?: string, input?: unknown) => Promise<unknown>;
  photoFrom: (value: unknown) => FavoritePhoto;
  media: (albumId: string, photoId: string, version: string) => MediaLink;
}) {
  let remembered: { today: string; until: number; photos: Promise<readonly OverviewPhoto[]> } | undefined;

  function photosFrom(value: unknown): OverviewPhoto[] {
    if (!isObject(value) || typeof value.id !== "string" || typeof value.title !== "string" || !Array.isArray(value.photos)) return invalid();
    const [albumId, albumTitle] = [value.id, value.title];
    return value.photos.map((photo: unknown): OverviewPhoto => {
      if (!isObject(photo) || typeof photo.id !== "string" || typeof photo.date !== "string") return invalid();
      const { id, date, location, editVersion } = photo;
      return {
        id, albumId, albumTitle, date, url: "",
        // Only an edited photo tells its version.
        media: media(albumId, id, `${Number.isSafeInteger(editVersion) ? editVersion : 0}`),
        location: Array.isArray(location) ? coordinatesFrom(location.join(", ")) : undefined,
      };
    });
  }

  async function* steps(params: URLSearchParams): AsyncGenerator<readonly OverviewPhoto[]> {
    // An album that moved in the order of the albums meanwhile can come twice.
    const known = new Map<string, OverviewPhoto>();
    let cursor: string | null = null;
    do {
      if (cursor) params.set("cursor", cursor);
      const value: unknown = await request(`/overview?${params}`);
      if (!isObject(value) || !Array.isArray(value.albums)) return invalid();
      const next = value.cursor;
      if (next !== null && (typeof next !== "string" || next === cursor)) return invalid();
      for (const photo of value.albums.flatMap(photosFrom)) known.set(photo.id, photo);
      yield [...known.values()];
      cursor = next;
    } while (cursor);
  }

  async function sameDay(today: string): Promise<readonly OverviewPhoto[]> {
    let found: readonly OverviewPhoto[] = [];
    for await (const photos of steps(new URLSearchParams({ onThisDay: today }))) found = photos;
    return found;
  }

  return {
    overview: () => steps(new URLSearchParams({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone })),
    onThisDay(today: string): Promise<readonly OverviewPhoto[]> {
      if (remembered?.today === today && remembered.until > Date.now()) return remembered.photos;
      const current = { today, until: Date.now() + freshFor, photos: sameDay(today) };
      remembered = current;
      current.photos.catch(() => { if (remembered === current) remembered = undefined; });
      return current.photos;
    },
    async openPhotos(places: readonly PhotoPlace[]): Promise<readonly FavoritePhoto[]> {
      const value = await request("/overview", "POST", { photos: places });
      return isObject(value) && Array.isArray(value.items) ? value.items.map(photoFrom) : invalid();
    },
    /** Something about the photos changed, so the start page has to ask again. */
    forget(): void { remembered = undefined; },
  };
}
