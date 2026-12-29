import assert from "node:assert/strict";
import test from "node:test";
import { dragCover } from "../src/cover-framing.ts";

test("cover dragging follows image overflow, clamps edges, and leaves uncropped axes stable", () => {
  const start = { x: 0.5, y: 0.5 };
  assert.deepEqual(dragCover(start, 100, -100, { width: 400, height: 800 }, { width: 400, height: 225 }),
    { x: 0.5, y: 0.5 + 100 / 575 });
  assert.deepEqual(dragCover(start, -2000, 2000, { width: 800, height: 400 }, { width: 200, height: 300 }),
    { x: 1, y: 0.5 });
  assert.deepEqual(dragCover(start, 10, 10, { width: 800, height: 400 }, { width: 400, height: 200 }), start);
});
