import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createUploadLimit, mostUploads, uploadTimeout } from "../src/upload-limit.ts";
import { createUploadQueue } from "../src/upload-queue.ts";

/** What the photos of an import meet. All sizes are in kilobytes, so a byte of a test file stands for 1,000. */
interface Conditions {
  /** Kilobytes per second that the connection sends in total, after so many seconds. */
  readonly speed: (at: number) => number;
  /** How much of it a single upload gets at most. This is why more of them can be faster. */
  readonly share?: number;
  /** For how many seconds the server works on each photo. */
  readonly work?: number;
  /** What the server answers in the end, if it didn't store the photo. */
  readonly problem?: (at: number, name: string) => Error | undefined;
}

const busy = new Error("Busy");
const damaged = new Error("Damaged");
const isHeic = (name: string) => name.startsWith("HEIC");

/** Photos of 2 to 8 MB, the same ones for the same seed. */
function photos(total: number, { heic = () => false, seed = 1 }: { heic?: (index: number) => boolean; seed?: number } = {}): File[] {
  let state = seed;
  return Array.from({ length: total }, (_, index) => {
    state = state * 48_271 % 2_147_483_647;
    const start = heic(index) ? "\0\0\0\x14ftypheic\0\0\0\0mif1" : "JPEG";
    return new File([start, new Uint8Array(2000 + state % 6000)], `${heic(index) ? "HEIC" : "JPEG"} ${index}`);
  });
}

/** Imports photos with the real queue over a simulated connection. Without `most`, three upload at once, as in earlier versions. */
async function run(t: TestContext, files: readonly File[], { speed, share = Infinity, work = 2, problem }: Conditions, most?: number) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const limit = most ? createUploadLimit({ most, now: Date.now }) : { allowed: 3, start: () => () => {} };
  const uploads = new Set<{ name: string; left: number; work: number; started: number; end: (problem?: Error) => void }>();
  const numbers = [{ at: 0, allowed: limit.allowed }];
  let timeouts = 0;
  let isDone = false;
  const queue = createUploadQueue({
    limit,
    digest: async ({ name }) => name,
    find: async () => [],
    upload: ({ name, size }) => new Promise<void>((resolve, reject) => {
      const upload = {
        name, left: size, work: 1000 * work, started: Date.now(),
        end(reason?: Error) {
          uploads.delete(upload);
          if (reason) reject(reason);
          else resolve();
        },
      };
      uploads.add(upload);
      assert.ok(uploads.size <= limit.allowed);
      assert.ok([...uploads].filter((other) => isHeic(other.name)).length <= 1, "one HEIC at a time");
    }),
    isTransient: (reason) => reason !== damaged,
    onChange() {},
    onSettled: () => { isDone = true; },
  });
  const { counts } = queue.add("album", files);
  while (!isDone) {
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => { setImmediate(resolve); });
    assert.ok(limit.allowed >= 1 && limit.allowed <= (most ?? 3), `${limit.allowed} at a time`);
    if (limit.allowed !== numbers.at(-1)!.allowed) numbers.push({ at: Date.now() / 1000, allowed: limit.allowed });

    const sending = [...uploads].filter(({ left }) => left > 0).length;
    const rate = Math.min(share, speed(Date.now() / 1000) / sending) / 1000;
    const step = Math.ceil(Math.min(500, ...[...uploads].map(({ left, work, started }) =>
      Math.min(left > 0 ? left / rate : work, started + uploadTimeout - Date.now()))));
    t.mock.timers.tick(step);
    for (const upload of uploads) {
      if (upload.left > 0) upload.left -= rate * step;
      else upload.work -= step;
      if (Date.now() - upload.started >= uploadTimeout) {
        timeouts++;
        upload.end(new DOMException("Too slow", "TimeoutError"));
      } else if (upload.left <= 0 && upload.work <= 0) {
        upload.end(problem?.(Date.now() / 1000, upload.name));
      }
    }
  }
  const seconds = Date.now() / 1000;
  t.mock.timers.reset();
  return { seconds, timeouts, failed: counts.failed, numbers };
}

/** A connection that isn't full with eight uploads, because each one gets only a part of it. */
const fast: Conditions = { speed: () => 100_000, share: 1000 };
const values = (numbers: readonly { allowed: number }[]) => numbers.map(({ allowed }) => allowed);

test("on a fast connection the number rises step by step, as far as it may", async (t) => {
  const files = photos(300);
  const before = await run(t, files, fast);
  for (const most of [8, mostUploads]) {
    const { seconds, numbers } = await run(t, files, fast, most);
    const rise = numbers.slice(0, most - 2);
    assert.deepEqual(values(rise), [3, 4, 5, 6, 7, 8].slice(0, most - 2));
    assert.ok(rise.every(({ at }, index) => !index || at - rise[index - 1].at >= 15), JSON.stringify(rise));
    assert.ok(seconds < 0.7 * before.seconds, `${seconds} s with up to ${most}, and ${before.seconds} s with three`);
  }
});

test("the number settles where one more makes no real difference", async (t) => {
  // Between four and five uploads fill this connection.
  const { numbers } = await run(t, photos(600), { speed: () => 4000, share: 1000, work: 0.5 }, 8);
  assert.ok(numbers.length > 8);
  numbers.slice(2).forEach(({ at, allowed }, index, settled) => {
    assert.equal(allowed, index % 2 ? 6 : 5, JSON.stringify(numbers));
    if (index > 2 && allowed === 6) assert.ok(at - settled[index - 1].at >= 60, "one more is tried only a minute after going back");
  });
});

test("the number falls while the server is busy, and rises again afterwards", async (t) => {
  const outage = { from: 100, to: 250 };
  const { failed, numbers } = await run(t, photos(400), {
    ...fast, problem: (at) => at > outage.from && at < outage.to ? busy : undefined,
  }, 8);
  const during = numbers.filter(({ at }) => at > outage.from && at < outage.to);
  assert.deepEqual(values(during), [5, 4, 3, 2, 1], JSON.stringify(numbers));
  assert.ok(during.every(({ at }, index) => !index || at - during[index - 1].at >= 15), "photos that fail together count once");
  const afterwards = numbers.slice(numbers.indexOf(during[4]));
  assert.deepEqual(values(afterwards), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(afterwards[1].at > outage.to + 50, `a second one was tried after ${afterwards[1].at} s`);
  assert.ok(failed < 25, `${failed} photos failed`);
});

test("photos that cannot be stored don't make the number fall", async (t) => {
  const { failed, numbers } = await run(t, photos(300), {
    ...fast, problem: (_at, name) => Number(name.split(" ")[1]) % 2 ? damaged : undefined,
  }, mostUploads);
  assert.equal(failed, 150);
  assert.deepEqual(values(numbers), [3, 4, 5]);
});

test("a slow connection does no worse than with three at a time", async (t) => {
  const cases: [string, number, Conditions][] = [
    ["600 kB/s", 100, { speed: () => 600 }],
    ["250 kB/s", 60, { speed: () => 250 }],
    // Three photos of 8 MB just make it in time here. With a fourth one they would not.
    ["150 kB/s", 60, { speed: () => 150 }],
    ["120 kB/s", 40, { speed: () => 120 }],
    ["60 kB/s", 30, { speed: () => 60 }],
    ["400 kB/s after a fast start", 200, { speed: (at) => at < 60 ? 10_000 : 400, share: 1000 }],
    ["80 kB/s after a fast start", 100, { speed: (at) => at < 60 ? 10_000 : 80, share: 1000 }],
  ];
  let avoided = 0;
  for (const [name, total, conditions] of cases) {
    const files = photos(total);
    const three = await run(t, files, conditions);
    const adapted = await run(t, files, conditions, 8);
    // Trying four and going back takes no longer, except for small differences by chance.
    assert.ok(adapted.seconds <= 1.01 * three.seconds, `${name}: ${adapted.seconds} s, and ${three.seconds} s with three`);
    assert.ok(adapted.timeouts <= three.timeouts, `${name}: ${adapted.timeouts} timeouts, and ${three.timeouts} with three`);
    assert.equal(adapted.failed, 0, name);
    avoided += three.timeouts - adapted.timeouts;
  }
  assert.ok(avoided > 100, "three at a time run into their time limit again and again");
});

test("one HEIC at a time leaves the rest of the limit to other photos", async (t) => {
  const mixed = await run(t, photos(300, { heic: (index) => index % 4 === 0 }), fast, 8);
  assert.ok(Math.max(...values(mixed.numbers)) > mostUploads, JSON.stringify(mixed.numbers));
  assert.equal(mixed.failed, 0);
  // Here nothing can be learned about more uploads at a time, so none are tried.
  const onlyHeic = await run(t, photos(40, { heic: () => true }), { ...fast, work: 10 }, 8);
  assert.deepEqual(values(onlyHeic.numbers), [3]);
  assert.equal(onlyHeic.failed, 0);
});