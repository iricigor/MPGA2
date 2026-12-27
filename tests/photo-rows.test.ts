import assert from "node:assert/strict";
import { test } from "node:test";
import { photoRows } from "../src/photo-rows.ts";

test("photo rows are full, close to the wanted height, and never enlarge a lone photo", () => {
  // Alone, the square would be 520 high beside a panorama that did not fit.
  const [square, panorama] = photoRows([1, 2.4], 520, 200, 6);
  assert.equal(square, panorama);
  assert.ok(square > 100 && square < 200);

  const ratios = [1.5, 0.67, 1.33, 1.78, 0.75, 1.5, 1, 2.4, 1.5, 0.67, 1.33, 1.78, 0.75];
  for (const width of [328, 516, 1136]) {
    const heights = photoRows(ratios, width, 200, 6);
    assert.equal(heights.length, ratios.length);
    let used = 0;
    heights.forEach((height, index) => {
      used += ratios[index] * height + (used ? 6 : 0);
      const rowEnds = heights[index + 1] !== height;
      if (!rowEnds) return;
      assert.ok(used <= width + 0.01, `a row fits in ${width}`);
      if (index < heights.length - 1) assert.ok(used > width - 0.01, `a row fills ${width}`);
      used = 0;
    });
  }
  assert.deepEqual(photoRows([1.5], 1136, 200, 6), [200]);
  assert.deepEqual(photoRows([], 1136, 200, 6), []);
});
