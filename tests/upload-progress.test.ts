import assert from "node:assert/strict";
import test from "node:test";
import { createUploadLimit } from "../src/upload-limit.ts";
import { createUploadProgress, type UploadPace } from "../src/upload-progress.ts";
import { createUploadQueue, type UploadItem } from "../src/upload-queue.ts";

interface Upload {
  readonly item: UploadItem;
  readonly send: (bytes: number) => void;
  readonly finish: (problem?: Error) => void;
  sent: number;
  worked: number;
}

/** Photos whose names start with the same word are copies of each other. */
const photo = (name: string, size = 1000) => new File([new Uint8Array(size)], name);
const photos = (total: number, size: (index: number) => number = () => 1000, prefix = "") =>
  Array.from({ length: total }, (_, index) => photo(`${prefix}${index}`, size(index)));

/**
 * The real queue on a clock of its own, with a connection that sends `speed` bytes per second and a server that
 * works on each photo for `work` seconds. With at most three uploads at once, more are never tried.
 */
function gallery({ speed = 1000, work = 1, known = [] as string[], most = 3 } = {}) {
  let now = 0;
  const server = { speed, work };
  const uploads = new Set<Upload>();
  const progress = createUploadProgress(() => now);
  const queue = createUploadQueue({
    limit: createUploadLimit({ most, now: () => now }),
    digest: async (file) => file.name.split(" ")[0],
    find: async (_albumId, digests) => digests.filter((digest) => known.includes(digest))
      .map((digest) => ({ digest, id: digest, name: digest, inBin: false })),
    upload: (item, _file, send) => new Promise<void>((resolve, reject) => {
      const upload = {
        item, send, sent: 0, worked: 0,
        finish(problem?: Error) {
          uploads.delete(upload);
          if (problem) reject(problem);
          else resolve();
        },
      };
      uploads.add(upload);
    }),
    isTransient: (reason) => reason instanceof TypeError,
    onChange: progress.count,
    onSettled() {},
  });
  const turn = () => new Promise<void>((resolve) => { setImmediate(resolve); });

  return {
    queue, progress, server, turn,
    now: () => now / 1000,
    upload: (name: string) => [...uploads].find(({ item }) => item.name === name)!,
    add(files: readonly File[]): readonly UploadItem[] {
      const { items } = queue.add("album", files);
      progress.add(items);
      return items;
    },
    retry(item: UploadItem): void {
      progress.add([item]);
      queue.retry(item);
    },
    uploadAnyway(items: readonly UploadItem[]): void {
      progress.add(items);
      queue.uploadAnyway(items);
    },
    async pass(seconds: number): Promise<void> {
      await turn();
      for (const end = now + 1000 * seconds; now < end;) {
        now += 100;
        const sending = [...uploads].filter(({ item }) => item.stage === "uploading").length;
        for (const upload of uploads) {
          if (upload.item.stage === "uploading") {
            upload.sent += server.speed / 10 / sending;
            upload.send(Math.min(upload.item.size, Math.round(upload.sent)));
          } else if ((upload.worked += 0.1) >= server.work - 0.01) {
            upload.finish();
          }
        }
        await turn();
      }
    },
    sleep(seconds: number): void {
      now += 1000 * seconds;
    },
  };
}

/** Uploads everything, and tells what was shown on the way with the minutes that were really left. */
async function watch({ pass, progress, now }: ReturnType<typeof gallery>) {
  const seen: { at: number; pace: UploadPace }[] = [];
  while (progress.read().active) {
    await pass(0.5);
    const { pace } = progress.read();
    if (pace) seen.push({ at: now(), pace });
  }
  return seen.map(({ at, pace }) => ({ ...pace, at, reallyLeft: (now() - at) / 60 }));
}

const changes = (values: readonly number[]) => values.filter((value, index) => index && value !== values[index - 1]).length;

test("the size of a photo counts once, however often it is sent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { add, retry, upload, turn, progress } = gallery();
  const [first] = add([photo("a", 1000), photo("b", 2000), photo("c", 3000)]);
  const sizes = () => {
    const { bytes: { sent, total }, finished, failed } = progress.read();
    return { sent, total, finished, failed };
  };
  assert.deepEqual(sizes(), { sent: 0, total: 6000, finished: 0, failed: 0 });
  await turn();
  upload("a").send(600);
  upload("b").send(500);
  assert.deepEqual(sizes(), { sent: 1100, total: 6000, finished: 0, failed: 0 });

  upload("b").finish(new TypeError("Busy"));
  await turn();
  t.mock.timers.tick(500);
  await turn();
  assert.deepEqual(sizes(), { sent: 600, total: 6000, finished: 0, failed: 0 }, "an automatic retry starts from zero");
  upload("a").finish(new Error("Full"));
  await turn();
  upload("b").send(2000);
  const { uploading, processing } = progress.read();
  assert.deepEqual({ uploading, processing }, { uploading: 1, processing: 1 }, "the server still works on a photo that is sent");

  upload("b").finish();
  await turn();
  assert.deepEqual(sizes(), { sent: 2000, total: 6000, finished: 2, failed: 1 });
  retry(first);
  await turn();
  assert.deepEqual(sizes(), { sent: 2000, total: 6000, finished: 1, failed: 0 }, "a retried photo is no additional one");
  upload("a").send(1000);
  upload("a").finish();
  upload("c").finish();
  await turn();
  assert.deepEqual(sizes(), { sent: 6000, total: 6000, finished: 3, failed: 0 });
});

test("a retry after everything else is done counts only this photo", async () => {
  const { add, retry, upload, turn, pass, progress } = gallery();
  const [first] = add([photo("a", 1000), photo("b", 2000)]);
  await turn();
  upload("a").finish(new Error("Full"));
  await pass(10);
  assert.equal(progress.read().active, 0);
  retry(first);
  const { total, finished, failed, bytes } = progress.read();
  assert.deepEqual({ total, finished, failed, bytes },
    { total: 1, finished: 0, failed: 0, bytes: { total: 1000, sent: 0, failed: 0 } });
});

test("duplicates leave the totals when they are set aside, and come back when they are uploaded after all", async () => {
  const { add, queue, uploadAnyway, pass, progress } = gallery({ known: ["b", "c", "d"] });
  const [, b, c, d, copy] = add([photo("a", 5000), photo("b", 2000), photo("c", 3000), photo("d", 4000), photo("a copy", 5000)]);
  const totals = () => {
    const { total, duplicates, active, bytes } = progress.read();
    return { total, duplicates, active, size: bytes.total };
  };
  assert.deepEqual(totals(), { total: 5, duplicates: 0, active: 5, size: 19_000 });
  await pass(1);
  assert.deepEqual(totals(), { total: 2, duplicates: 3, active: 2, size: 10_000 }, "the copy waits for its original");
  uploadAnyway([b]);
  assert.deepEqual(totals(), { total: 3, duplicates: 2, active: 3, size: 12_000 });
  queue.skip([c]);
  assert.deepEqual(totals(), { total: 3, duplicates: 2, active: 3, size: 12_000 });
  await pass(20);
  assert.deepEqual(totals(), { total: 2, duplicates: 3, active: 0, size: 7000 });

  uploadAnyway([d]);
  assert.deepEqual(totals(), { total: 1, duplicates: 1, active: 1, size: 4000 }, "only the copy still waits for its review");
  await pass(20);
  queue.skip([copy]);
  assert.deepEqual(totals(), { total: 1, duplicates: 1, active: 0, size: 4000 });
});

test("selections count together until all are done", async () => {
  const { add, pass, progress } = gallery();
  const state = () => {
    const { total, finished, isLarge, bytes } = progress.read();
    return { total, finished, isLarge, size: bytes.total };
  };
  add(photos(15));
  await pass(8.5);
  assert.deepEqual(state(), { total: 15, finished: 6, isLarge: false, size: 15_000 });
  add(photos(10, () => 2000, "more-"));
  assert.deepEqual(state(), { total: 25, finished: 6, isLarge: true, size: 35_000 });
  await pass(60);
  add(photos(2, () => 1000, "last-"));
  assert.deepEqual(state(), { total: 2, finished: 0, isLarge: false, size: 2000 });
});

test("only a large queue has a pace, after 10 photos and 15 seconds", async () => {
  for (const [total, speed] of [[20, 1000], [21, 1000], [30, 250]]) {
    const { add, pass, progress, now } = gallery({ speed });
    add(photos(total));
    let started = 0;
    while (progress.read().active) {
      const { pace, finished } = progress.read();
      if (pace) started ||= now();
      assert.equal(Boolean(pace), total > 20 && finished >= 10 && now() >= 15, `${finished} of ${total} after ${now()} seconds`);
      await pass(0.5);
    }
    assert.equal(started > 0, total > 20);
  }
});

test("a queue stays large when many of its photos are duplicates", async () => {
  const { add, pass, progress } = gallery({ known: Array.from({ length: 20 }, (_, index) => String(index)) });
  add(photos(40));
  assert.equal(progress.read().isLarge, true);
  await pass(16);
  const { total, pace } = progress.read();
  assert.equal(total, 20);
  assert.ok(pace);
});

test("speed and time remaining are close to the truth and do not jump around", async () => {
  // Mostly sending, mostly processing, both, and slow. The first 50 photos are duplicates that wait for their review.
  for (const [speed, work] of [[2000, 1], [50_000, 6], [4000, 3], [300, 0.5]]) {
    const connection = `${speed} bytes per second, ${work} seconds of work`;
    const known = Array.from({ length: 50 }, (_, index) => String(index));
    const site = gallery({ speed, work, known });
    site.add(photos(200, (index) => 1000 + (index * 7919) % 6000));
    const seen = await watch(site);
    const { total, bytes } = site.progress.read();
    assert.equal(total, 150);

    const left = seen.map(({ minutesLeft }) => minutesLeft);
    for (const { at, minutesLeft, reallyLeft } of seen) {
      const allowed = Math.max(1.1, reallyLeft / 4);
      assert.ok(Math.abs(minutesLeft - reallyLeft) <= allowed, `${connection}: ${minutesLeft} instead of ${reallyLeft} minutes after ${at} s`);
    }
    assert.ok(left.every((minutes, index) => !index || minutes <= left[index - 1]), `${connection}: ${left}`);

    const speeds = seen.map(({ bytesPerSecond }) => bytesPerSecond);
    const real = bytes.sent / site.now();
    assert.ok(speeds.every((value) => Math.abs(value - real) < real / 3), `${connection}: ${real} ${speeds}`);
    assert.ok(changes(speeds) < 10, `${connection}: ${changes(speeds)} changes of the speed`);
  }
});

test("the time remaining only gets shorter while the number of simultaneous uploads grows", async () => {
  const site = gallery({ speed: 50_000, work: 6, most: 5 });
  site.add(photos(200));
  const left = (await watch(site)).map(({ minutesLeft }) => minutesLeft);
  assert.ok(left.every((minutes, index) => !index || minutes <= left[index - 1]), String(left));
});

test("the time remaining follows a connection that gets slower", async () => {
  const site = gallery({ speed: 4000 });
  site.add(photos(600, () => 2000));
  await site.pass(60);
  assert.equal(site.progress.read().pace?.minutesLeft, 7);
  site.server.speed = 1000;
  await site.pass(120);
  const { minutesLeft } = site.progress.read().pace!;
  const seen = await watch(site);
  assert.ok(Math.abs(minutesLeft - seen[0].reallyLeft) <= 3, `${minutesLeft} instead of ${seen[0].reallyLeft} minutes`);
});

test("a computer that was asleep does not slow down the pace", async () => {
  const { add, pass, sleep, progress } = gallery({ speed: 2000 });
  add(photos(200, () => 2000));
  await pass(60);
  const before = progress.read().pace!;
  sleep(3600);
  await pass(1);
  const after = progress.read().pace!;
  assert.ok(Math.abs(after.bytesPerSecond - before.bytesPerSecond) < before.bytesPerSecond / 5);
  assert.ok(Math.abs(after.minutesLeft - before.minutesLeft) <= 1);
});

test("a change of one photo looks at no other photo", () => {
  let looks = 0;
  const items = Array.from({ length: 1000 }, () => ({
    size: 1000, sent: 0, attempted: true,
    get stage() {
      looks += 1;
      return "uploading";
    },
  }) as unknown as UploadItem);
  const progress = createUploadProgress(() => 0);
  progress.add(items);
  looks = 0;
  progress.count(items[500]);
  progress.read();
  assert.equal(looks, 1);
});
