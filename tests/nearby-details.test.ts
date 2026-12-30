import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createNearbyDetails } from "../src/nearby-details.ts";
import type { Photo } from "../src/store.ts";

const settled = () => new Promise((resolve) => setImmediate(resolve));
/** The IDs of the photos with these numbers. */
const ids = (...numbers: number[]) => numbers.map((number) => `p${number}`);
const range = (from: number, to: number) => ids(...Array.from({ length: to - from + 1 }, (_, index) => from + index));

/** An album whose photos all lack their details. Each request waits until the test answers it. */
function album(t: TestContext, count: number, completes = true) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let photos = range(0, count - 1).map((id) => ({ id, details: "missing" }) as Photo);
  const setDetails = (changed: readonly string[], details?: "outdated") => {
    photos = photos.map((photo) => changed.includes(photo.id) ? { ...photo, details } : photo);
  };
  const requests: { ids: readonly string[]; answer: (isGood?: boolean) => Promise<unknown> }[] = [];
  const nearby = createNearbyDetails({
    photos: () => photos,
    load: (ids) => new Promise((resolve, reject) => requests.push({ ids, answer: (isGood = true) => {
      if (isGood && completes) setDetails(ids);
      if (isGood) resolve(undefined);
      else reject(new Error("No connection."));
      return settled();
    } })),
  });
  return {
    requests, setDetails, dispose: nearby.dispose,
    near: async (ids: readonly string[]) => {
      nearby.near(ids.filter((id) => photos.some((photo) => photo.id === id && photo.details)));
      await settled();
    },
    wait: async (seconds: number) => {
      t.mock.timers.tick(1000 * seconds);
      await settled();
    },
  };
}

test("the photos in view come first, and a request is filled up with those around them", async (t) => {
  const { requests, near } = album(t, 300);
  await near([...range(100, 129), ...range(130, 160), ...range(70, 99), "p0", "p299"]);
  assert.deepEqual(requests.map(({ ids }) => ids), [range(100, 149), [...range(150, 160), ...range(70, 99), "p0", "p299", ...ids(161, 162, 163, 164, 165, 166, 167)]]);
  await requests[0].answer();
  await requests[1].answer();
  assert.equal(requests.length, 2, "nothing is loaded that isn't near");

  await near([...range(110, 169), "p0", "p299"]);
  assert.deepEqual(requests[2].ids, range(168, 217), "somebody who goes on needs one request for 50 photos");
  await requests[2].answer();
  await near([...range(60, 120), "p0", "p299"]);
  assert.deepEqual(requests[3].ids, [...range(60, 69), ...range(20, 59).reverse()], "or in the other direction");
});

test("only two requests run at a time, and the next one is for the latest photos", async (t) => {
  const { requests, near, setDetails, dispose } = album(t, 1000);
  await near(range(0, 119));
  assert.equal(requests.length, 2);
  for (let first = 10; first < 600; first += 10) await near(range(first, first + 119));
  await near([...range(800, 899), "p0", "p999"]);
  assert.equal(requests.length, 2);
  await requests[0].answer();
  assert.deepEqual(requests.map(({ ids }) => ids[0]), ["p0", "p50", "p800"]);
  setDetails(range(850, 899));
  await requests[1].answer();
  assert.deepEqual(requests[3].ids.slice(0, 3), ids(999, 998, 997), "photos that are complete by now are not asked for");
  dispose();
  await requests[2].answer();
  assert.equal(requests.length, 4, "nothing starts after the page is gone");
});

test("a failed request is tried again after a while, and later each time", async (t) => {
  const { requests, near, wait } = album(t, 200);
  await near(range(0, 99));
  await requests[0].answer(false);
  await requests[1].answer(false);
  let count = 2;
  for (const seconds of [2, 5, 15, 60, 60]) {
    await near(range(0, 99));
    await wait(seconds - 1);
    assert.equal(requests.length, count, `nothing happens within ${seconds} seconds`);
    await wait(1);
    assert.deepEqual(requests.slice(count).map(({ ids }) => ids), [range(0, 49), range(50, 99)]);
    await requests[count].answer(false);
    await requests[count + 1].answer(false);
    count += 2;
  }
  await wait(60);
  await requests[count].answer();
  await requests[count + 1].answer(false);
  await wait(2);
  assert.deepEqual(requests.slice(count + 2).map(({ ids }) => ids), [range(50, 99)], "after a success it starts over with two seconds");
});

test("a photo that stays incomplete is asked for once, and one that gets incomplete later again", async (t) => {
  const stuck = album(t, 3, false);
  await stuck.near(range(0, 2));
  await stuck.requests[0].answer();
  await stuck.near(range(0, 2));
  assert.equal(stuck.requests.length, 1);
  t.mock.timers.reset();

  const { requests, near, setDetails } = album(t, 3);
  await near(["p1"]);
  assert.deepEqual(requests[0].ids, ids(1, 2, 0));
  await requests[0].answer();
  setDetails(["p1"], "outdated");
  await near(range(0, 2));
  assert.deepEqual(requests[1].ids, ["p1"], "the album was loaded again");
});
