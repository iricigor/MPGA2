import { activityDays, createActivityLog } from "./activity.ts";
import type { AlbumActivity, SampleEntry } from "./activity.ts";
import { createDemoId } from "./addresses.ts";
import type { Place } from "./addresses.ts";
import type { PhotoDates } from "./photo-dates.ts";
import { sameEdit } from "./photo-edit.ts";
import type { EditedPicture, PhotoEdit, Size } from "./photo-edit.ts";
import { createMemoryOverview } from "./overview.ts";
import type { Coordinates, PhotoOverview } from "./overview.ts";
import { createMemorySearch } from "./photo-search.ts";
import type { PhotoSearch } from "./photo-search.ts";
import { captionLimit, tagLength, tagLimit, tidyTag, uniqueTags } from "./tags.ts";
import { createFaces, faceOptions } from "./faces.ts";
import type { FaceOptions, PhotoFaces } from "./faces.ts";
import type { AlbumSearch, AlbumSearchSetting } from "./album-search.ts";
import { createRecognition } from "./recognition/memory-recognition.ts";
import { recognitionVersion } from "./recognition/models.ts";
import type { FaceRecognition, RecognitionOptions } from "./recognition/recognition.ts";
import { createResponses, responseOptions } from "./responses.ts";
import type { PhotoResponses, ResponseOptions } from "./responses.ts";
import { centeredCover } from "./cover-framing.ts";
import type { CoverAdjustment, CoverFocus, CoverFraming } from "./cover-framing.ts";

export const roles = ["Admin", "Contributor", "Reader"] as const;
export type Role = (typeof roles)[number];

export interface User {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly isSelf?: boolean;
  /** Added to the album, but has not signed in since. */
  readonly pending?: boolean;
  /** ISO timestamp; absent when nobody recorded it. */
  readonly addedAt?: string;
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
  /**
   * Set until `loadPhotos` completed the photo. "missing": only its dates, size, place and tags are known, and the name
   * is empty. "outdated": the rest is from before the album was loaded again.
   */
  readonly details?: "missing" | "outdated";
  readonly name: string;
  readonly url: string;
  readonly file?: File;
  readonly media?: MediaLink;
  readonly contentType?: string;
  readonly canDelete?: boolean;
  /** As stored, before any rotation the file asks for. */
  readonly width?: number;
  readonly height?: number;
  /** The steps that turn the original into the picture everybody sees. The file itself never changes. */
  readonly edit?: PhotoEdit | null;
  /** Counts the saved edits and reverts, for the same reason as `descriptionVersion`. */
  readonly editVersion?: number;
  /** The size of the edited picture. */
  readonly shownWidth?: number;
  readonly shownHeight?: number;
  /** The demo keeps the unedited picture and its upright size here. A gallery service has a media link for it. */
  readonly unedited?: Size & { readonly url: string };
  /** Bytes of the original file. */
  readonly size?: number;
  /** SHA-256 of the original file; empty for photos stored before it was recorded. */
  readonly digest?: string;
  /** Absent when nobody recorded it, as for the oldest photos. */
  readonly uploader?: Uploader;
  /** What the members wrote about the photo. Absent when the service has no captions and tags. */
  readonly caption?: string;
  readonly tags?: readonly string[];
  /** Counts the saved captions and tags, so that nobody overwrites a version they have not seen. */
  readonly descriptionVersion?: number;
  readonly canDescribe?: boolean;
  /** Marked by the signed-in person, who alone can see it. Absent when the service has no favorites. */
  readonly favorite?: boolean;
  readonly reactionCount?: number;
  readonly commentCount?: number;
  /** What the demo searches; a gallery service searches its own records. */
  readonly camera?: string;
  /** Where the photo was taken, according to its file. */
  readonly location?: Coordinates;
  readonly loadProperties?: () => Promise<readonly (readonly [string, string])[]>;
}

export interface Description {
  readonly caption: string;
  readonly tags: readonly string[];
}

/** A favorite or search result outside its album. */
export interface FavoritePhoto extends Photo {
  readonly albumId: string;
  readonly albumTitle: string;
}

/** Somebody else saved the caption or tags first; nothing was overwritten. */
export class DescriptionConflict extends Error {
  readonly latest: Photo;

  constructor(latest: Photo) {
    super("Someone else changed the caption or tags of this photo.");
    this.latest = latest;
  }
}

/** Somebody else edited or reverted the photo first; nothing was overwritten. */
export class EditConflict extends Error {
  readonly latest: Photo;

  constructor(latest: Photo) {
    super("Someone else edited this photo.");
    this.latest = latest;
  }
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

/** What became of a photo that somebody wanted to move to another album. */
export interface MoveResult {
  readonly id: string;
  /** A failed move changed nothing and can be tried again. */
  readonly status: "moved" | "skipped" | "failed";
  /** Why a photo was skipped: this person may not move it, or it is no longer in the album. */
  readonly reason?: "forbidden" | "gone";
}

/** A photo, or the album it was moved to. The place is missing if this person may not know it. */
export type FoundPhoto = { readonly photo: Photo; readonly place?: undefined } | { readonly photo?: undefined; readonly place?: Place };

/** `thumbnail` and `preview` show the edited photo, `unedited` is a preview without the edit. */
export type MediaLink = (variant: "thumbnail" | "preview" | "unedited" | "original", refresh?: boolean) => Promise<string>;
/** Tells the server in every attempt that it is the same photo, so that it is never added twice. */
export interface UploadPosition {
  readonly batch: string;
  readonly index: number;
}

export interface AlbumDetails {
  readonly title: string;
  readonly description: string;
  readonly location: string;
  /** ISO date (yyyy-mm-dd), or empty when unknown. */
  readonly date: string;
}

export interface Album extends AlbumDetails {
  readonly id: string;
  readonly alias?: string;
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
  /** Absent when the service does not know people in photos. */
  readonly faces?: FaceOptions;
  /** Absent when the service does not know face recognition. */
  readonly recognition?: RecognitionOptions;
  /** Absent when the service cannot find photos by what they show. */
  readonly photoSearch?: AlbumSearchSetting;
  /** How long activity is kept; absent when the service does not record any. */
  readonly activityDays?: number;
  /** How many photos can be moved to another album at once; absent when the service cannot move photos. */
  readonly movePhotos?: number;
  /** Absent when photos cannot be edited. */
  readonly editPhotos?: boolean;
  /** How many photos can be completed with one request; absent when the album comes with everything about its photos. */
  readonly photoList?: number;
  /** Changes when the cover may look different, although it is still the same photo. */
  readonly coverVersion?: number;
  /** Absent with older services, which do not support adjusting covers. */
  readonly coverFraming?: CoverFraming;
  /** Others did something since this person last looked at the activity. */
  readonly newActivity?: boolean;
  readonly etag?: string;
}

export type Field = "title" | "date" | "name" | "email" | "role" | "caption" | "tags";

export class ValidationError extends Error {
  readonly field: Field;

  constructor(field: Field, message: string) {
    super(message);
    this.field = field;
  }
}

/** The person already has the chosen role in the album. Nothing was changed. */
export class AlreadyMember extends ValidationError {
  constructor(message = "This person already has this role in this album. Nothing was changed.") {
    super("email", message);
  }
}

export interface AddedUser extends User {
  /** For somebody who was a member before: their role until now. It is the same one if only their name is new. */
  readonly previousRole?: Role;
}

/** The name of a person, or empty when only the email address is known, which then also stands in for the name. */
export const nameOf = ({ name, email }: Pick<User, "name" | "email">): string =>
  name.toLowerCase() === email.toLowerCase() ? "" : name;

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

export type StorageCurrency = "USD" | "EUR" | "CZK";

export interface StoragePricing {
  readonly currency: StorageCurrency;
  readonly region: string;
  readonly source: "live" | "estimate";
  readonly checkedAt: string;
  readonly warning?: string;
  readonly blobTiers: readonly { readonly fromGiB: number; readonly perGiBMonth: number }[];
  readonly tablePerGiBMonth: number;
}

/** One application-wide measurement; every size is in bytes. */
export interface StorageUsage {
  readonly measuredAt: Date;
  readonly albums: readonly (MediaUsage & {
    readonly id: string;
    readonly title: string;
    /** Current photos, excluding recycle bins. Absent with older services. */
    readonly photoCount?: number;
  })[];
  /** Files that belong to no current album, such as those awaiting cleanup. */
  readonly unassigned: MediaUsage;
  readonly blobs: MediaUsage;
  readonly tableEstimate: number;
  /** Absent with older services. Costs are estimates, not the account's bill. */
  readonly pricing?: StoragePricing;
}

export type Store = ReturnType<typeof createStore>;

export interface GalleryStore extends PhotoSearch, PhotoOverview {
  readonly currentUser: User;
  readonly persistent?: boolean;
  readonly responses: PhotoResponses;
  readonly faces: PhotoFaces;
  readonly recognition: FaceRecognition;
  /** Absent from the demo, which has no server to process photos. */
  readonly photoSearch?: AlbumSearch;
  albums(): readonly Album[];
  album(id: string): Album | undefined;
  canCreateAlbum?(): boolean;
  canViewStorage?(): boolean;
  storageUsage?(currency?: StorageCurrency | "none"): Promise<StorageUsage>;
  load?(): Promise<void>;
  resolveAlbumAlias?(alias: string): Promise<string>;
  loadAlbum?(id: string): Promise<void>;
  /**
   * Loads the details that the given photos of an album still lack, or all of its photos, and returns these photos.
   * Those that somebody deleted or moved meanwhile leave the album and are not returned.
   */
  loadPhotos(albumId: string, photoIds?: readonly string[]): Promise<readonly Photo[]>;
  /** Reads only the people of an album. Without it, `album` has them. */
  loadUsers?(id: string): Promise<readonly User[]>;
  createAlbum(details: AlbumDetails): Album | Promise<Album>;
  updateAlbum(id: string, details: AlbumDetails): void | Promise<void>;
  /** Photos of the same upload share one entry in the activity. */
  addPhotos?(id: string, photos: readonly Omit<Photo, "id">[], upload?: string): void;
  setCover(albumId: string, photoId: string): void | Promise<void>;
  loadCoverFraming?(albumId: string): Promise<CoverAdjustment>;
  saveCoverFraming?(albumId: string, basedOn: CoverAdjustment, focus: CoverFocus | null): Promise<void>;
  /** Assigns yyyy, yyyy-mm or yyyy-mm-dd, or returns to the automatic date when empty. */
  setPhotoDate(albumId: string, photoIds: readonly string[], date: string): void | Promise<void>;
  /** Saves the caption and tags over the given version. Throws `DescriptionConflict` when there is a newer one. */
  describePhoto(albumId: string, photoId: string, description: Description, version: number): Photo | Promise<Photo>;
  /**
   * Shows everybody the photo with these steps, or as it was added when there are none.
   * Throws `EditConflict` when somebody else saved an edit after the given version.
   */
  editPhoto(albumId: string, photoId: string, edit: PhotoEdit | null, version: number): Promise<Photo>;
  setFavorite(albumId: string, photoId: string, favorite: boolean): void | Promise<void>;
  /** The signed-in person's favorites in every album they can see, as last loaded. */
  favorites(): readonly FavoritePhoto[];
  loadFavorites?(): Promise<void>;
  /** Whether the service keeps favorites; always true when absent. */
  hasFavorites?(): boolean;
  /** The album the signed-in person chose for the top of All albums. Undefined when the choice could not be read. */
  featuredAlbumId(): string | null | undefined;
  /** Replaces the choice, or removes it. The album itself does not change, and nobody else sees the choice. */
  featureAlbum(id: string | null): void | Promise<void>;
  /** Reads the choice again after `load` could not. */
  loadFeatured?(): Promise<void>;
  /** Whether the service keeps this choice; always true when absent. */
  hasFeatured?(): boolean;
  /** Reads the dates of the cover photos of these albums, which place undated albums in time. */
  loadCoverDates?(ids: readonly string[]): Promise<void>;
  /** Adds one photo. Safe to repeat with the same position. It tells how many bytes it has sent. */
  uploadPhoto?(id: string, file: File, position: UploadPosition, onSent: (bytes: number) => void): Promise<void>;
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
  /** Moves at most `album.movePhotos` photos to another album. Safe to repeat when the answer was lost. */
  movePhotos(albumId: string, photoIds: readonly string[], targetAlbumId: string): readonly MoveResult[] | Promise<readonly MoveResult[]>;
  /** Reads one photo, which the album then has even if the others are still loading, or where it was moved to. */
  findPhoto(albumId: string, photoId: string): Promise<FoundPhoto | undefined>;
  /** Deletes the album as last loaded, failing if it has changed since. */
  deleteAlbum(id: string): Deletion | Promise<Deletion>;
  dispose?(): void;
  /**
   * Gives a person access, or another role when they already have access. An empty name is allowed and keeps the one
   * that is known. Throws AlreadyMember when nothing would change.
   */
  addUser(id: string, input: Omit<User, "id">): AddedUser | Promise<AddedUser>;
  setRole(albumId: string, userId: string, role: Role): void | Promise<void>;
  removeUser(albumId: string, userId: string): void | Promise<void>;
  /** What happened in the album, as last loaded. */
  activity(albumId: string): AlbumActivity;
  /** Loads the latest activity, or adds older entries to it. */
  loadActivity?(albumId: string, older?: boolean): Promise<void>;
  /** Remembers that this person has seen what `activity` returns. */
  markActivitySeen(albumId: string): void | Promise<void>;
}

const binDays = 30;
const movedAtOnce = 20;

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function required(field: Field, value: string, message: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ValidationError(field, message);
  }
  return trimmed;
}

/** The address without surrounding space. Throws a ValidationError when it cannot be right. */
export function checkEmail(value: string): string {
  const email = required("email", value, "Enter an email address.");
  if (!emailPattern.test(email)) {
    throw new ValidationError("email", "Enter a valid email address, such as name@example.com.");
  }
  return email;
}

function cleanDetails(details: AlbumDetails): AlbumDetails {
  return {
    title: required("title", details.title, "Enter an album title."),
    description: details.description.trim(),
    location: details.location.trim(),
    date: details.date,
  };
}

function cleanDescription({ caption, tags }: Description): Description {
  const text = caption.trim();
  if (text.length > captionLimit) throw new ValidationError("caption", `Enter a caption of up to ${captionLimit} characters.`);
  const tidy = uniqueTags(tags.map(tidyTag).filter(Boolean));
  if (tidy.some((tag) => tag.length > tagLength)) throw new ValidationError("tags", `Enter tags of up to ${tagLength} characters.`);
  if (tidy.length > tagLimit) throw new ValidationError("tags", `Use at most ${tagLimit} tags.`);
  return { caption: text, tags: tidy };
}

/**
 * Holds gallery data in memory only; discarding the store discards the data. Editing photos needs a
 * browser that creates the edited pictures.
 */
export function createStore(
  signedInUser: Omit<User, "id">, renderEdit?: (photo: Photo, edit: PhotoEdit) => Promise<EditedPicture>,
) {
  const currentUser: User = { id: createDemoId(), ...signedInUser };
  let albums: Album[] = [];
  let binned: (BinnedPhoto & { readonly albumId: string })[] = [];
  /** The order in which photos were added, so that a restored one returns to its place. */
  const positions = new Map<string, number>();
  /** The new places of photos that left the album in which they had these IDs. */
  const moved = new Map<string, Place>();
  const uploader: Uploader = { id: currentUser.id, name: currentUser.name, isSelf: true };
  const log = createActivityLog(uploader);
  let featured: string | null = null;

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

  function changePhoto(albumId: string, photoId: string, change: (photo: Photo) => Partial<Photo>): Photo {
    const { photos } = requireAlbum(albumId);
    const photo = photos.find(({ id }) => id === photoId);
    if (!photo) throw new Error("Photo not found in this album.");
    const changed = { ...photo, ...change(photo) };
    changeAlbum(albumId, { photos: photos.map((candidate) => candidate === photo ? changed : candidate) });
    return changed;
  }

  const { responses, addSamples, forget } = createResponses(currentUser, requireAlbum, (albumId, photoId, changes) => {
    changePhoto(albumId, photoId, () => changes);
  });

  const { recognition, changes, forgetFaceData } = createRecognition({
    album: requireAlbum, changeAlbum,
    peopleOf: (albumId) => tagged.peopleOf(albumId),
    tagsOf: (photoId) => tagged.storedTagsOf(photoId),
    shownArea: (albumId, photoId, area) => tagged.shownArea(albumId, photoId, area),
    addTag: (albumId, photoId, name, area) => tagged.addTag(albumId, photoId, name, area, createDemoId()),
  });
  const tagged = createFaces(requireAlbum, changes);
  const { faces, peopleIn, addFaceSamples, forgetFaces } = tagged;

  function forgetPhotos(photos: readonly Photo[]): void {
    const ids = photos.map(({ id }) => id);
    forget(ids);
    forgetFaces(ids);
    forgetFaceData(ids);
  }

  function forgetBinned(leaving: (photo: (typeof binned)[number]) => boolean): void {
    forgetPhotos(binned.filter(leaving));
    binned = binned.filter((photo) => !leaving(photo));
  }

  function withDetails(album: Album): Album {
    const cover = album.photos.find(({ id }) => id === album.coverPhotoId) ?? album.photos[0];
    return { ...album, coverFraming: album.coverFraming ?? centeredCover,
      ...(cover && { coverDates: cover }), newActivity: log.isNew(album.id) };
  }

  // The activity never shows an email address.
  const personOf = (user: User): Uploader => ({ id: user.id, name: nameOf(user), isSelf: user.id === currentUser.id });

  function requireOtherUser(id: string, message: string): void {
    if (id === currentUser.id) {
      throw new ValidationError("role", message);
    }
  }

  return {
    currentUser,
    responses,
    faces,
    recognition,
    addFaceSamples,
    addSamples,
    ...createMemorySearch(() => albums, peopleIn),
    ...createMemoryOverview(() => albums),

    albums: (): readonly Album[] => albums.map(withDetails),

    album: (id: string): Album | undefined =>
      albums.filter((album) => album.id === id).map(withDetails)[0],

    /** Everything about the photos of the demo is known. */
    async loadPhotos(albumId: string, photoIds?: readonly string[]): Promise<readonly Photo[]> {
      const photos = new Map(albums.find(({ id }) => id === albumId)?.photos.map((photo) => [photo.id, photo]));
      return (photoIds ?? [...photos.keys()]).flatMap((id) => photos.get(id) ?? []);
    },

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
        faces: faceOptions,
        recognition: { version: recognitionVersion, on: false },
        activityDays,
        movePhotos: movedAtOnce,
        editPhotos: Boolean(renderEdit),
      };
      albums = [...albums, album];
      return album;
    },

    updateAlbum(albumId: string, details: AlbumDetails): void {
      const previous = requireAlbum(albumId);
      const next = cleanDetails(details);
      changeAlbum(albumId, next);
      if (next.title !== previous.title) {
        log.add(albumId, { type: "album-renamed", title: next.title, previousTitle: previous.title });
      }
      if (next.date !== previous.date) log.add(albumId, { type: "album-date", date: next.date });
    },

    addPhotos(albumId: string, photos: readonly Omit<Photo, "id">[], upload?: string): void {
      const added = photos.map((photo) => ({
        id: createDemoId(), canDelete: true, canDescribe: true, uploader,
        caption: "", tags: [], descriptionVersion: 0, edit: null, editVersion: 0, favorite: false, ...photo,
      }));
      for (const { id } of added) positions.set(id, positions.size);
      changeAlbum(albumId, {
        photos: [...requireAlbum(albumId).photos, ...added],
      });
      if (added.length) log.add(albumId, { type: "photos-added", upload, photoIds: added.map(({ id }) => id) });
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
        log.add(albumId, { type: "photos-binned", photoIds: [photoId] });
      }
      changeAlbum(albumId, {
        photos: photos.filter(({ id }) => id !== photoId),
        ...((coverPhotoId ?? photos[0]?.id) === photoId && { coverPhotoId: undefined, coverFraming: centeredCover }),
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
      log.add(albumId, { type: "photos-restored", photoIds: [photoId] });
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

    movePhotos(albumId: string, photoIds: readonly string[], targetAlbumId: string): readonly MoveResult[] {
      const source = requireAlbum(albumId);
      const target = requireAlbum(targetAlbumId);
      const chosen = new Set(photoIds);
      const leaving = source.photos.filter(({ id }) => chosen.has(id));
      const arriving = leaving.map((photo): Photo => {
        const id = createDemoId();
        positions.set(id, positions.size);
        moved.set(photo.id, { albumId: targetAlbumId, photoId: id });
        return { ...photo, id, favorite: false, reactionCount: undefined, commentCount: undefined };
      });
      if (leaving.length) {
        forgetPhotos(leaving);
        changeAlbum(albumId, {
          photos: source.photos.filter(({ id }) => !chosen.has(id)),
          ...(chosen.has(source.coverPhotoId ?? source.photos[0]?.id ?? "") && { coverPhotoId: undefined, coverFraming: centeredCover }),
        });
        changeAlbum(targetAlbumId, { photos: [...target.photos, ...arriving] });
        log.add(albumId, { type: "photos-moved-out", moved: leaving.length, album: { id: target.id, title: target.title } });
        log.add(targetAlbumId, {
          type: "photos-moved-in", photoIds: arriving.map(({ id }) => id), album: { id: source.id, title: source.title },
        });
      }
      return photoIds.map((id): MoveResult => leaving.some((photo) => photo.id === id)
        ? { id, status: "moved" } : { id, status: "skipped", reason: "gone" });
    },

    async findPhoto(albumId: string, photoId: string): Promise<FoundPhoto | undefined> {
      const photo = albums.find(({ id }) => id === albumId)?.photos.find(({ id }) => id === photoId);
      if (photo) return { photo };
      let place: Place | undefined = { albumId, photoId };
      let last: Place | undefined;
      while (place?.photoId && (place = moved.get(place.photoId))) last = place;
      if (!last) return undefined;
      const { albumId: id, photoId: newId } = last;
      return albums.some((album) => album.id === id && album.photos.some((photo) => photo.id === newId)) ? { place: last } : {};
    },

    deleteAlbum(albumId: string): Deletion {
      forgetPhotos(requireAlbum(albumId).photos);
      albums = albums.filter(({ id }) => id !== albumId);
      if (featured === albumId) featured = null;
      forgetBinned((photo) => photo.albumId === albumId);
      log.remove(albumId);
      return { cleanupPending: false };
    },

    setCover(albumId: string, photoId: string): void {
      if (!requireAlbum(albumId).photos.some(({ id }) => id === photoId)) {
        throw new Error("Photo not found in this album.");
      }
      changeAlbum(albumId, { coverPhotoId: photoId, coverFraming: centeredCover });
    },

    async loadCoverFraming(albumId: string): Promise<CoverAdjustment> {
      const album = requireAlbum(albumId);
      const photo = album.photos.find(({ id }) => id === album.coverPhotoId) ?? album.photos[0];
      if (!photo) throw new Error("The album cover is no longer available.");
      return { photoId: photo.id, editVersion: photo.editVersion ?? 0, etag: JSON.stringify(album.coverFraming) ?? "",
        framing: album.coverFraming ?? centeredCover, automatic: centeredCover };
    },

    async saveCoverFraming(albumId: string, basedOn: CoverAdjustment, focus: CoverFocus | null): Promise<void> {
      const album = requireAlbum(albumId);
      const photo = album.photos.find(({ id }) => id === album.coverPhotoId) ?? album.photos[0];
      if (!photo || photo.id !== basedOn.photoId || (photo.editVersion ?? 0) !== basedOn.editVersion ||
          (JSON.stringify(album.coverFraming) ?? "") !== basedOn.etag) throw new Error("The cover changed. Reopen Adjust cover before saving.");
      changeAlbum(albumId, { coverFraming: focus ? { ...focus, mode: "manual" } : centeredCover });
    },

    setPhotoDate(albumId: string, photoIds: readonly string[], date: string): void {
      const chosen = new Set(photoIds);
      changeAlbum(albumId, {
        photos: requireAlbum(albumId).photos.map((photo) => chosen.has(photo.id) ? { ...photo, date } : photo),
      });
    },

    describePhoto(albumId: string, photoId: string, description: Description, version: number): Photo {
      const clean = cleanDescription(description);
      return changePhoto(albumId, photoId, (photo) => {
        if (photo.descriptionVersion !== version) throw new DescriptionConflict(photo);
        return { ...clean, descriptionVersion: version + 1 };
      });
    },

    async editPhoto(albumId: string, photoId: string, edit: PhotoEdit | null, version: number): Promise<Photo> {
      const unchanged = () => {
        const photo = requireAlbum(albumId).photos.find(({ id }) => id === photoId);
        if (!photo) throw new Error("Photo not found in this album.");
        if (photo.editVersion !== version) throw new EditConflict(photo);
        return photo;
      };
      const before = unchanged();
      const next = sameEdit(edit, null) ? null : edit;
      const picture = next && renderEdit ? await renderEdit(before, next) : undefined;
      unchanged();
      const album = requireAlbum(albumId);
      if ((album.coverPhotoId ?? album.photos[0]?.id) === photoId) changeAlbum(albumId, { coverFraming: centeredCover });
      return changePhoto(albumId, photoId, ({ url, unedited }) => ({
        edit: picture ? next : null, editVersion: version + 1,
        url: picture?.url ?? unedited?.url ?? url,
        unedited: picture && { ...picture.unedited, url: unedited?.url ?? url },
        shownWidth: picture?.shown.width, shownHeight: picture?.shown.height,
      }));
    },

    setFavorite(albumId: string, photoId: string, favorite: boolean): void {
      changePhoto(albumId, photoId, () => ({ favorite }));
    },

    favorites: (): readonly FavoritePhoto[] => albums.flatMap(({ id, title, photos }) => photos
      .filter(({ favorite }) => favorite).map((photo) => ({ ...photo, albumId: id, albumTitle: title }))),

    featuredAlbumId: (): string | null => featured,

    featureAlbum(id: string | null): void {
      featured = id && requireAlbum(id).id;
    },

    addUser(albumId: string, input: Omit<User, "id">): AddedUser {
      const { users } = requireAlbum(albumId);
      const email = checkEmail(input.email);
      const known = users.find((user) => user.email.toLowerCase() === email.toLowerCase());
      const name = input.name.trim() || known?.name || email;
      if (known) {
        const { role } = input;
        if (known.id === currentUser.id) throw new ValidationError("email", "You cannot add another membership for yourself.");
        if (role === known.role && name === known.name) throw new AlreadyMember();
        const changed = { ...known, name, role };
        changeAlbum(albumId, { users: users.map((user) => user === known ? changed : user) });
        if (role !== known.role) log.add(albumId, { type: "member-role", person: personOf(changed), role, previousRole: known.role });
        return { ...changed, previousRole: known.role };
      }
      const user: User = {
        id: createDemoId(), name, email, role: input.role,
        pending: input.pending ?? true, addedAt: input.addedAt ?? new Date().toISOString(),
      };
      changeAlbum(albumId, { users: [...users, user] });
      log.add(albumId, { type: "member-added", person: personOf(user), role: user.role });
      return user;
    },

    setRole(albumId: string, userId: string, role: Role): void {
      requireOtherUser(userId, "You cannot change your own role.");
      const user = requireAlbum(albumId).users.find(({ id }) => id === userId);
      if (user && user.role !== role) {
        log.add(albumId, { type: "member-role", person: personOf(user), role, previousRole: user.role });
      }
      changeAlbum(albumId, {
        users: requireAlbum(albumId).users.map((user) =>
          user.id === userId ? { ...user, role } : user,
        ),
      });
    },

    removeUser(albumId: string, userId: string): void {
      requireOtherUser(userId, "You cannot remove yourself.");
      const { users } = requireAlbum(albumId);
      const user = users.find(({ id }) => id === userId);
      if (user) log.add(albumId, { type: "member-removed", person: personOf(user), invited: user.pending });
      changeAlbum(albumId, { users: users.filter((candidate) => candidate !== user) });
    },

    activity(albumId: string): AlbumActivity {
      const { entries, hasOlder } = log.read(albumId, requireAlbum(albumId).photos, binned.filter((photo) => photo.albumId === albumId));
      const named = (other: { readonly id: string }) => {
        const album = albums.find(({ id }) => id === other.id);
        return album ? { id: album.id, title: album.title } : null;
      };
      return { entries: entries.map((entry) => entry.album ? { ...entry, album: named(entry.album) } : entry), hasOlder };
    },

    markActivitySeen: (albumId: string): void => log.see(albumId),

    /** Replaces what was recorded while the album was prepared. Oldest first. */
    setActivity: (albumId: string, entries: readonly SampleEntry[]): void => log.replace(albumId, entries),
  };
}
