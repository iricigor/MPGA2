import { createDemoId } from "./addresses.ts";
import type { PhotoDates } from "./photo-dates.ts";
import { createResponses, responseOptions } from "./responses.ts";
import type { PhotoResponses, ResponseOptions } from "./responses.ts";

export const roles = ["Admin", "Contributor", "Reader"] as const;
export type Role = (typeof roles)[number];

export interface User {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly isSelf?: boolean;
  readonly etag?: string;
}

/** Who added a photo, as far as members of the album may know. */
export interface Uploader {
  /** The same for one person in every album. */
  readonly id: string;
  readonly name: string;
  readonly imageUrl?: string;
  readonly isSelf: boolean;
}

export interface Photo extends PhotoDates {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly file?: File;
  readonly media?: MediaLink;
  readonly contentType?: string;
  readonly canDelete?: boolean;
  /** As stored, before any rotation the file asks for. */
  readonly width?: number;
  readonly height?: number;
  /** SHA-256 of the original file; empty for photos stored before it was recorded. */
  readonly digest?: string;
  /** Absent when nobody recorded it, as for the oldest photos. */
  readonly uploader?: Uploader;
  readonly reactionCount?: number;
  readonly commentCount?: number;
  readonly loadProperties?: () => Promise<readonly (readonly [string, string])[]>;
}

export interface BinnedPhoto extends Photo {
  /** ISO timestamps. */
  readonly deletedAt: string;
  readonly expiresAt: string;
  /** Name of the person, or empty when unknown. */
  readonly deletedBy: string;
}

/** A photo with the same bytes as a file about to be added. */
export interface KnownPhoto {
  readonly digest: string;
  readonly id: string;
  readonly name: string;
  readonly inBin: boolean;
}

export type MediaLink = (variant: "thumbnail" | "preview" | "original", refresh?: boolean) => Promise<string>;
export type UploadState = "active" | "succeeded" | "failed";
export type UploadProgress = (index: number, message: string, state: UploadState, retry?: () => Promise<void>) => void;

export interface AlbumDetails {
  readonly title: string;
  readonly description: string;
  readonly location: string;
  /** ISO date (yyyy-mm-dd), or empty when unknown. */
  readonly date: string;
}

export interface Album extends AlbumDetails {
  readonly id: string;
  readonly photos: readonly Photo[];
  readonly users: readonly User[];
  readonly role?: Role | null;
  readonly photoCount?: number;
  readonly coverPhotoId?: string | null;
  readonly cover?: MediaLink;
  readonly createdAt?: string;
  /** Known once `loadCoverDates` has read the cover photo. */
  readonly coverDates?: PhotoDates;
  /** How long deleted photos can be restored; absent when the service deletes them at once. */
  readonly binDays?: number;
  /** Absent when the service does not know reactions and comments. */
  readonly responses?: ResponseOptions;
  readonly etag?: string;
}

export type Field = "title" | "date" | "name" | "email" | "role";

export class ValidationError extends Error {
  readonly field: Field;

  constructor(field: Field, message: string) {
    super(message);
    this.field = field;
  }
}

export interface Deletion {
  /** Stored files remain and are removed later; the item itself is already gone. */
  readonly cleanupPending: boolean;
}

export interface MediaUsage {
  readonly original: number;
  readonly preview: number;
  readonly thumbnail: number;
  readonly total: number;
}

/** One application-wide measurement; every size is in bytes. */
export interface StorageUsage {
  readonly measuredAt: Date;
  readonly albums: readonly (MediaUsage & { readonly id: string; readonly title: string })[];
  /** Files that belong to no current album, such as those awaiting cleanup. */
  readonly unassigned: MediaUsage;
  readonly blobs: MediaUsage;
  readonly tableEstimate: number;
}

export type Store = ReturnType<typeof createStore>;

export interface GalleryStore {
  readonly currentUser: User;
  readonly persistent?: boolean;
  readonly responses: PhotoResponses;
  albums(): readonly Album[];
  album(id: string): Album | undefined;
  canCreateAlbum?(): boolean;
  canViewStorage?(): boolean;
  storageUsage?(): Promise<StorageUsage>;
  load?(): Promise<void>;
  loadAlbum?(id: string): Promise<void>;
  createAlbum(details: AlbumDetails): Album | Promise<Album>;
  updateAlbum(id: string, details: AlbumDetails): void | Promise<void>;
  addPhotos?(id: string, photos: readonly Omit<Photo, "id">[]): void;
  setCover(albumId: string, photoId: string): void | Promise<void>;
  /** Assigns yyyy, yyyy-mm or yyyy-mm-dd, or returns to the automatic date when empty. */
  setPhotoDate(albumId: string, photoIds: readonly string[], date: string): void | Promise<void>;
  /** Reads the dates of the cover photos of these albums, which place undated albums in time. */
  loadCoverDates?(ids: readonly string[]): Promise<void>;
  uploadPhotos?(id: string, files: File[], progress: UploadProgress): Promise<void>;
  /** Moves the photo to the recycle bin of its album. */
  deletePhoto(albumId: string, photoId: string): Deletion | Promise<Deletion>;
  /** The deleted photos this person may restore, as last loaded, latest first. */
  bin(albumId: string): readonly BinnedPhoto[];
  loadBin?(albumId: string): Promise<void>;
  restorePhoto(albumId: string, photoId: string): void | Promise<void>;
  deletePermanently(albumId: string, photoId: string): Deletion | Promise<Deletion>;
  /** Permanently deletes the photos that `bin` shows. */
  emptyBin(albumId: string): Deletion | Promise<Deletion>;
  /** Looks for these SHA-256 digests in this album and in the part of its bin this person sees. */
  findPhotos(albumId: string, digests: readonly string[]): readonly KnownPhoto[] | Promise<readonly KnownPhoto[]>;
  /** Deletes the album as last loaded, failing if it has changed since. */
  deleteAlbum(id: string): Deletion | Promise<Deletion>;
  dispose?(): void;
  addUser(id: string, input: Omit<User, "id">): User | Promise<User>;
  setRole(albumId: string, userId: string, role: Role): void | Promise<void>;
  removeUser(albumId: string, userId: string): void | Promise<void>;
}

const binDays = 30;

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function required(field: Field, value: string, message: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ValidationError(field, message);
  }
  return trimmed;
}

function cleanDetails(details: AlbumDetails): AlbumDetails {
  return {
    title: required("title", details.title, "Enter an album title."),
    description: details.description.trim(),
    location: details.location.trim(),
    date: details.date,
  };
}

/** Holds gallery data in memory only; discarding the store discards the data. */
export function createStore(signedInUser: Omit<User, "id">) {

  const currentUser: User = { id: createDemoId(), ...signedInUser };
  let albums: Album[] = [];
  let binned: (BinnedPhoto & { readonly albumId: string })[] = [];
  /** The order in which photos were added, so that a restored one returns to its place. */
  const positions = new Map<string, number>();

  function requireAlbum(id: string): Album {
    const album = albums.find((candidate) => candidate.id === id);
    if (!album) {
      throw new Error(`Unknown album ${id}`);
    }
    return album;
  }

  function changeAlbum(id: string, changes: Partial<Album>): void {
    albums = albums.map((album) =>
      album.id === id ? { ...album, ...changes } : album,
    );
  }

  const { responses, addSamples, forget } = createResponses(currentUser, requireAlbum, (albumId, photoId, changes) =>
    changeAlbum(albumId, {
      photos: requireAlbum(albumId).photos.map((photo) => photo.id === photoId ? { ...photo, ...changes } : photo),
    }));

  function forgetBinned(leaving: (photo: (typeof binned)[number]) => boolean): void {
    forget(binned.filter(leaving).map(({ id }) => id));
    binned = binned.filter((photo) => !leaving(photo));
  }

  function withCoverDates(album: Album): Album {
    const cover = album.photos.find(({ id }) => id === album.coverPhotoId) ?? album.photos[0];
    return cover ? { ...album, coverDates: cover } : album;
  }

  function requireOtherUser(id: string, message: string): void {
    if (id === currentUser.id) {
      throw new ValidationError("role", message);
    }
  }

  return {
    currentUser,
    responses,
    addSamples,

    albums: (): readonly Album[] => albums.map(withCoverDates),

    album: (id: string): Album | undefined =>
      albums.filter((album) => album.id === id).map(withCoverDates)[0],

    /** Creates an album with the signed-in user as its first user. */
    createAlbum(details: AlbumDetails): Album {
      const album: Album = {
        ...cleanDetails(details),
        id: createDemoId(),
        photos: [],
        users: [currentUser],
        createdAt: new Date().toISOString(),
        binDays,
        responses: responseOptions,
      };
      albums = [...albums, album];
      return album;
    },

    updateAlbum(albumId: string, details: AlbumDetails): void {
      changeAlbum(albumId, cleanDetails(details));
    },

    addPhotos(albumId: string, photos: readonly Omit<Photo, "id">[]): void {
      const uploader = { id: currentUser.id, name: currentUser.name, isSelf: true };
      const added = photos.map((photo) => ({ id: createDemoId(), canDelete: true, uploader, ...photo }));
      for (const { id } of added) positions.set(id, positions.size);
      changeAlbum(albumId, {
        photos: [...requireAlbum(albumId).photos, ...added],
      });
    },

    deletePhoto(albumId: string, photoId: string): Deletion {
      const { photos, coverPhotoId } = requireAlbum(albumId);
      const photo = photos.find(({ id }) => id === photoId);
      if (photo) {
        const now = Date.now();
        binned = [{
          ...photo, albumId, deletedBy: currentUser.name, deletedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + binDays * 86_400_000).toISOString(),
        }, ...binned];
      }
      changeAlbum(albumId, {
        photos: photos.filter(({ id }) => id !== photoId),
        ...(coverPhotoId === photoId && { coverPhotoId: undefined }),
      });
      return { cleanupPending: false };
    },

    bin: (albumId: string): readonly BinnedPhoto[] => binned.filter((photo) => photo.albumId === albumId),

    restorePhoto(albumId: string, photoId: string): void {
      const found = binned.find((photo) => photo.albumId === albumId && photo.id === photoId);
      if (!found) return;
      const { albumId: _, deletedAt, deletedBy, expiresAt, ...photo } = found;
      binned = binned.filter((item) => item !== found);
      changeAlbum(albumId, {
        photos: [...requireAlbum(albumId).photos, photo].sort((a, b) => positions.get(a.id)! - positions.get(b.id)!),
      });
    },

    deletePermanently(albumId: string, photoId: string): Deletion {
      forgetBinned((photo) => photo.albumId === albumId && photo.id === photoId);
      return { cleanupPending: false };
    },

    emptyBin(albumId: string): Deletion {
      forgetBinned((photo) => photo.albumId === albumId);
      return { cleanupPending: false };
    },

    findPhotos(albumId: string, digests: readonly string[]): readonly KnownPhoto[] {
      const known = (photo: Photo, inBin: boolean): KnownPhoto =>
        ({ digest: photo.digest ?? "", id: photo.id, name: photo.name, inBin });
      const candidates = [...requireAlbum(albumId).photos.map((photo) => known(photo, false)),
        ...binned.filter((photo) => photo.albumId === albumId).map((photo) => known(photo, true))];
      return digests.flatMap((digest) => candidates.find((photo) => digest && photo.digest === digest) ?? []);
    },

    deleteAlbum(albumId: string): Deletion {
      forget(requireAlbum(albumId).photos.map(({ id }) => id));
      albums = albums.filter(({ id }) => id !== albumId);
      forgetBinned((photo) => photo.albumId === albumId);
      return { cleanupPending: false };
    },

    setCover(albumId: string, photoId: string): void {
      if (!requireAlbum(albumId).photos.some(({ id }) => id === photoId)) {
        throw new Error("Photo not found in this album.");
      }
      changeAlbum(albumId, { coverPhotoId: photoId });
    },

    setPhotoDate(albumId: string, photoIds: readonly string[], date: string): void {
      const chosen = new Set(photoIds);
      changeAlbum(albumId, {
        photos: requireAlbum(albumId).photos.map((photo) => chosen.has(photo.id) ? { ...photo, date } : photo),
      });
    },

    addUser(albumId: string, input: Omit<User, "id">): User {
      const { users } = requireAlbum(albumId);
      const name = required("name", input.name, "Enter a name.");
      const email = required("email", input.email, "Enter an email address.");
      if (!emailPattern.test(email)) {
        throw new ValidationError(
          "email",
          "Enter a valid email address, such as name@example.com.",
        );
      }
      if (
        users.some((user) => user.email.toLowerCase() === email.toLowerCase())
      ) {
        throw new ValidationError(
          "email",
          "This album already has a user with this email address.",
        );
      }
      const user: User = { id: createDemoId(), name, email, role: input.role };
      changeAlbum(albumId, { users: [...users, user] });
      return user;
    },

    setRole(albumId: string, userId: string, role: Role): void {
      requireOtherUser(userId, "You cannot change your own role.");
      changeAlbum(albumId, {
        users: requireAlbum(albumId).users.map((user) =>
          user.id === userId ? { ...user, role } : user,
        ),
      });
    },

    removeUser(albumId: string, userId: string): void {
      requireOtherUser(userId, "You cannot remove yourself.");
      changeAlbum(albumId, {
        users: requireAlbum(albumId).users.filter((user) => user.id !== userId),
      });
    },
  };
}
