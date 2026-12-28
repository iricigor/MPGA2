import assert from "node:assert/strict";
import { test } from "node:test";
import { SlideshowOrder } from "../src/slideshow-order.ts";

test("a slideshow ends after the last photo unless it repeats", () => {
  const ids = ["a", "b", "c"];
  const order = new SlideshowOrder();
  order.reset(ids, "b", false);
  assert.equal(order.neighbour(ids, "b", 1, false), "c");
  assert.equal(order.neighbour(ids, "c", 1, false), undefined);
  assert.equal(order.neighbour(ids, "a", -1, false), undefined);
  assert.equal(order.neighbour(ids, "c", 1, true), "a");
  assert.equal(order.neighbour(ids, "a", -1, true), "c");
});

test("a shuffled slideshow shows every photo once, starting with the current one", () => {
  const ids = ["a", "b", "c", "d", "e"];
  const order = new SlideshowOrder();
  order.reset(ids, "c", true, () => 0);
  const shown = ["c"];
  for (let next = order.neighbour(ids, "c", 1, false); next; next = order.neighbour(ids, next, 1, false)) shown.push(next);
  assert.deepEqual([...shown].sort(), ids);
  assert.notDeepEqual(shown, ["c", "a", "b", "d", "e"]);
});

test("photos that were added or removed meanwhile keep the slideshow going", () => {
  const order = new SlideshowOrder();
  order.reset(["a", "b", "c"], "a", false);
  assert.equal(order.neighbour(["a", "c", "d"], "a", 1, false), "c");
  assert.equal(order.neighbour(["a", "c", "d"], "c", 1, false), "d");
});
