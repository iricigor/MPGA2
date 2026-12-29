import assert from "node:assert/strict";
import test from "node:test";
import { dragCover } from "../src/cover-framing.ts";

test("cover dragging follows image overflow, permits edge fill, and leaves uncropped axes stable", () => {
  const start = { x: 0.5, y: 0.5 };
  assert.deepEqual(dragCover(start, 100, -100, { width: 400, height: 800 }, { width: 400, height: 225 }),
    { x: 0.5, y: 0.5 + 100 / 575 });
  assert.deepEqual(dragCover(start, -2000, 2000, { width: 800, height: 400 }, { width: 200, height: 300 }),
    { x: 2, y: 0.5 });
  assert.deepEqual(dragCover(start, 10, 10, { width: 800, height: 400 }, { width: 400, height: 200 }), start);
});

test("zoomed cover dragging uses the scaled overflow on both axes and preserves zoom", () => {
  const start = { x: 0.5, y: 0.5, zoom: 2 };
  assert.deepEqual(dragCover(start, 100, -100, { width: 400, height: 800 }, { width: 400, height: 225 }),
    { x: 0.25, y: 0.5 + 100 / 1375, zoom: 2 });
  assert.deepEqual(dragCover(start, -2000, 2000, { width: 800, height: 400 }, { width: 400, height: 200 }),
    { x: 2, y: -1, zoom: 2 });
});

test("a zoomed-out photo follows dragging across the filled margins", () => {
  assert.deepEqual(dragCover({ x: 0.5, y: 0.5, zoom: 0.5 }, 50, -25,
    { width: 400, height: 200 }, { width: 400, height: 200 }), { x: 0.75, y: 0.25, zoom: 0.5 });
});
