import { countActive, isActive, noFiles } from "./upload-queue.ts";
import type { UploadItem, UploadStage } from "./upload-queue.ts";

/** Up to this many photos, a number of photos is all there is to know. */
const smallQueue = 20;
/** The first photos say too little about the others. */
const minPhotos = 10;
const minSeconds = 15;
/** How many photos the estimate looks back. More are steadier, and fewer notice sooner that something changed. */
const lookBack = 50;
/** For how many seconds the speed remembers what was sent. */
const speedMemory = 30;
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

/** An average per second that forgets slowly: after `memory` seconds, about a third of an amount still counts. */
export function createRate(memory: number) {
  let amount = 0;
  let seconds = 0;
  return {
    add(value: number): void {
      amount += value;
    },
    pass(passed: number): void {
      const kept = Math.exp(-passed / memory);
      amount *= kept;
      seconds = seconds * kept + memory * (1 - kept);
    },
    perSecond: (): number => seconds ? amount / seconds : 0,
  };
}

/** Leaves out small changes, so that a number does not flicker. */
const steady = (shown: number | undefined, value: number): number =>
  shown !== undefined && Math.abs(value - shown) <= shown / 20 ? shown : value;

/** Longer times are rounded more, and a new one is shown only when it is clearly reached. */
function steadyMinutes(shown: number | undefined, minutes: number): number {
  if (minutes < 1 || shown === 0 && minutes < 1.5) return 0;
  const step = minutes < 10 ? 1 : minutes < 60 ? 5 : minutes < 300 ? 15 : 60;
  return shown && Math.abs(minutes - shown) <= 0.75 * step ? shown : Math.round(minutes / step) * step;
}

/** Everything since the first upload. */
interface Totals {
  readonly photos: number;
  readonly bytes: number;
  readonly seconds: number;
  /** Seconds of each photo, so three photos that are sent for one second make three. */
  readonly sending: number;
  readonly processing: number;
}

const nothing: Totals = { photos: 0, bytes: 0, seconds: 0, sending: 0, processing: 0 };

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
  let speed = createRate(speedMemory);
  let totals = nothing;
  /** The totals when each of the last photos was done, after those they are compared with. */
  let marks = [nothing];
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
    speed.pass(seconds);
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
  }

  function startOver(): void {
    hasBegun = false;
    isLarge = false;
    speed = createRate(speedMemory);
    totals = nothing;
    marks = [nothing];
    shown = undefined;
  }

  function measurePace(active: number): UploadPace | undefined {
    if (!isLarge || totals.photos < minPhotos || totals.seconds < minSeconds) return undefined;
    const recent = (key: keyof Totals) => totals[key] - marks[0][key];
    const sending = recent("sending");
    const processing = recent("processing");
    // Sending takes its time for each byte, and processing for each photo.
    const seconds = recent("seconds") / (sending + processing || 1) *
      (sending * unsent() / Math.max(1, recent("bytes")) + processing * active / recent("photos"));
    return {
      bytesPerSecond: steady(shown?.bytesPerSecond, speed.perSecond()),
      photosPerMinute: steady(shown?.photosPerMinute, 60 * recent("photos") / recent("seconds")),
      minutesLeft: steadyMinutes(shown?.minutesLeft, seconds / 60),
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
      speed.add(Math.max(0, sent - before.sent));
      // What a new attempt sends again is no progress.
      totals = { ...totals, bytes: totals.bytes + unsentBefore - unsent() };
      if (isActive(stage)) return;
      totals = { ...totals, photos: totals.photos + 1 };
      marks = [...marks, totals].slice(-1 - lookBack);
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
