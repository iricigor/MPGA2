import type { ActivityEntry, AlbumActivity } from "./activity.ts";
import type { Place } from "./addresses.ts";
import { AlreadyMember, DescriptionConflict, EditConflict, ValidationError, roles } from "./store.ts";
import type { Album, BinnedPhoto, Deletion, FavoritePhoto, Field, GalleryStore, KnownPhoto, MediaLink, MediaUsage, MoveResult, Photo, Role, StorageCurrency, StoragePricing, Uploader, User } from "./store.ts";
import { editFrom } from "./photo-edit.ts";
import { coordinatesFrom, createApiOverview } from "./overview.ts";
import { createApiSearch } from "./photo-search.ts";
import { formatBytes } from "./photo-properties.ts";
import type { PhotoDates } from "./photo-dates.ts";
import { createPhotoDetails } from "./photo-details.ts";
import { galleryOrigin } from "./api-origin.ts";
import { createFacesApi, faceOptionsFrom } from "./faces-api.ts";
import { albumSearchFrom, createAlbumSearch } from "./album-search.ts";
import { createRecognitionApi, recognitionFrom } from "./recognition/recognition-api.ts";
import type { PhotoComment, PhotoResponses, Reactions, ResponseOptions } from "./responses.ts";
import type { CoverFraming } from "./cover-framing.ts";
import { uploadTimeout } from "./upload-limit.ts";
import { sendFile } from "./upload-request.ts";

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const roleValue = (value: unknown): value is Role => roles.some((role) => role === value);
const fields: Field[] = ["title", "date", "name", "email", "role", "caption", "tags"];

export class GalleryApiError extends Error {
  readonly status: number;
  /** The user is signed in but belongs to no album, so the whole gallery is closed to them. */
  readonly noAccess: boolean;
  /** Tells apart refusals with the same status, where the service does. */
  readonly code: string;
  /** Where a moved photo is now, for members of that album. */
  readonly movedTo?: Place;
  constructor(status: number, message: string, code = "", movedTo?: Place) {
    super(message);
    this.status = status;
    this.code = code;
    this.movedTo = movedTo;
    this.noAccess = status === 403 && code === "no_membership";
  }
}

/** The service itself says so; a 404 without its explanation can also be an outage. */
export const isMissing = (reason: unknown): boolean =>
  reason instanceof GalleryApiError && reason.status === 404 && !reason.message.startsWith("Gallery request failed");
/** Without a JSON explanation, the service itself does not know this operation. */
const isUnknownOperation = (reason: unknown): reason is GalleryApiError =>
  reason instanceof GalleryApiError && [404, 405].includes(reason.status) && reason.message.startsWith("Gallery request failed");

function invalid(): never { throw new Error("The gallery API returned an invalid response."); }
function framingFrom(value: unknown): CoverFraming {
  if (!object(value) || (value.mode !== "manual" && value.mode !== "automatic") ||
      ![value.x, value.y].every((n) => typeof n === "number" && Number.isFinite(n) && n >= -1 && n <= 2) ||
      (value.zoom !== undefined && (typeof value.zoom !== "number" || !Number.isFinite(value.zoom) || value.zoom < 0.25 || value.zoom > 3))) invalid();
  return { x: Number(value.x), y: Number(value.y), mode: value.mode,
    ...(value.zoom !== undefined && { zoom: Number(value.zoom) }) };
}
function string(value: unknown): string { return typeof value === "string" ? value : invalid(); }
function bytes(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
}
/** Newer fields are absent from older services, which must not close the gallery. */
const optional = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;
const pixels = (value: unknown): number | undefined => typeof value === "number" && value > 0 ? value : undefined;
function propertyOf(value: ObjectValue, label: string): unknown {
  return Array.isArray(value.properties)
    ? value.properties.find((row: unknown) => Array.isArray(row) && row[0] === label)?.[1] : undefined;
}
function datesFrom(value: ObjectValue, taken: unknown = propertyOf(value, "Date taken")): PhotoDates {
  return {
    date: optional(value.date), fileDate: optional(value.fileDate), uploadedAt: optional(value.uploadedAt),
    captured: typeof taken === "string" && /^\d{4}-\d{2}-\d{2}/.test(taken) ? taken : undefined,
  };
}
const picture = (value: unknown): string | undefined =>
  typeof value === "string" && value.startsWith("https://") ? value : undefined;
function uploaderFrom(value: unknown): Uploader | undefined {
  if (!object(value)) return undefined;
  const id = optional(value.id);
  const name = optional(value.name);
  return id && name ? { id, name, isSelf: value.isSelf === true, imageUrl: picture(value.imageUrl) } : undefined;
}
/** People of the activity can be nameless, for example when their account is gone. */
function personFrom(value: unknown): Uploader {
  if (!object(value)) invalid();
  return { id: string(value.id), name: string(value.name), isSelf: value.isSelf === true, imageUrl: picture(value.imageUrl) };
}
function albumNameFrom(value: unknown): { id: string; title: string } | null {
  return object(value) ? { id: string(value.id), title: string(value.title) } : null;
}
function placeFrom(value: unknown): Place | undefined {
  return object(value) && typeof value.albumId === "string" && typeof value.photoId === "string"
    ? { albumId: value.albumId, photoId: value.photoId } : undefined;
}
function moveFrom(value: unknown): MoveResult {
  if (!object(value)) invalid();
  const id = string(value.id);
  if (value.status === "moved") return { id, status: "moved" };
  return value.status === "skipped" ? { id, status: "skipped", reason: value.reason === "forbidden" ? "forbidden" : "gone" }
    : { id, status: "failed" };
}
/** Worth another attempt: the service was busy or out of reach. */
export const isTransient = (error: unknown): boolean => error instanceof GalleryApiError
  ? error.status >= 500 || [408, 429].includes(error.status)
  : error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
function activityFrom(value: unknown): ActivityEntry {
  if (!object(value) || Number.isNaN(Date.parse(string(value.at)))) invalid();
  const role = (item: unknown) => roleValue(item) ? item : undefined;
  return {
    id: string(value.id), type: string(value.type), at: string(value.at), actor: personFrom(value.actor),
    person: value.person === undefined ? undefined : personFrom(value.person), count: pixels(value.count),
    photoIds: Array.isArray(value.photoIds) ? value.photoIds.map(string) : undefined,
    role: role(value.role), previousRole: role(value.previousRole), invited: value.invited === true,
    title: optional(value.title), previousTitle: optional(value.previousTitle), date: optional(value.date),
    album: value.album === undefined ? undefined : albumNameFrom(value.album),
  };
}
function descriptionFrom(value: ObjectValue): Pick<Photo, "caption" | "tags" | "descriptionVersion" | "canDescribe"> {
  const { caption, tags, descriptionVersion, canDescribe } = value;
  return typeof caption === "string" && Array.isArray(tags) && typeof descriptionVersion === "number" ? {
    caption, tags: tags.filter((tag: unknown) => typeof tag === "string"), descriptionVersion, canDescribe: canDescribe === true,
  } : {};
}
const tally = (value: unknown): number | undefined => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
function responseOptionsFrom(value: unknown): ResponseOptions | undefined {
  if (!object(value) || !Array.isArray(value.reactions)) return undefined;
  const reactions = value.reactions.filter((reaction: unknown) => typeof reaction === "string" && reaction !== "");
  const commentLength = pixels(value.commentLength);
  return reactions.length && commentLength ? { reactions, commentLength } : undefined;
}
function reactionsFrom(value: unknown): Reactions {
  if (!object(value) || !Array.isArray(value.items)) invalid();
  return {
    mine: optional(value.mine) ?? null,
    items: value.items.map((item: unknown) => {
      if (!object(item)) invalid();
      return { reaction: string(item.reaction), person: uploaderFrom(item.person) };
    }),
  };
}
function commentFrom(value: unknown): PhotoComment {
  if (!object(value)) invalid();
  return {
    id: string(value.id), text: string(value.text), createdAt: string(value.createdAt), editedAt: optional(value.editedAt),
    author: uploaderFrom(value.author), canEdit: value.canEdit === true, canDelete: value.canDelete === true,
  };
}
/** The address of a stored picture, and until when it works. */
interface Link { readonly url: string; readonly expires: number }
function linkFrom(value: unknown): Link | undefined {
  if (!object(value) || typeof value.url !== "string" || !URL.canParse(value.url)) return undefined;
  const url = new URL(value.url);
  const expires = Date.parse(String(value.expiresOn));
  return expires > Date.now() && (url.protocol === "https:" && url.hostname.endsWith(".blob.core.windows.net") ||
    !galleryOrigin && url.origin === "http://127.0.0.1:10000") ? { url: url.href, expires } : undefined;
}
function mediaUsage(value: unknown): MediaUsage {
  if (!object(value)) invalid();
  return {
    original: bytes(value.original), preview: bytes(value.preview),
    thumbnail: bytes(value.thumbnail), total: bytes(value.total),
  };
}

function storagePricing(value: unknown): StoragePricing {
  if (!object(value) || !Array.isArray(value.blobTiers) || !value.blobTiers.length ||
      (value.currency !== "USD" && value.currency !== "EUR" && value.currency !== "CZK") ||
      (value.source !== "live" && value.source !== "estimate")) invalid();
  const rate = (n: unknown): number => typeof n === "number" && Number.isFinite(n) && n > 0 ? n : invalid();
  const blobTiers = value.blobTiers.map((tier: unknown) => {
    if (!object(tier)) invalid();
    return { fromGiB: bytes(tier.fromGiB), perGiBMonth: rate(tier.perGiBMonth) };
  });
  if (blobTiers[0].fromGiB !== 0 ||
      blobTiers.some((tier, i) => i > 0 && tier.fromGiB <= blobTiers[i - 1].fromGiB) ||
      !Number.isFinite(Date.parse(string(value.checkedAt)))) invalid();
  return {
    currency: value.currency, region: string(value.region), source: value.source, checkedAt: string(value.checkedAt),
    ...(value.warning !== undefined && { warning: string(value.warning) }),
    blobTiers, tablePerGiBMonth: rate(value.tablePerGiBMonth),
  };
}

/** `onSent` comes with files only, and wants to know how many of their bytes were sent so far. */
type Fetcher = (url: string, init: RequestInit, onSent?: (bytes: number) => void) => Promise<Response>;

/** Cache only confirmed server responses; never persist tokens or use demo data as fallback. */
export function createApiStore(
  currentUser: User,
  getToken: (options?: { readonly skipCache?: boolean }) => Promise<string | null>,
  fetcher: Fetcher = (url, init, onSent) => onSent ? sendFile(url, init, onSent) : fetch(url, init),
): GalleryStore {
  let albums: Album[] = [];
  let canCreate = false;
  let canViewStorage = false;
  let hasFavorites = false;
  let hasSearch = false;
  let hasOverview = false;
  let hasFeatured = false;
  /** Undefined while it could not be read. */
  let featured: string | null | undefined = null;
  let featuredChanges = 0;
  let favorites: readonly FavoritePhoto[] = [];
  const session = new AbortController();
  const links = new Map<string, Link>();
  // An album load already in flight must not bring a deleted photo back.
  const deletedPhotos = new Set<string>();
  const bins = new Map<string, readonly BinnedPhoto[]>();
  const coverDates = new Map<string, PhotoDates>();
  const activities = new Map<string, AlbumActivity & { cursor: string | null; latest: string }>();

  async function request(
    path: string, method = "GET", input?: unknown, etag?: string, timeout = 15_000, onSent?: (bytes: number) => void,
  ): Promise<unknown> {
    const file = input instanceof File ? input : undefined;
    const send = (token: string | null): Promise<Response> => {
      if (!token) throw new GalleryApiError(401, "Your session ended. Sign in again.");
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (file) {
        headers["Content-Type"] = "application/octet-stream";
        headers["X-Photo-Name"] = encodeURIComponent(file.name);
      } else if (input !== undefined) headers["Content-Type"] = "application/json";
      if (etag) headers["If-Match"] = etag;
      return fetcher(`${galleryOrigin}/api${path}`, {
        method, headers, body: file ?? JSON.stringify(input),
        cache: "no-store", credentials: "omit", redirect: "error",
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(timeout)]),
      }, onSent).finally(() => {
        // The start page must not go on showing what this may have changed.
        if (method !== "GET" && !["/overview", "/featured"].includes(path) && !path.endsWith("/photo-list")) overview.forget();
      });
    };
    let response = await send(await getToken());
    // The token is valid for only a minute, and may have expired on the way.
    if (file && response.status === 401) response = await send(await getToken({ skipCache: true }));
    if (response.status === 204 && method !== "GET") return undefined;
    if (!response.headers.get("content-type")?.includes("application/json")) {
      if (!response.ok) throw new GalleryApiError(response.status, `Gallery request failed (${response.status}).`);
      invalid();
    }
    const value: unknown = await response.json();
    if (!response.ok) {
      const message = object(value) && typeof value.error === "string" ? value.error : "The gallery request failed.";
      if (object(value) && value.code === "already_member") throw new AlreadyMember(message);
      if (object(value) && fields.some((field) => field === value.field)) {
        throw new ValidationError(value.field as Field, message);
      }
      throw new GalleryApiError(response.status, message, object(value) ? optional(value.code) : undefined,
        object(value) ? placeFrom(value.movedTo) : undefined);
    }
    return value;
  }

  async function all(path: string): Promise<{ items: unknown[]; canCreate?: boolean; canViewStorage: boolean; favorites: boolean; search: boolean; overview: boolean; featured: unknown }> {
    const items: unknown[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    let permission: boolean | undefined;
    let storage = false;
    let favorites = false;
    let search = false;
    let overview = false;
    let featured: unknown;
    do {
      const value = await request(`${path}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (!object(value) || !Array.isArray(value.items) ||
          !(value.cursor === null || typeof value.cursor === "string")) invalid();
      items.push(...value.items);
      if (typeof value.canCreate === "boolean") permission = value.canCreate;
      storage = value.canViewStorage === true;
      favorites = value.favorites === true;
      search = value.search === true;
      overview = value.overview === true;
      // Only the first page has it.
      featured ??= value.featured;
      cursor = value.cursor;
      if (cursor && seen.has(cursor)) invalid();
      if (cursor) seen.add(cursor);
    } while (cursor);
    return { items, canCreate: permission, canViewStorage: storage, favorites, search, overview, featured };
  }

  const mediaPath = (albumId: string, photoId: string, variant: string, resource = "photos") =>
    `${path(albumId)}/${resource}/${encodeURIComponent(photoId)}/${variant}`;
  /** Links are kept until they expire. A new version, after an edit, asks for new ones. */
  function media(albumId: string, photoId: string, version: string, resource: "photos" | "bin" = "photos"): MediaLink {
    return async (variant, refresh) => {
      const address = mediaPath(albumId, photoId, variant, resource);
      const key = `${address}#${version}`;
      const usable = () => {
        const link = links.get(key);
        return link && link.expires > Date.now() + 30_000 ? link.url : undefined;
      };
      if (!refresh) {
        // The details of a photo bring the address of its thumbnail along.
        if (!usable() && resource === "photos" && variant === "thumbnail") await photoDetails.arrival(albumId, photoId);
        const url = usable();
        if (url) return url;
      }
      links.delete(key);
      const link = linkFrom(await request(address)) ?? invalid();
      links.set(key, link);
      return link.url;
    };
  }

  function albumFrom(value: unknown): Album {
    if (!object(value) || !(value.role === null || roleValue(value.role))) invalid();
    const id = string(value.id);
    const title = string(value.title);
    if (value.role === null) return { id, title, role: null, description: "", location: "", date: "", photos: [], users: [] };
    if (!Number.isInteger(value.photoCount) || Number(value.photoCount) < 0 ||
        !(value.coverPhotoId === null || typeof value.coverPhotoId === "string")) invalid();
    const coverVersion = tally(value.coverVersion);
    return {
      id, alias: optional(value.alias), title, role: value.role, description: string(value.description), location: string(value.location),
      date: string(value.date), etag: string(value.etag), photoCount: Number(value.photoCount),
      coverPhotoId: value.coverPhotoId, photos: [], users: [],
      coverFraming: value.coverFraming === undefined ? undefined : framingFrom(value.coverFraming),
      cover: value.coverPhotoId ? media(id, value.coverPhotoId, `cover-${coverVersion}`) : undefined, coverVersion,
      createdAt: optional(value.createdAt), binDays: pixels(value.binDays), responses: responseOptionsFrom(value.responses),
      faces: faceOptionsFrom(value.faces), recognition: recognitionFrom(value.recognition),
      photoSearch: albumSearchFrom(value.photoSearch),
      activityDays: pixels(value.activityDays), movePhotos: pixels(value.movePhotos), editPhotos: value.editPhotos === true,
      photoList: pixels(value.photoList),
      newActivity: typeof value.newActivity === "boolean" ? value.newActivity : undefined,
      coverDates: value.coverPhotoId ? coverDates.get(`${id}/${value.coverPhotoId}`) : undefined,
    };
  }

  function photoFrom(albumId: string, value: unknown): Photo {
    if (!object(value)) invalid();
    const id = string(value.id);
    const editVersion = tally(value.editVersion);
    return {
      id, name: string(value.name), url: "", media: media(albumId, id, `${editVersion ?? 0}`), canDelete: value.canDelete === true,
      contentType: typeof value.contentType === "string" ? value.contentType : undefined,
      width: pixels(value.width), height: pixels(value.height), size: pixels(value.size), digest: optional(value.digest), ...datesFrom(value),
      location: coordinatesFrom(propertyOf(value, "Location")),
      edit: editFrom(value.edit), editVersion, shownWidth: pixels(value.shownWidth), shownHeight: pixels(value.shownHeight),
      uploader: uploaderFrom(value.uploader), ...descriptionFrom(value),
      ...(typeof value.favorite === "boolean" && { favorite: value.favorite }),
      reactionCount: tally(value.reactionCount), commentCount: tally(value.commentCount),
      loadProperties: propertiesOf(albumId, id),
    };
  }
  const propertiesOf = (albumId: string, photoId: string) => async () =>
    propertyRows(await request(`${path(albumId)}/photos/${encodeURIComponent(photoId)}`));

  /** A photo of the short list: enough to arrange it, to find it and to show its picture. */
  function shortPhotoFrom(albumId: string, value: unknown): Photo {
    if (!object(value)) invalid();
    const id = string(value.id);
    const editVersion = tally(value.editVersion) ?? 0;
    return {
      id, details: "missing", name: "", url: "", media: media(albumId, id, `${editVersion}`), editVersion,
      width: pixels(value.width), height: pixels(value.height), ...datesFrom(value, value.captured),
      shownWidth: pixels(value.shownWidth), shownHeight: pixels(value.shownHeight),
      location: Array.isArray(value.location) ? coordinatesFrom(value.location.join(", ")) : undefined,
      tags: Array.isArray(value.tags) ? value.tags.filter((tag: unknown) => typeof tag === "string") : [],
      loadProperties: propertiesOf(albumId, id),
    };
  }
  const photoDetails = createPhotoDetails({
    album: (id) => albums.find((album) => album.id === id), replace,
    async request(albumId, photoIds) {
      const result = await request(`${path(albumId)}/photo-list`, "POST", { photoIds });
      if (!object(result) || !Array.isArray(result.items)) invalid();
      return result.items.map((item: unknown) => {
        const photo = photoFrom(albumId, item);
        const link = object(item) ? linkFrom(item.thumbnail) : undefined;
        if (link) links.set(`${mediaPath(albumId, photo.id, "thumbnail")}#${photo.editVersion ?? 0}`, link);
        return photo;
      });
    },
  });

  /** Takes over what changed in a photo, wherever it is shown. */
  function changePhoto(albumId: string, photoId: string, change: Partial<Photo>): void {
    photoDetails.changed(albumId, photoId);
    albums = albums.map((album) => album.id !== albumId ? album
      : { ...album, photos: album.photos.map((photo) => photo.id === photoId ? { ...photo, ...change } : photo) });
    favorites = favorites.map((photo) => photo.albumId === albumId && photo.id === photoId ? { ...photo, ...change } : photo);
    search.changePhoto(albumId, photoId, change);
  }

  const featuredFrom = (value: unknown): string | null | undefined =>
    object(value) && (value.albumId === null || typeof value.albumId === "string") ? value.albumId : undefined;

  function favoriteFrom(value: unknown): FavoritePhoto {
    if (!object(value)) invalid();
    const albumId = string(value.albumId);
    return { ...photoFrom(albumId, value), albumId, albumTitle: string(value.albumTitle) };
  }

  const search = createApiSearch({
    request: (path, timeout) => request(path, "GET", undefined, undefined, timeout), photoFrom: favoriteFrom, personFrom: uploaderFrom,
  });
  const overview = createApiOverview({ request, photoFrom: favoriteFrom, media });

  function binnedFrom(albumId: string, value: unknown): BinnedPhoto {
    if (!object(value)) invalid();
    const { loadProperties, ...photo } = photoFrom(albumId, value);
    return {
      ...photo, media: media(albumId, photo.id, `${photo.editVersion}`, "bin"),
      deletedAt: string(value.deletedAt), deletedBy: string(value.deletedBy), expiresAt: string(value.expiresAt),
    };
  }

  /** Takes over the album returned by a change of its recycle bin. */
  function applyBin(id: string, value: unknown, binned: readonly BinnedPhoto[]): Deletion {
    if (!object(value)) invalid();
    const { photos, users } = requireAlbum(id);
    replace({ ...albumFrom(value.album), photos, users });
    bins.set(id, binned);
    return { cleanupPending: value.cleanupPending === true };
  }

  function userFrom(value: unknown): User {
    if (!object(value) || !roleValue(value.role) || typeof value.isSelf !== "boolean") invalid();
    return {
      id: string(value.id), name: string(value.name), email: string(value.email), role: value.role, isSelf: value.isSelf,
      pending: value.pending === true, addedAt: optional(value.addedAt), etag: string(value.etag),
    };
  }

  function propertyRows(value: unknown): readonly (readonly [string, string])[] {
    if (!object(value) || !Array.isArray(value.properties)) invalid();
    const metadata = value.properties.map((row: unknown): readonly [string, string] => {
      if (!Array.isArray(row) || row.length !== 2) invalid();
      return [string(row[0]), string(row[1])];
    });
    if (![value.size, value.width, value.height].every((item) => typeof item === "number" && Number.isFinite(item) && item >= 0)) invalid();
    return [
      ["File name", string(value.name)], ["Type", string(value.contentType)],
      ["Size", formatBytes(Number(value.size))], ["Dimensions", `${value.width} × ${value.height} pixels`],
      ...metadata,
    ];
  }

  function requireAlbum(id: string): Album {
    const album = albums.find((candidate) => candidate.id === id);
    if (!album) throw new Error("Reload the gallery before trying again.");
    return album;
  }
  function replace(album: Album): void {
    // Responses to changes do not say whether there is new activity.
    albums = albums.map((candidate) => candidate.id === album.id
      ? { ...album, newActivity: album.newActivity ?? (album.role ? candidate.newActivity : undefined) } : candidate);
  }
  const path = (id: string) => `/albums/${encodeURIComponent(id)}`;
  function forgetLinks(prefix: string): void {
    for (const key of links.keys()) if (key.startsWith(`${prefix}/`)) links.delete(key);
  }

  /** After somebody else changed the photo. */
  async function reloadPhoto(albumId: string, photoId: string): Promise<Photo> {
    const latest = photoFrom(albumId, await request(`${path(albumId)}/photos/${encodeURIComponent(photoId)}`));
    changePhoto(albumId, photoId, { ...latest, details: undefined });
    return latest;
  }
  /** Takes over the photo and the album returned by a change of the photo. */
  function applyPhoto(albumId: string, photoId: string, value: unknown): Photo {
    if (!object(value)) invalid();
    const photo = photoFrom(albumId, value.photo);
    const album = albums.find(({ id }) => id === albumId);
    if (album) replace({ ...albumFrom(value.album), photos: album.photos, users: album.users });
    changePhoto(albumId, photoId, { ...photo, details: undefined });
    return photo;
  }

  /** Keeps the counts in the grid in step with what this person sees and changes. */
  function countResponses(albumId: string, photoId: string, counts: (photo: Photo) => Partial<Photo>): void {
    const album = albums.find(({ id }) => id === albumId);
    if (album) replace({ ...album, photos: album.photos.map((photo) => photo.id === photoId ? { ...photo, ...counts(photo) } : photo) });
  }
  const reactionsPath = (albumId: string, photoId: string) => `${path(albumId)}/reactions/${encodeURIComponent(photoId)}`;
  const commentsPath = (albumId: string, photoId: string) => `${path(albumId)}/comments/${encodeURIComponent(photoId)}`;
  async function reactionRequest(albumId: string, photoId: string, method: string, input?: unknown): Promise<Reactions> {
    const reactions = reactionsFrom(await request(reactionsPath(albumId, photoId), method, input));
    if (method !== "GET") photoDetails.changed(albumId, photoId);
    countResponses(albumId, photoId, () => ({ reactionCount: reactions.items.length }));
    return reactions;
  }
  const responses: PhotoResponses = {
    reactions: (albumId, photoId) => reactionRequest(albumId, photoId, "GET"),
    react: (albumId, photoId, reaction) => reaction
      ? reactionRequest(albumId, photoId, "PUT", { reaction }) : reactionRequest(albumId, photoId, "DELETE"),
    async comments(albumId, photoId, cursor) {
      const page = await request(`${commentsPath(albumId, photoId)}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (!object(page) || !Array.isArray(page.items) || !(page.cursor === null || typeof page.cursor === "string")) invalid();
      const items = page.items.map(commentFrom);
      if (!cursor && page.cursor === null) countResponses(albumId, photoId, () => ({ commentCount: items.length }));
      return { items, cursor: page.cursor };
    },
    async addComment(albumId, photoId, text, requestId) {
      const comment = commentFrom(await request(commentsPath(albumId, photoId), "POST", { text, requestId }));
      photoDetails.changed(albumId, photoId);
      countResponses(albumId, photoId, ({ commentCount = 0 }) => ({ commentCount: commentCount + 1 }));
      return comment;
    },
    editComment: async (albumId, photoId, commentId, text) =>
      commentFrom(await request(`${commentsPath(albumId, photoId)}/${encodeURIComponent(commentId)}`, "PATCH", { text })),
    async deleteComment(albumId, photoId, commentId) {
      await request(`${commentsPath(albumId, photoId)}/${encodeURIComponent(commentId)}`, "DELETE");
      photoDetails.changed(albumId, photoId);
      countResponses(albumId, photoId, ({ commentCount = 1 }) => ({ commentCount: Math.max(0, commentCount - 1) }));
    },
  };

  // The answers to changes describe the album without its photos and members.
  const takeAlbum = (albumId: string, value: unknown): void => {
    const known = albums.find(({ id }) => id === albumId);
    if (known) replace({ ...albumFrom(value), photos: known.photos, users: known.users });
  };
  const faces = createFacesApi(request, takeAlbum, reloadPhoto);
  const recognition = createRecognitionApi(request, takeAlbum);

  return {
    persistent: true, currentUser, responses, faces, recognition, photoSearch: createAlbumSearch(request, takeAlbum),
    albums: () => albums,
    album: (id) => albums.find((candidate) => candidate.id === id),
    canCreateAlbum: () => canCreate,
    canViewStorage: () => canViewStorage,
    async storageUsage(currency: StorageCurrency | "none" = "none") {
      // Every stored file is listed for each measurement, so this may outlast an ordinary request.
      const value = await request(`/storage?currency=${currency}`, "GET", undefined, undefined, 120_000);
      if (!object(value) || !Array.isArray(value.albums)) invalid();
      const measuredAt = new Date(string(value.measuredAt));
      if (Number.isNaN(measuredAt.getTime())) invalid();
      const pricing = currency !== "none" && value.pricing !== undefined ? storagePricing(value.pricing) : undefined;
      if (pricing && pricing.currency !== currency) invalid();
      return {
        measuredAt,
        albums: value.albums.map((album: unknown) => {
          if (!object(album)) invalid();
          const photoCount = album.photoCount === undefined ? undefined : tally(album.photoCount) ?? invalid();
          return { id: string(album.id), title: string(album.title), ...mediaUsage(album),
            ...(photoCount !== undefined && { photoCount }) };
        }),
        unassigned: mediaUsage(value.unassigned),
        blobs: mediaUsage(value.blobs),
        tableEstimate: bytes(value.tableEstimate),
        ...(pricing && { pricing }),
      };
    },
    async load() {
      const changes = featuredChanges;
      const before = new Map(albums.map(({ id, etag }) => [id, etag]));
      const result = await all("/albums");
      const loaded = result.items.map(albumFrom);
      if (result.canCreate === undefined) invalid();
      // The list has no photos and members, and it can be older than an album that was opened or changed meanwhile.
      albums = loaded.map((album) => {
        const known = albums.find(({ id }) => id === album.id);
        if (!known || !album.role) return album;
        return known.etag === before.get(album.id) ? { ...album, photos: known.photos, users: known.users } : known;
      });
      canCreate = result.canCreate;
      canViewStorage = result.canViewStorage;
      hasFavorites = result.favorites;
      hasSearch = result.search;
      hasOverview = result.overview;
      hasFeatured = object(result.featured);
      // An answer that was already on its way must not undo a later choice.
      if (changes === featuredChanges) featured = hasFeatured ? featuredFrom(result.featured) : null;
    },
    async resolveAlbumAlias(alias) {
      const value = await request(`/a/${encodeURIComponent(alias)}`);
      if (!object(value)) invalid();
      return string(value.id);
    },
    async loadAlbum(id) {
      const complete = async () => (await all(`${path(id)}/photos`)).items.map((value) => photoFrom(id, value));
      const short = async () => (await all(`${path(id)}/photo-list`)).items.map((value) => shortPhotoFrom(id, value));
      const members = () => all(`${path(id)}/users`);
      // The list of albums already told whether the service has short lists, so nothing has to wait for the album itself.
      const known = albums.find((candidate) => candidate.id === id);
      const early = known?.role && known.photoList ? { photos: short(), users: members() } : undefined;
      // If the album cannot be opened any more, its own answer tells why.
      early?.photos.catch(() => undefined);
      early?.users.catch(() => undefined);
      const album = albumFrom(await request(path(id)));
      if (!album.role) { replace(album); return; }
      const [photos, users] = await Promise.all([
        album.photoList ? (early?.photos ?? short()).catch((error: unknown) => isUnknownOperation(error) ? complete() : Promise.reject(error))
          : complete(),
        early?.users ?? members(),
      ]);
      replace({ ...album, users: users.items.map(userFrom),
        photos: photoDetails.renew(id, photos.filter((photo) => !deletedPhotos.has(`${id}/${photo.id}`))) });
    },
    loadPhotos: async (albumId, photoIds) =>
      (await photoDetails.load(albumId, photoIds)).filter(({ id }) => !deletedPhotos.has(`${albumId}/${id}`)),
    async loadUsers(id) {
      return (await all(`${path(id)}/users`)).items.map(userFrom);
    },
    async createAlbum(details) {
      const album = albumFrom(await request("/albums", "POST", details));
      albums = [...albums, album];
      return album;
    },
    async updateAlbum(id, details) {
      const album = albumFrom(await request(path(id), "PATCH", details, requireAlbum(id).etag));
      const { photos, users } = requireAlbum(id);
      replace({ ...album, photos, users });
    },
    async setCover(id, photoId) {
      const album = albumFrom(await request(`${path(id)}/cover`, "PUT", { photoId }));
      const { photos, users } = requireAlbum(id);
      replace({ ...album, photos, users });
    },
    async loadCoverFraming(id) {
      const value = await request(`${path(id)}/cover-framing`);
      if (!object(value) || !Number.isInteger(value.editVersion) || Number(value.editVersion) < 0) invalid();
      return { photoId: string(value.photoId), editVersion: Number(value.editVersion), etag: string(value.etag),
        framing: framingFrom(value.framing), automatic: framingFrom(value.automatic) };
    },
    async saveCoverFraming(id, basedOn, focus) {
      const album = albumFrom(await request(`${path(id)}/cover-framing`, "PUT",
        { photoId: basedOn.photoId, editVersion: basedOn.editVersion, focus,
          ...(focus === null && { automatic: { x: basedOn.automatic.x, y: basedOn.automatic.y } }) }, basedOn.etag));
      const { photos, users } = requireAlbum(id);
      replace({ ...album, photos, users });
    },
    async setPhotoDate(id, photoIds, date) {
      for (let start = 0; start < photoIds.length; start += 50) {
        const chosen = photoIds.slice(start, start + 50);
        let result: unknown;
        try {
          result = await request(`${path(id)}/photos`, "PATCH", { photoIds: chosen, date });
        } catch (error) {
          if (isUnknownOperation(error)) {
            throw new GalleryApiError(error.status, "This gallery service cannot save photo dates yet. Nothing was changed.");
          }
          throw error;
        }
        if (!object(result) || !Array.isArray(result.items)) invalid();
        const dates = new Map<string, PhotoDates>(result.items.map((item: unknown) => {
          if (!object(item)) invalid();
          return [string(item.id), datesFrom(item)];
        }));
        for (const [photoId, value] of dates) {
          if (coverDates.has(`${id}/${photoId}`)) coverDates.set(`${id}/${photoId}`, value);
          photoDetails.changed(id, photoId);
          search.changePhoto(id, photoId, value);
        }
        const { photos, users } = requireAlbum(id);
        replace({ ...albumFrom(result.album), users, photos: photos.map((photo) => ({ ...photo, ...dates.get(photo.id) })) });
      }
    },
    async describePhoto(id, photoId, { caption, tags }, version) {
      const photoPath = `${path(id)}/photos/${encodeURIComponent(photoId)}`;
      let result: unknown;
      try {
        result = await request(`${photoPath}/description`, "PUT", { caption, tags, version });
      } catch (error) {
        if (!(error instanceof GalleryApiError && error.code === "description_changed")) throw error;
        throw new DescriptionConflict(await reloadPhoto(id, photoId));
      }
      return applyPhoto(id, photoId, result);
    },
    async editPhoto(id, photoId, edit, version) {
      const photoPath = `${path(id)}/photos/${encodeURIComponent(photoId)}`;
      let result: unknown;
      try {
        // The service creates the new pictures before it answers, which takes a while for large photos.
        result = await request(`${photoPath}/edit`, "PUT", { version, edit }, undefined, 120_000);
      } catch (error) {
        if (!(error instanceof GalleryApiError && error.code === "photo_edited")) throw error;
        throw new EditConflict(await reloadPhoto(id, photoId));
      }
      forgetLinks(photoPath);
      return applyPhoto(id, photoId, result);
    },
    async setFavorite(id, photoId, favorite) {
      await request(`${path(id)}/photos/${encodeURIComponent(photoId)}/favorite`, favorite ? "PUT" : "DELETE");
      changePhoto(id, photoId, { favorite });
    },
    favorites: () => favorites.filter(({ favorite }) => favorite),
    hasFavorites: () => hasFavorites,
    hasSearch: () => hasSearch,
    found: search.found,
    search: search.search,
    searchChoices: search.searchChoices,
    guesses: search.guesses,
    guess: search.guess,
    hasOverview: () => hasOverview,
    overview: overview.overview,
    onThisDay: overview.onThisDay,
    openPhotos: overview.openPhotos,
    hasFeatured: () => hasFeatured,
    featuredAlbumId: () => featured,
    async featureAlbum(id) {
      await request("/featured", id ? "PUT" : "DELETE", id ? { albumId: id } : undefined);
      featured = id;
      featuredChanges++;
    },
    async loadFeatured() {
      const changes = featuredChanges;
      const value = await request("/featured");
      const albumId = featuredFrom(value);
      if (albumId === undefined) invalid();
      if (changes === featuredChanges) featured = albumId;
    },
    async loadFavorites() {
      favorites = (await all("/favorites")).items.map(favoriteFrom);
    },
    async loadCoverDates(ids) {
      const waiting = albums.filter((album) => ids.includes(album.id) && album.coverPhotoId && !album.coverDates);
      async function worker() {
        for (let album = waiting.shift(); album; album = waiting.shift()) {
          const key = `${album.id}/${album.coverPhotoId}`;
          try {
            const value = await request(`${path(album.id)}/photos/${encodeURIComponent(album.coverPhotoId!)}`);
            if (object(value)) coverDates.set(key, datesFrom(value));
          } catch {
            // The album keeps its creation date, or none; the next visit asks again.
          }
        }
      }
      await Promise.all(Array.from({ length: 4 }, worker));
      albums = albums.map((album) => ({ ...album, coverDates: coverDates.get(`${album.id}/${album.coverPhotoId}`) }));
    },
    async uploadPhoto(id, file, { batch, index }, onSent) {
      const modified = file.lastModified > 0 ? `&modified=${encodeURIComponent(new Date(file.lastModified).toISOString())}` : "";
      const result = await request(`${path(id)}/photos?batch=${batch}${modified}&index=${index}`, "POST", file,
        undefined, uploadTimeout, onSent);
      if (!object(result) || !string(result.id)) invalid();
    },
    async deletePhoto(id, photoId): Promise<Deletion> {
      const photoPath = `${path(id)}/photos/${encodeURIComponent(photoId)}`;
      const result = await request(photoPath, "DELETE");
      if (!object(result) || typeof result.cleanupPending !== "boolean") invalid();
      const album = albumFrom(result.album);
      deletedPhotos.add(`${id}/${photoId}`);
      favorites = favorites.filter((photo) => photo.id !== photoId);
      search.forget(id, photoId);
      forgetLinks(photoPath);
      const previous = requireAlbum(id);
      replace({ ...album, photos: previous.photos.filter((photo) => photo.id !== photoId), users: previous.users });
      return { cleanupPending: result.cleanupPending };
    },
    bin: (id) => bins.get(id) ?? [],
    async loadBin(id) {
      const { items } = await all(`${path(id)}/bin`);
      bins.set(id, items.map((item) => binnedFrom(id, item)).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)));
    },
    async restorePhoto(id, photoId) {
      const result = await request(`${path(id)}/bin/${encodeURIComponent(photoId)}/restore`, "POST", {});
      deletedPhotos.delete(`${id}/${photoId}`);
      applyBin(id, result, (bins.get(id) ?? []).filter((photo) => photo.id !== photoId));
    },
    async deletePermanently(id, photoId) {
      const photoPath = `${path(id)}/bin/${encodeURIComponent(photoId)}`;
      const result = await request(photoPath, "DELETE");
      forgetLinks(photoPath);
      return applyBin(id, result, (bins.get(id) ?? []).filter((photo) => photo.id !== photoId));
    },
    async emptyBin(id) {
      // Only what was shown is deleted, not what somebody else moved to the bin meanwhile.
      const until = bins.get(id)?.[0]?.deletedAt;
      if (!until) return { cleanupPending: false };
      let result: unknown;
      do result = await request(`${path(id)}/bin?until=${encodeURIComponent(until)}`, "DELETE");
      while (object(result) && result.remaining === true);
      forgetLinks(`${path(id)}/bin`);
      return applyBin(id, result, []);
    },
    async findPhotos(id, digests) {
      const wanted = [...new Set(digests)];
      const found: KnownPhoto[] = [];
      for (let start = 0; start < wanted.length; start += 200) {
        const result = await request(`${path(id)}/duplicates`, "POST", { digests: wanted.slice(start, start + 200) });
        if (!object(result) || !Array.isArray(result.items)) invalid();
        found.push(...result.items.map((item: unknown) => {
          if (!object(item)) invalid();
          return { digest: string(item.digest), id: string(item.id), name: string(item.name), inBin: item.inBin === true };
        }));
      }
      return found;
    },
    async movePhotos(id, photoIds, targetAlbumId) {
      const move = () => request(`${path(id)}/move`, "POST", { photoIds, targetAlbumId }, undefined, 30_000);
      // A repeated request only finishes what the first one left undone.
      const result = await move().catch((error: unknown) => isTransient(error) && !session.signal.aborted ? move() : Promise.reject(error));
      if (!object(result) || !Array.isArray(result.items)) invalid();
      const items = result.items.map(moveFrom);
      const left = new Set(items.filter(({ status }) => status !== "failed").map((item) => item.id));
      for (const item of items) {
        if (item.reason === "forbidden") left.delete(item.id);
        if (item.status !== "moved") continue;
        deletedPhotos.add(`${id}/${item.id}`);
        search.forget(id, item.id);
        forgetLinks(`${path(id)}/photos/${encodeURIComponent(item.id)}`);
      }
      favorites = favorites.filter((photo) => photo.albumId !== id || !left.has(photo.id));
      const source = requireAlbum(id);
      replace({ ...albumFrom(result.album), users: source.users, photos: source.photos.filter((photo) => !left.has(photo.id)) });
      const target = albums.find((album) => album.id === targetAlbumId);
      if (target) replace({ ...albumFrom(result.target), users: target.users, photos: target.photos });
      return items;
    },
    async findPhoto(id, photoId) {
      const isUnchanged = photoDetails.unchangedSince(id, photoId);
      let photo: Photo;
      try {
        photo = photoFrom(id, await request(`${path(id)}/photos/${encodeURIComponent(photoId)}`));
      } catch (error) {
        return error instanceof GalleryApiError && error.code === "photo_moved" ? { place: error.movedTo } : undefined;
      }
      const album = albums.find((candidate) => candidate.id === id);
      if (album?.role && !deletedPhotos.has(`${id}/${photoId}`)) {
        const isListed = album.photos.some((candidate) => candidate.id === photoId);
        // The album can be faster, and then the user may already have changed the photo.
        const next = (candidate: Photo) => candidate.id === photoId && isUnchanged() ? photo : candidate;
        replace({ ...album, photos: isListed ? album.photos.map(next) : [...album.photos, photo] });
      }
      return { photo };
    },
    async deleteAlbum(id): Promise<Deletion> {
      let result: unknown;
      try {
        result = await request(path(id), "DELETE", undefined, requireAlbum(id).etag);
      } catch (error) {
        // Already gone, for example when an earlier response was lost.
        if (!(error instanceof GalleryApiError && error.status === 404)) throw error;
      }
      albums = albums.filter((album) => album.id !== id);
      if (featured === id) featured = null;
      bins.delete(id);
      activities.delete(id);
      search.forget(id);
      forgetLinks(path(id));
      return { cleanupPending: object(result) && result.cleanupPending === true };
    },
    dispose() { session.abort(); links.clear(); coverDates.clear(); bins.clear(); activities.clear(); photoDetails.clear(); search.clear(); overview.forget(); favorites = []; featured = null; },
    activity: (id) => activities.get(id) ?? { entries: [], hasOlder: false },
    async loadActivity(id, older = false) {
      const known = older ? activities.get(id) : undefined;
      if (older && !known?.cursor) return;
      const value = await request(`${path(id)}/activity${known?.cursor ? `?cursor=${encodeURIComponent(known.cursor)}` : ""}`);
      if (!object(value) || !Array.isArray(value.items) || !(value.cursor === null || typeof value.cursor === "string")) invalid();
      activities.set(id, {
        entries: [...known?.entries ?? [], ...value.items.map(activityFrom)],
        hasOlder: value.cursor !== null, cursor: value.cursor,
        // Older pages do not show what happened since the first one was loaded.
        latest: known?.latest ?? string(value.latest),
      });
    },
    async markActivitySeen(id) {
      const latest = activities.get(id)?.latest;
      if (!latest || !requireAlbum(id).newActivity) return;
      const album = albumFrom(await request(`${path(id)}/activity`, "PUT", { seen: latest }));
      const { photos, users } = requireAlbum(id);
      replace({ ...album, photos, users });
    },
    async addUser(id, input) {
      const value = await request(`${path(id)}/users`, "POST", { name: input.name, email: input.email, role: input.role });
      const user = userFrom(value);
      const album = requireAlbum(id);
      const isListed = album.users.some((candidate) => candidate.id === user.id);
      replace({ ...album, users: isListed
        ? album.users.map((candidate) => candidate.id === user.id ? user : candidate) : [...album.users, user] });
      return object(value) && roleValue(value.previousRole) ? { ...user, previousRole: value.previousRole } : user;
    },
    async setRole(id, userId, role) {
      const album = requireAlbum(id);
      const previous = album.users.find((user) => user.id === userId);
      if (!previous) throw new Error("Reload album users before trying again.");
      const user = userFrom(await request(`${path(id)}/users/${encodeURIComponent(userId)}`, "PATCH", { role }, previous.etag));
      const latest = requireAlbum(id);
      replace({ ...latest, users: latest.users.map((candidate) => candidate.id === userId ? user : candidate) });
    },
    async removeUser(id, userId) {
      const album = requireAlbum(id);
      const previous = album.users.find((user) => user.id === userId);
      if (!previous) throw new Error("Reload album users before trying again.");
      await request(`${path(id)}/users/${encodeURIComponent(userId)}`, "DELETE", undefined, previous?.etag);
      const latest = requireAlbum(id);
      replace({ ...latest, users: latest.users.filter((user) => user.id !== userId) });
    },
  };
}
