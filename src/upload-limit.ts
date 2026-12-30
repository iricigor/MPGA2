/**
 * The most photos that upload at once. The API answers only over HTTP/1.1, and a browser opens at most six connections
 * to one server that way. Six uploads would leave none for anything else: no album opens, and the search for
 * duplicates gives up. The rule below also works with a higher number, and is tested with up to 8.
 */
export const mostUploads = 5;

/** How many milliseconds sending and processing one photo may take. */
export const uploadTimeout = 180_000;

/** How an upload ended. "unavailable" stands for every other reason that may be gone soon, like a busy server. */
export type UploadResult = "stored" | "timeout" | "unavailable" | "rejected";

const atFirst = 3;
/** For at least this long the speed is measured before one more upload is tried, and then with it. */
const trial = 15_000;
/** The same after the number went down, or could not go any lower. */
const rest = 60_000;
/** Fewer photos per simultaneous upload say little, because their sizes differ. */
const enoughPhotos = 4;
/** How much faster one more upload has to make all of them together. */
const worthwhile = 1.1;

export interface UploadLimit {
  /** How many photos may upload at once right now. */
  readonly allowed: number;
  /** Tells that an upload starts. The answer is to be called when it ended, with the size of the largest photo left. */
  start(size: number): (result: UploadResult, largest: number) => void;
}

/**
 * Finds out how many photos should upload at once. One more is allowed for as long as that makes a real difference,
 * and fewer when uploads fail for a reason that has nothing to do with the photo.
 */
export function createUploadLimit({ most = mostUploads, now = () => performance.now() }: {
  readonly most?: number;
  readonly now?: () => number;
} = {}): UploadLimit {
  let allowed = Math.min(atFirst, most);
  let underWay = 0;
  /** Goes up with each change of the number, so that an upload knows whether it started before. */
  let round = 0;
  let lowered = { round: 0, at: -Infinity };
  /** The speed in bytes per millisecond before the latest upload was added, for as long as that is a trial. */
  let before: number | undefined;
  let wait = trial;
  /** What was stored since the measurement began, and how many uploads were under way, multiplied by the time. */
  let measured: { since: number; photos: number; bytes: number; load: number } | undefined;
  let seen = now();

  function passTime(): number {
    const time = now();
    if (measured) measured.load += underWay * (time - seen);
    return seen = time;
  }

  const measure = () => {
    measured = { since: seen, photos: 0, bytes: 0, load: 0 };
  };

  function change(to: number): void {
    round++;
    if (to <= allowed) lowered = { round, at: seen };
    wait = to <= allowed ? rest : trial;
    allowed = to;
    measured = undefined;
  }

  function judge({ since, bytes, load }: NonNullable<typeof measured>, largest: number): void {
    const time = seen - since;
    // With fewer uploads than allowed, for instance at the end of a selection, there is nothing to compare.
    if (load / time < allowed - 0.5) return measure();
    const speed = bytes / time;
    if (before !== undefined && speed < before * worthwhile) {
      before = undefined;
      return change(allowed - 1);
    }
    // More uploads make each one slower, and none of them may come near its time limit.
    const canGrow = allowed < most && largest * (allowed + 1) / speed <= uploadTimeout / 2;
    before = canGrow ? speed : undefined;
    if (canGrow) change(allowed + 1);
    else measure();
  }

  return {
    get allowed() {
      return allowed;
    },

    start(size) {
      passTime();
      underWay++;
      const startedIn = round;
      return (result, largest) => {
        passTime();
        underWay--;
        if (result === "timeout" || result === "unavailable") {
          // Uploads that were already under way don't tell whether the lower number is low enough.
          if (startedIn < lowered.round || seen - lowered.at < trial) return;
          before = undefined;
          // A photo has only a few attempts, and each timeout costs minutes.
          change(Math.max(1, result === "timeout" ? Math.floor(allowed / 2) : allowed - 1));
        } else if (result === "stored") {
          if (measured) {
            measured.photos++;
            measured.bytes += size;
            if (seen - measured.since >= wait && measured.photos >= enoughPhotos * allowed) judge(measured, largest);
          } else if (startedIn === round) {
            // What is stored earlier was still sent along with a different number of uploads.
            measure();
          }
        }
      };
    },
  };
}
