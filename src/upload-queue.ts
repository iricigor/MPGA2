import { fileDigest, type Match } from "./duplicates.ts";
import { isHeic } from "./heic.ts";
import type { GalleryStore, KnownPhoto, UploadPosition } from "./store.ts";
import { createUploadLimit, type UploadLimit, type UploadResult } from "./upload-limit.ts";

/** Where a chosen file is on its way into its album. */
export type UploadStage =
  | "queued"
  /** Being read for its fingerprint. */
  | "preparing"
  /** To be compared with the photos of the album. */
  | "checking"
  /** Held back behind an identical file, because only a successful upload makes this one a duplicate. */
  | "waiting"
  /** Not a duplicate, and next in line for an upload. */
  | "ready"
  /** Being sent. */
  | "uploading"
  /** Sent completely, and the server still works on it. */
  | "processing"
  | "uploaded"
  /** Set aside until the user reviews it. */
  | "duplicate"
  /** A duplicate that was reviewed and not uploaded. */
  | "skipped"
  | "failed";

/** How many files are in each stage. */
export type UploadCounts = Readonly<Record<UploadStage, number>>;

export const noFiles: UploadCounts = {
  queued: 0, preparing: 0, checking: 0, waiting: 0, ready: 0, uploading: 0, processing: 0,
  uploaded: 0, duplicate: 0, skipped: 0, failed: 0,
};

const active: ReadonlySet<UploadStage> = new Set<UploadStage>([
  "queued", "preparing", "checking", "waiting", "ready", "uploading", "processing",
]);

/** Whether the queue still has something to do for a file in this stage. */
export const isActive = (stage: UploadStage): boolean => active.has(stage);

export const countActive = (counts: UploadCounts): number => [...active].reduce((total, stage) => total + counts[stage], 0);

export interface UploadItem {
  readonly albumId: string;
  readonly name: string;
  /** In bytes. */
  readonly size: number;
  /** How many of these bytes the current attempt has sent. */
  readonly sent: number;
  readonly position: UploadPosition;
  /** Let go when it is no longer needed: a pasted picture exists only in memory. */
  readonly file?: File;
  /** Empty until the file was read, and when it cannot be read. */
  readonly digest: string;
  readonly stage: UploadStage;
  /** What a duplicate is identical to. */
  readonly match?: Match;
  /** Why it failed, or what else there is to say about its stage. */
  readonly note: string;
  /** Whether an upload of it was ever started. */
  readonly attempted: boolean;
}

/** Files that were chosen together. */
export interface UploadSelection {
  readonly albumId: string;
  readonly items: readonly UploadItem[];
  readonly counts: UploadCounts;
}

export interface UploadQueueOptions {
  /** Larger files fail without being read. */
  readonly sizeLimit?: number;
  /** How many photos may upload at once. All selections and retries share it. */
  readonly limit?: UploadLimit;
  readonly digest?: (file: File) => Promise<string>;
  readonly find: GalleryStore["findPhotos"];
  /** Tries once to store a file. It may tell how many bytes it has sent. */
  readonly upload: (item: UploadItem, file: File, onSent: (bytes: number) => void) => Promise<unknown>;
  /** Whether an upload that failed for this reason is worth another attempt. */
  readonly isTransient?: (reason: unknown) => boolean;
  /** Runs for every new stage, and also when a file stays in its stage but more of it was sent or its note is new. */
  readonly onChange: (item: UploadItem, previous: UploadStage) => void;
  /** Runs each time that the queue has nothing left to do for a selection. */
  readonly onSettled: (selection: UploadSelection) => void;
}

/** How many files may be fingerprinted before it is their turn. HEIC photos are counted on their own. */
const lookAhead = 12;
/** Enough files for one duplicate check while others are ready for their upload. */
const checkSize = 6;
/** How often an upload is repeated before the photo counts as failed. */
const mostRetries = 2;

type Item = { -readonly [Key in keyof UploadItem]: UploadItem[Key] } & {
  /** Unknown until the queue has looked at the file. */
  heic?: boolean;
  retries: number;
  readonly selection: {
    readonly albumId: string;
    readonly items: readonly Item[];
    readonly counts: Record<UploadStage, number>;
  };
};

/** The photo ID ends with the position it was uploaded with (api/photos.js). */
const isStored = ({ position: { batch, index } }: Item, photo: KnownPhoto) =>
  !photo.inBin && photo.id.endsWith(`${String(index).padStart(9, "0")}-${batch}`);

const isCopy = (one: Item, other: Item) =>
  one !== other && one.digest !== "" && one.digest === other.digest && one.albumId === other.albumId;

const isTimeout = (reason: unknown) => reason instanceof DOMException && reason.name === "TimeoutError";

/**
 * Uploads files in the order they were chosen. Each file is read shortly before its turn, so that even a large
 * selection starts right away. Duplicates are set aside, and the rest carries on.
 *
 * HEIC photos upload one at a time, because the server needs a lot of memory for each. Others go past those that wait.
 */
export function createUploadQueue({
  sizeLimit = Infinity, limit = createUploadLimit(), digest = fileDigest, find, upload, isTransient = () => false, onChange, onSettled,
}: UploadQueueOptions) {
  /** Every file that is not done yet. Files that are dropped leave it, and nothing more happens to them. */
  let line = new Set<Item>();
  /** The files that take up one of the allowed uploads: they are on their way, or were until just before their next attempt. */
  const uploading = new Set<Item>();
  let reading = false;
  let comparing = false;
  let scheduled = false;

  const at = (...stages: UploadStage[]) => [...line].filter((item) => stages.includes(item.stage));

  function set(item: Item, stage: UploadStage, change: Partial<Pick<Item, "match" | "note" | "attempted">> = {}): void {
    const previous = item.stage;
    const { counts } = item.selection;
    counts[previous]--;
    counts[stage]++;
    // Another attempt sends the whole file again.
    const sent = stage === "processing" || stage === "uploaded" ? item.size : 0;
    Object.assign(item, { stage, note: "", sent }, change);
    if (!isActive(stage)) line.delete(item);
    if (stage === "uploaded" || stage === "skipped") item.file = undefined;
    onChange(item, previous);
    if (isActive(previous) && !countActive(counts)) onSettled(item.selection);
  }

  function progress(item: Item, bytes: number): void {
    if (item.stage !== "uploading" && item.stage !== "processing" || !line.has(item)) return;
    const stage = bytes < item.size ? "uploading" : "processing";
    // An attempt may have to send the file twice, and then goes back to uploading.
    if (item.stage !== stage) set(item, stage);
    if (stage === "processing") return;
    item.sent = bytes;
    onChange(item, stage);
  }

  function advance(): void {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      startUploads();
      const queued = at("queued");
      const unchecked = at("checking");
      const ready = at("ready");
      const ahead = [...unchecked, ...ready, ...at("waiting")];
      const count = (items: readonly Item[], heic?: boolean) => items.filter((item) => item.heic === heic).length;

      const canReadHeic = count(ahead, true) < lookAhead;
      const next = count(ahead, false) < lookAhead ? queued.find(({ heic }) => !heic || canReadHeic) : undefined;
      if (next && !reading) void (next.heic === undefined ? look(next) : prepare(next));

      // Checking a few files together saves requests, as long as no upload has to wait for it.
      const isUrgent = ({ attempted, heic }: Item) => attempted || count(ready, heic) < limit.allowed;
      if (unchecked.length && !comparing &&
          (unchecked.length >= checkSize || !queued.length && !reading || unchecked.some(isUrgent))) {
        void check(unchecked.filter(({ albumId }) => albumId === unchecked[0].albumId));
      }
    });
  }

  async function look(item: Item): Promise<void> {
    reading = true;
    item.heic = await isHeic(item.file!);
    reading = false;
    advance();
  }

  async function prepare(item: Item): Promise<void> {
    reading = true;
    set(item, "preparing");
    item.digest = await digest(item.file!);
    reading = false;
    // A file that cannot be read has nothing to compare; its upload tells what is wrong.
    if (line.has(item)) set(item, item.digest ? "checking" : "ready");
    advance();
  }

  async function check(items: readonly Item[]): Promise<void> {
    comparing = true;
    const underWay = [...line];
    let known: readonly KnownPhoto[] = [];
    try {
      known = await find(items[0].albumId, [...new Set(items.map((item) => item.digest))]);
    } catch {
      // Not knowing the duplicates is no reason to keep photos from being uploaded.
    }
    const photos = new Map(known.map((photo) => [photo.digest, photo]));
    for (const item of items) {
      if (line.has(item)) decide(item, photos.get(item.digest), underWay);
    }
    comparing = false;
    advance();
  }

  function decide(item: Item, photo: KnownPhoto | undefined, underWay: readonly Item[]): void {
    // An earlier attempt stored it after all, and only the answer got lost.
    if (photo && isStored(item, photo)) return set(item, "uploaded");
    // The check may have been answered before one of the files under way was stored.
    const copy = [...item.selection.items, ...underWay].find((other) => other.stage === "uploaded" && isCopy(item, other));
    if (copy && !photo?.inBin) return set(item, "duplicate", { match: { file: copy.name } });
    if (photo) return set(item, "duplicate", { match: { photo } });
    const first = at("ready", "uploading", "processing").some((other) => isCopy(item, other));
    set(item, first ? "waiting" : "ready");
  }

  function startUploads(): void {
    for (const item of at("ready")) {
      if (uploading.size >= limit.allowed) return;
      const mustWait = item.heic && [...uploading].some(({ heic }) => heic);
      if (!mustWait && !uploading.has(item)) void send(item);
    }
  }

  async function send(item: Item): Promise<void> {
    uploading.add(item);
    set(item, "uploading", { attempted: true, note: item.note });
    const ended = limit.start(item.size);
    let result: UploadResult = "stored";
    let problem = "";
    let isWorthRetrying = false;
    try {
      await upload(item, item.file!, (bytes) => progress(item, bytes));
    } catch (error) {
      problem = error instanceof Error ? error.message : "Upload failed.";
      isWorthRetrying = isTransient(error);
      // A file that cannot be read, or that fails again and again, may be the reason itself.
      result = isTimeout(error) ? "timeout" : isWorthRetrying && item.digest && !item.retries ? "unavailable" : "rejected";
    }
    const again = line.has(item) && isWorthRetrying && item.retries < mostRetries;
    if (again) {
      item.retries++;
      set(item, "ready", { note: `Retrying (${item.retries}/${mostRetries})` });
    } else if (line.has(item)) {
      finish(item, result === "stored" ? undefined : problem);
    }
    ended(result, [...line].reduce((largest, { size }) => Math.max(largest, size), 0));
    // It takes up its place meanwhile. Otherwise a short outage would let all the other photos fail as well.
    if (again) await new Promise((resolve) => setTimeout(resolve, 500 * item.retries));
    uploading.delete(item);
    advance();
  }

  function finish(item: Item, problem: string | undefined): void {
    const copies = at("waiting").filter((other) => isCopy(item, other));
    if (problem === undefined) set(item, "uploaded");
    else set(item, "failed", { note: problem });
    for (const copy of copies) {
      if (problem === undefined) set(copy, "duplicate", { match: { file: item.name } });
      // Checked once more, because the server may have stored the photo and only its answer got lost.
      else set(copy, "checking");
    }
  }

  return {
    /** Nothing changes before the caller had time to show the files. */
    add(albumId: string, files: readonly File[]): UploadSelection {
      const batch = crypto.randomUUID();
      const items: Item[] = [];
      const counts = { ...noFiles };
      const selection = { albumId, items, counts };
      files.forEach((file, index) => {
        const tooLarge = file.size > sizeLimit;
        const item: Item = {
          albumId, name: file.name, size: file.size, sent: 0, position: { batch, index }, digest: "", attempted: false, retries: 0, selection,
          ...(tooLarge ? { stage: "failed", note: `Photos must be at most ${sizeLimit / 1_000_000} MB.` }
            : { stage: "queued", note: "", file }),
        };
        items.push(item);
        counts[item.stage]++;
        if (!tooLarge) line.add(item);
      });
      if (!countActive(counts)) queueMicrotask(() => onSettled(selection));
      advance();
      return selection;
    },

    /** Tries a failed file again, before the files that are still queued. */
    retry(item: UploadItem): void {
      const failed = item as Item;
      if (failed.stage !== "failed" || !failed.file) return;
      failed.retries = 0;
      if (!failed.digest) failed.heic = undefined;
      line = new Set([failed, ...line]);
      // The user already decided about a duplicate that was uploaded anyway.
      set(failed, failed.match ? "ready" : failed.digest ? "checking" : "queued");
      advance();
    },

    /** Uploads duplicates after all. */
    uploadAnyway(items: readonly UploadItem[]): void {
      for (const item of items as readonly Item[]) {
        if (item.stage !== "duplicate") continue;
        line.add(item);
        set(item, "ready");
      }
      advance();
    },

    /** Leaves duplicates out for good. It can be repeated to say what else became of them. */
    skip(items: readonly UploadItem[], note = ""): void {
      for (const item of items as readonly Item[]) {
        if (item.stage === "duplicate" || item.stage === "skipped") set(item, "skipped", { note });
      }
    },

    /** Forgets files, for instance when their album is gone. An upload that already started is not stopped. */
    drop(unwanted: (item: UploadItem) => boolean): void {
      for (const item of line) {
        if (unwanted(item)) line.delete(item);
      }
      advance();
    },
  };
}
