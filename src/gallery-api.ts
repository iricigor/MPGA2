import { ValidationError, roles } from "./store.ts";
import type { Album, AlbumDetails, Field, GalleryStore, Photo, Role, User } from "./store.ts";
import { formatBytes } from "./photo-properties.ts";
import { galleryOrigin } from "./api-origin.ts";

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const roleValue = (value: unknown): value is Role => roles.some((role) => role === value);
const fields: Field[] = ["title", "date", "name", "email", "role"];

export class GalleryApiError extends Error {
  readonly status: number;
  /** The user is signed in but belongs to no album, so the whole gallery is closed to them. */
  readonly noAccess: boolean;
  constructor(status: number, message: string, noAccess = false) {
    super(message);
    this.status = status;
    this.noAccess = noAccess;
  }
}

function invalid(): never { throw new Error("The gallery API returned an invalid response."); }
function string(value: unknown): string { return typeof value === "string" ? value : invalid(); }

/** Cache only confirmed server responses; never persist tokens or use demo data as fallback. */
export function createApiStore(
  currentUser: User,
  getToken: () => Promise<string | null>,
  fetcher: typeof fetch = fetch,
): GalleryStore {
  let albums: Album[] = [];
  let canCreate = false;

  async function request(path: string, method = "GET", input?: unknown, etag?: string): Promise<unknown> {
    const token = await getToken();
    if (!token) throw new GalleryApiError(401, "Your session ended. Sign in again.");
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (input !== undefined) headers["Content-Type"] = "application/json";
    if (etag) headers["If-Match"] = etag;
    const response = await fetcher(`${galleryOrigin}/api${path}`, {
      method, headers, body: input === undefined ? undefined : JSON.stringify(input),
      cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 204 && method === "DELETE") return undefined;
    if (!response.headers.get("content-type")?.includes("application/json")) invalid();
    const value: unknown = await response.json();
    if (!response.ok) {
      const message = object(value) && typeof value.error === "string" ? value.error : "The gallery request failed.";
      if (object(value) && fields.some((field) => field === value.field)) {
        throw new ValidationError(value.field as Field, message);
      }
      throw new GalleryApiError(response.status, message,
        response.status === 403 && object(value) && value.code === "no_membership");
    }
    return value;
  }

  async function all(path: string): Promise<{ items: unknown[]; canCreate?: boolean }> {
    const items: unknown[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    let permission: boolean | undefined;
    do {
      const value = await request(`${path}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (!object(value) || !Array.isArray(value.items) ||
          !(value.cursor === null || typeof value.cursor === "string")) invalid();
      items.push(...value.items);
      if (typeof value.canCreate === "boolean") permission = value.canCreate;
      cursor = value.cursor;
      if (cursor && seen.has(cursor)) invalid();
      if (cursor) seen.add(cursor);
    } while (cursor);
    return { items, canCreate: permission };
  }

  function albumFrom(value: unknown): Album {
    if (!object(value) || !(value.role === null || roleValue(value.role))) invalid();
    const id = string(value.id);
    const title = string(value.title);
    if (value.role === null) return { id, title, role: null, description: "", location: "", date: "", photos: [], users: [] };
    if (!Number.isInteger(value.photoCount) || Number(value.photoCount) < 0 ||
        !(value.coverPhotoId === null || typeof value.coverPhotoId === "string")) invalid();
    return {
      id, title, role: value.role, description: string(value.description), location: string(value.location),
      date: string(value.date), etag: string(value.etag), photoCount: Number(value.photoCount),
      coverPhotoId: value.coverPhotoId, photos: [], users: [],
    };
  }

  function userFrom(value: unknown): User {
    if (!object(value) || !roleValue(value.role) || typeof value.isSelf !== "boolean") invalid();
    return { id: string(value.id), name: string(value.name), email: string(value.email), role: value.role, isSelf: value.isSelf, etag: string(value.etag) };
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
    albums = albums.map((candidate) => candidate.id === album.id ? album : candidate);
  }
  const path = (id: string) => `/albums/${encodeURIComponent(id)}`;

  return {
    persistent: true, currentUser,
    albums: () => albums,
    album: (id) => albums.find((candidate) => candidate.id === id),
    canCreateAlbum: () => canCreate,
    async load() {
      const result = await all("/albums");
      const loaded = result.items.map(albumFrom);
      if (result.canCreate === undefined) invalid();
      albums = loaded;
      canCreate = result.canCreate;
    },
    async loadAlbum(id) {
      const album = albumFrom(await request(path(id)));
      if (!album.role) { replace(album); return; }
      const [photos, users] = await Promise.all([all(`${path(id)}/photos`), all(`${path(id)}/users`)]);
      const loadedPhotos: Photo[] = photos.items.map((value) => {
        if (!object(value)) invalid();
        const photoId = string(value.id);
        return {
          id: photoId, name: string(value.name), url: "",
          loadProperties: async () => propertyRows(await request(`${path(id)}/photos/${encodeURIComponent(photoId)}`)),
        };
      });
      replace({ ...album, photos: loadedPhotos, users: users.items.map(userFrom) });
    },
    async createAlbum(details) {
      const album = albumFrom(await request("/albums", "POST", details));
      albums = [...albums, album];
      return album;
    },
    async updateAlbum(id, details) {
      const previous = requireAlbum(id);
      const album = albumFrom(await request(path(id), "PATCH", details, previous.etag));
      replace({ ...album, photos: previous.photos, users: previous.users });
    },
    addPhotos() { throw new Error("Persistent photo uploads are not implemented yet (#30). Demo uploads remain browser-local."); },
    async addUser(id, input) {
      const user = userFrom(await request(`${path(id)}/users`, "POST", { name: input.name, email: input.email, role: input.role }));
      const album = requireAlbum(id);
      replace({ ...album, users: [...album.users, user] });
      return user;
    },
    async setRole(id, userId, role) {
      const album = requireAlbum(id);
      const previous = album.users.find((user) => user.id === userId);
      if (!previous) throw new Error("Reload album users before trying again.");
      const user = userFrom(await request(`${path(id)}/users/${encodeURIComponent(userId)}`, "PATCH", { role }, previous.etag));
      replace({ ...album, users: album.users.map((candidate) => candidate.id === userId ? user : candidate) });
    },
    async removeUser(id, userId) {
      const album = requireAlbum(id);
      const previous = album.users.find((user) => user.id === userId);
      if (!previous) throw new Error("Reload album users before trying again.");
      await request(`${path(id)}/users/${encodeURIComponent(userId)}`, "DELETE", undefined, previous?.etag);
      replace({ ...album, users: album.users.filter((user) => user.id !== userId) });
    },
  };
}
