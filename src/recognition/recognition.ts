import type { FaceArea } from "../face-areas.ts";
import type { PersonName } from "../faces.ts";
import type { Deletion } from "../store.ts";

/** What the service says about recognition in an album. */
export interface RecognitionOptions {
  /** The models and preparation steps whose results the service accepts. */
  readonly version: string;
  /** An Admin turned recognition on for this album. */
  readonly on: boolean;
}

/** What a device calculated for one face of the unedited photo. */
export interface ScannedFace {
  readonly area: FaceArea;
  /** 128 numbers from -127 to 127, which are only ever compared with each other. */
  readonly data: Int8Array;
}

export interface RecognizedFace {
  readonly id: string;
  /** Where the face is in the photo as members see it, or null if an edit cropped it out. */
  readonly area: FaceArea | null;
  readonly data: Int8Array;
  /** Whom a member named here, or null. */
  readonly personId: string | null;
  /** People who this face is not, according to a member. */
  readonly rejected: readonly string[];
}

export interface RecognizedPhoto {
  readonly photoId: string;
  /** The edit that the areas belong to. */
  readonly editVersion: number;
  readonly faces: readonly RecognizedFace[];
}

export interface FaceKey {
  readonly photoId: string;
  readonly id: string;
}

export interface Recognized {
  /** Every scanned photo, including those without faces. */
  readonly photos: readonly RecognizedPhoto[];
  readonly people: readonly PersonName[];
}

export interface PendingScans {
  readonly photoIds: readonly string[];
  /** Whether this person may scan any photo of the album, also one that is scanned already. Missing with older services. */
  readonly canScan?: boolean;
}

/** What became of the chosen faces. */
export interface NamingResult {
  readonly done: readonly FaceKey[];
  readonly skipped: readonly (FaceKey & { readonly reason: string })[];
  /** Whom the name belongs to, when at least one face has it now. */
  readonly person: PersonName | null;
}

/** Face data of one album, for those who may tag people in it. */
export interface FaceRecognition {
  /** Turning it off deletes all face data; the names that people gave stay. */
  switch(albumId: string, on: boolean): Promise<Deletion>;
  read(albumId: string): Promise<Recognized>;
  /** The photos that this person may scan and nobody has scanned yet. */
  pending(albumId: string): Promise<PendingScans>;
  /** Stores a scan, unless another device was faster. */
  save(albumId: string, photoId: string, faces: readonly ScannedFace[]): Promise<RecognizedPhoto>;
  /** Gives the faces a name. Names that someone gave before stay as they are. */
  name(albumId: string, name: string, faces: readonly FaceKey[]): Promise<NamingResult>;
  /** Remembers that the faces are not this person, who can be in another album. */
  reject(albumId: string, personId: string, faces: readonly FaceKey[], personAlbumId?: string): Promise<NamingResult>;
}