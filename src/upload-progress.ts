import { countActive, isActive, noFiles } from "./upload-queue.ts";
import type { UploadItem, UploadStage } from "./upload-queue.ts";

/** Up to this many photos, a number of photos is all there is to know. */
const smallQueue = 20;
/** The first photos say too little about the others. */
const minPhotos = 10;
const minSeconds = 15;
/** The pace is that of the last two minutes, and of ten photos when they took longer. */
const lookBack = 120;
/** Over how many seconds a change of the pace is spread, because photos are often done several at a time. */
const smoothing = 15;
/** Longer without any change means that the computer was asleep. */
const longestGap = 10;

export interface UploadPace {
  readonly bytesPerSecond: number;
  readonly photosPerMinute: number;
  /** Until everything is sent and processed. Zero when it takes less than a minute. */
  readonly minutesLeft: number;
}

export interface UploadProgress {
  /** Duplicates are set aside, so they are none of the photos to upload. */
  readonly total: number;
  /** Uploaded or failed. */
  readonly finished: number;
  readonly failed: number;
  readonly duplicates: number;
  readonly active: number;
  readonly uploading: number;
  readonly processing: number;
  /** Of the original files. A photo that failed counts as not sent. */
  readonly bytes: { readonly total: number; readonly sent: number; readonly failed: number };
  /** Whether no upload could start so far. */
  readonly isPreparing: boolean;
  readonly isLarge: boolean;
  /** For large queues only, and not before enough photos are done. */
  readonly pace?: UploadPace;
}

/** Leaves out small changes, so that a number does not flicker. */
const steady = (shown: number | undefined, value: number): number =>
  shown !== undefined && Math.abs(value - shown) <= shown / 20 ? shown : value;

/** Longer times are rounded more, and a new one is shown only when it is clearly reached. */
function steadyMinutes(shown: number | undefined, minutes: number): number {
  if (minutes < 1 || shown === 0 && minutes < 1.5) return 0;
  const step = minutes < 10 ? 1 : minutes < 20 ? 2 : minutes < 60 ? 5 : minutes < 300 ? 15 : 60;
  return shown && Math.abs(minutes - shown) <= 0.75 * step ? shown : Math.round(minutes / step) * step;
}

/** What happened since the first upload. */
interface Totals {
  /** Uploaded or failed. */
  readonly photos: number;
  /** All bytes that were sent, also those that had to be sent again. */
  readonly sent: number;
  /** Bytes that do not need to be sent any more. */
  readonly settled: number;
  readonly seconds: number;
  /** Seconds of each photo, so three photos that are sent for one second make three. */
  readonly sending: number;
  readonly processing: number;
}

const nothing: Totals = { photos: 0, sent: 0, settled: 0, seconds: 0, sending: 0, processing: 0 };

type Counted = Readonly<Pick<UploadItem, "stage" | "sent">>;

const isUnderWay = (stage: UploadStage) => stage === "uploading" || stage === "processing";

/**
 * Measures how far the photos of one or more selections are. Each change of a photo only replaces what this photo
 * counted for before, so it takes the same time in a queue of any length.
 */
export function createUploadProgress(now: () => number = () => performance.now()) {
  const counted = new Map<UploadItem, Counted>();
  const counts = { ...noFiles };
  const bytes = { total: 0, sent: 0, failed: 0 };
  let hasBegun = false;
  let isLarge = false;
  let totals = nothing;
  /** The totals when each of the last photos was done. The pace is what happened since the first of them. */
  let marks = [nothing];
  /** The pace before it is rounded, with the seconds in total until everything is done. */
  let smooth: { readonly seconds: number; readonly speed: number; readonly rate: number; readonly end: number } | undefined;
  let shown: UploadPace | undefined;
  let time = 0;

  const unsent = () => bytes.total - bytes.sent - bytes.failed;

  function weigh({ size }: UploadItem, { stage, sent }: Counted, sign: 1 | -1): void {
    counts[stage] += sign;
    if (stage === "duplicate" || stage === "skipped") return;
    bytes.total += sign * size;
    bytes.sent += sign * sent;
    if (stage === "failed") bytes.failed += sign * size;
  }

  /** Counts the time until now, from the first upload on and only while there is something to do. */
  function passTime(): void {
    const seconds = Math.min((now() - time) / 1000, longestGap);
    time = now();
    if (!hasBegun || !countActive(counts)) return;
    totals = {
      ...totals,
      seconds: totals.seconds + seconds,
      sending: totals.sending + seconds * counts.uploading,
      processing: totals.processing + seconds * counts.processing,
    };
  }

  function remove(items: Iterable<UploadItem>): void {
    passTime();
    for (const item of items) {
      const before = counted.get(item);
      if (before) weigh(item, before, -1);
      counted.delete(item);
    }
    smooth = undefined;
  }

  function startOver(): void {
    hasBegun = false;
    isLarge = false;
    totals = nothing;
    marks = [nothing];
    smooth = undefined;
    shown = undefined;
  }

  function measurePace(active: number): UploadPace | undefined {
    if (!isLarge || totals.photos < minPhotos || totals.seconds < minSeconds) return undefined;
    const { seconds } = totals;
    const recent = (key: keyof Totals) => totals[key] - marks[0][key];
    const sending = recent("sending");
    const processing = recent("processing");
    // Sending takes its time for each byte, and processing for each photo.
    const left = recent("seconds") / (sending + processing || 1) *
      (sending * unsent() / Math.max(1, recent("settled")) + processing * active / recent("photos"));
    const next = { seconds, speed: recent("sent") / recent("seconds"), rate: recent("photos") / recent("seconds"), end: seconds + left };
    if (smooth) {
      const kept = Math.exp((smooth.seconds - seconds) / smoothing);
      for (const key of ["speed", "rate", "end"] as const) next[key] += kept * (smooth[key] - next[key]);
    }
    smooth = next;
    return {
      bytesPerSecond: steady(shown?.bytesPerSecond, next.speed),
      photosPerMinute: steady(shown?.photosPerMinute, 60 * next.rate),
      minutesLeft: steadyMinutes(shown?.minutesLeft, (next.end - seconds) / 60),
    };
  }

  return {
    /** Counts these photos with those still under way, or starts over when there are none. Tells whether it did. */
    add(items: readonly UploadItem[]): boolean {
      const isNew = !countActive(counts);
      if (isNew) {
        // Duplicates still wait for their review.
        remove([...counted.keys()].filter(({ stage }) => stage !== "duplicate"));
        startOver();
      }
      passTime();
      smooth = undefined;
      for (const item of items) {
        if (counted.has(item)) continue;
        const { stage, sent } = item;
        counted.set(item, { stage, sent });
        weigh(item, { stage, sent }, 1);
      }
      return isNew;
    },

    /** Follows a change of one photo. Photos that were not added are left out. */
    count(item: UploadItem): void {
      const before = counted.get(item);
      if (!before) return;
      passTime();
      const unsentBefore = unsent();
      const { stage, sent, attempted } = item;
      counted.set(item, { stage, sent });
      weigh(item, before, -1);
      weigh(item, { stage, sent }, 1);
      if (stage === "ready" || attempted && isActive(stage)) hasBegun = true;
      if (!isUnderWay(before.stage)) return;
      const isDone = !isActive(stage);
      totals = {
        ...totals,
        photos: totals.photos + (isDone ? 1 : 0),
        sent: totals.sent + Math.max(0, sent - before.sent),
        // Negative for a new attempt, which has to send everything again.
        settled: totals.settled + unsentBefore - unsent(),
      };
      if (!isDone) return;
      marks.push(totals);
      while (marks[1].seconds < totals.seconds - lookBack && totals.photos - marks[1].photos >= minPhotos) marks.shift();
    },

    remove,

    clear(): void {
      remove([...counted.keys()]);
      startOver();
    },

    /** What to show now. */
    read(): UploadProgress {
      passTime();
      const active = countActive(counts);
      const duplicates = counts.duplicate + counts.skipped;
      const total = counted.size - duplicates;
      // It stays large when many of its photos turn out to be duplicates.
      if (total > smallQueue) isLarge = true;
      shown = measurePace(active);
      return {
        total, finished: total - active, failed: counts.failed, duplicates, active,
        uploading: counts.uploading, processing: counts.processing, bytes: { ...bytes },
        isPreparing: active > 0 && active === total && !hasBegun, isLarge, pace: shown,
      };
    },
  };
}
