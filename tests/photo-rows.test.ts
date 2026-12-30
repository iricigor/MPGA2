import assert from "node:assert/strict";
import { test } from "node:test";
import { fullRows, photoRows, squareRows, type PhotoRow } from "../src/photo-rows.ts";

const ratios = [1.5, 0.67, 1.33, 1.78, 0.75, 1.5, 1, 2.4, 1.5, 0.67, 1.33, 1.78, 0.75];
const widthOf = (shapes: readonly number[], { start, end, height }: PhotoRow) =>
  shapes.slice(start, end).reduce((sum, ratio) => sum + ratio * height, 6 * (end - start - 1));

/** Every photo is in exactly one row, in the same order. */
function assertComplete(rows: readonly PhotoRow[], first: number, end: number) {
  assert.deepEqual(rows.map(({ start }) => start), [first, ...rows.map(({ end }) => end)].slice(0, rows.length));
  assert.equal(rows.at(-1)?.end ?? first, end);
}

test("photo rows are full, close to the wanted height, and never enlarge a lone photo", () => {
  // Alone, the square would be 520 high beside a panorama that did not fit.
  const [together, ...others] = photoRows([1, 2.4], 520, 200, 6);
  assert.deepEqual([together.start, together.end, others.length], [0, 2, 0]);
  assert.ok(together.height > 100 && together.height < 200);

  for (const width of [328, 516, 1136]) {
    const rows = photoRows(ratios, width, 200, 6);
    assertComplete(rows, 0, ratios.length);
    rows.forEach((row, index) => {
      assert.ok(widthOf(ratios, row) <= width + 0.01, `a row fits in ${width}`);
      if (index < rows.length - 1) assert.ok(widthOf(ratios, row) > width - 0.01, `a row fills ${width}`);
    });
  }
  assert.deepEqual(photoRows([1.5], 1136, 200, 6), [{ start: 0, end: 1, height: 200 }]);
  assert.deepEqual(photoRows([], 1136, 200, 6), []);
});

test("photo rows can continue from the beginning of any row", () => {
  const rows = photoRows(ratios, 516, 200, 6);
  assert.ok(rows.length > 3);
  for (const [index, { start }] of rows.entries()) assert.deepEqual(photoRows(ratios, 516, 200, 6, start), rows.slice(index));
});

test("rows above photos that stay in place are all full, and close to the wanted height", () => {
  const many = Array.from({ length: 200 }, (_, index) => ratios[index * 7 % ratios.length]);
  for (const [width, wanted] of [[328, 120], [516, 200], [1136, 200]]) {
    for (let count = 20; count <= many.length; count++) {
      const shapes = many.slice(0, count);
      const rows = fullRows(shapes, width, wanted, 6);
      assertComplete(rows, 0, count);
      for (const row of rows) {
        assert.ok(Math.abs(widthOf(shapes, row) - width) < 0.01, `a row of ${count} photos fills ${width}`);
        assert.ok(row.height > wanted * 0.6 && row.height < wanted * 1.5, `${row.height} is close to ${wanted}`);
      }
    }
  }
  // Too few to fill a row.
  assert.deepEqual(fullRows([0.75], 1136, 200, 6), [{ start: 0, end: 1, height: 200 }]);
  assert.deepEqual(fullRows([], 1136, 200, 6), []);
});

test("a page that is built again has the same rows, also where some photos are new or gone", () => {
  const many = Array.from({ length: 200 }, (_, index) => ({ id: index, ratio: ratios[index * 7 % ratios.length] }));
  const shapes = many.map(({ ratio }) => ratio);
  const rows = [...fullRows(shapes.slice(0, 120), 1136, 200, 6), ...photoRows(shapes, 1136, 200, 6, 120)];
  const known = new Map(rows.map(({ start, end, height }) => [many[start].id, { photos: end - start, height }]));
  const again = (photos: typeof many) =>
    photoRows(photos.map(({ ratio }) => ratio), 1136, 200, 6, 0, (start) => known.get(photos[start].id));
  assert.notDeepEqual(photoRows(shapes, 1136, 200, 6), rows);
  assert.deepEqual(again(many), rows);

  const changed = [...many.slice(0, 50), { id: 1000, ratio: 1.5 }, ...many.slice(50, 90), ...many.slice(91), { id: 1001, ratio: 1 }];
  const result = again(changed);
  assertComplete(result, 0, changed.length);
  for (const row of result.slice(0, -1)) assert.ok(Math.abs(widthOf(changed.map(({ ratio }) => ratio), row) - 1136) < 0.01);
  const idsOf = (photos: typeof many, list: PhotoRow[]) => list.map(({ start, end }) => photos.slice(start, end).map(({ id }) => id).join());
  const before = new Set(idsOf(many, rows));
  const same = idsOf(changed, result).filter((ids) => before.has(ids)).length;
  assert.ok(same > rows.length * 0.6, `${same} of ${rows.length} rows are the same`);

  // A photo that has another shape by now gets another row.
  const turned = many.map((photo) => (photo.id === 60 ? { ...photo, ratio: 1 / photo.ratio } : photo));
  for (const row of again(turned).slice(0, -1)) assert.ok(Math.abs(widthOf(turned.map(({ ratio }) => ratio), row) - 1136) < 0.01);
});

test("squares fill the width in equal columns", () => {
  // As many columns of at least 170 as fit, then all a little wider.
  assert.deepEqual(squareRows(14, 1136, 200, 6).map(({ start, end, height }) => [start, end, Math.round(height)]),
    [[0, 6, 184], [6, 12, 184], [12, 14, 184]]);
  assert.deepEqual(squareRows(2, 90, 200, 6), [{ start: 0, end: 1, height: 90 }, { start: 1, end: 2, height: 90 }]);
  assert.deepEqual(squareRows(0, 1136, 200, 6), []);
});
