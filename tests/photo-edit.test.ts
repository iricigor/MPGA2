import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createDemoStore } from "../src/demo-store.ts";
import {
  applyColors, autoColors, createEditHistory, cropTo, editFrom, frameSize, noEdit, previewSide, resizeCrop, resultSize, sameEdit,
  shapeRatio, shownArea, sourceArea, turnRight, uprightSize,
} from "../src/photo-edit.ts";
import type { Area, PhotoEdit, Size } from "../src/photo-edit.ts";
import { colorMatrix, sourcePoint } from "../api/edit-math.mjs";
import { createStore, EditConflict } from "../src/store.ts";

interface Cases {
  readonly geometry: readonly {
    photo: Size; edit: PhotoEdit; right: PhotoEdit; frame: Size; result: Size; corner: { x: number; y: number };
    areas: readonly { area: Area; shown: Area | null; source: Area }[];
  }[];
  readonly colors: readonly ({ rows: number[][]; offset: number; pixels: readonly { from: number[]; to: number[] }[] } &
    Pick<PhotoEdit, "brightness" | "contrast" | "saturation">)[];
  readonly automatic: readonly { name: string; pixels: number[]; colors: object }[];
}

// The Android app repeats the definition in Kotlin and has to come to the same numbers.
const cases: Cases = JSON.parse(readFileSync(new URL("../android/app/src/test/resources/photo-edits.json", import.meta.url), "utf8"));
const whole = noEdit.crop;
const steps = (change: Partial<PhotoEdit>): PhotoEdit => ({ ...noEdit, ...change });
const ada = { name: "Ada", email: "ada@example.com", role: "Admin" } as const;

test("the website and the Android app calculate edits in the same way", () => {
  for (const { photo, edit, right, frame, result, corner, areas } of cases.geometry) {
    assert.deepEqual(turnRight(edit), right);
    assert.deepEqual(frameSize(photo, edit), frame);
    const { width, height } = resultSize(photo, edit, previewSide);
    assert.deepEqual({ width, height }, result);
    assert.deepEqual(sourcePoint(photo, edit, { x: 0, y: 0 }), corner);
    for (const { area, shown, source } of areas) {
      assert.deepEqual(shownArea(photo, edit, area), shown);
      assert.deepEqual(sourceArea(photo, edit, area), source);
    }
  }
  for (const { rows, offset, pixels, ...colors } of cases.colors) {
    assert.deepEqual(colorMatrix(colors), { rows, offset });
    for (const { from, to } of pixels) {
      assert.deepEqual([...applyColors(Uint8ClampedArray.of(...from, 255), colors)], [...to, 255]);
    }
  }
  for (const { name, pixels, colors } of cases.automatic) assert.deepEqual(autoColors(pixels), colors, name);
});

test("straightening leaves no empty corners in any crop", () => {
  for (const photo of [{ width: 4000, height: 3000 }, { width: 900, height: 2000 }]) {
    for (const turns of [0, 1, 2, 3]) {
      for (let angle = -45; angle <= 45; angle += 5) {
        for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const point = sourcePoint(photo, steps({ turns, angle }), { x, y });
          assert.ok(Math.min(point.x, point.y) > -1e-9 && Math.max(point.x, point.y) < 1 + 1e-9, `${turns} ${angle} ${x} ${y}`);
        }
      }
    }
  }
});

test("crops keep their shape while they are resized, in the direction of the photo", () => {
  const photo = { width: 1200, height: 800 };
  assert.equal(shapeRatio("free", photo, noEdit), undefined);
  assert.equal(shapeRatio("original", photo, noEdit), 1);
  const sizeOf = (edit: PhotoEdit) => { const { width, height } = resultSize(photo, edit); return Math.round(100 * width / height) / 100; };
  for (const [shape, lying, upright] of [["square", 1, 1], ["4:3", 1.33, 0.75], ["16:9", 1.78, 0.56]] as const) {
    for (const [turns, expected] of [[0, lying], [1, upright]]) {
      const turned = steps({ turns });
      const ratio = shapeRatio(shape, photo, turned)!;
      const crop = cropTo(ratio, whole);
      assert.equal(sizeOf({ ...turned, crop }), expected);
      assert.ok(Math.abs(Math.max(crop.width, crop.height) - 1) < 1e-9, "the largest crop with this shape");
      const smaller = resizeCrop(crop, [1, 1], -0.3, -0.05, ratio, { width: 0.05, height: 0.05 });
      assert.deepEqual([smaller.x, smaller.y], [crop.x, crop.y], "the opposite corner stays");
      assert.ok(Math.abs(smaller.width - (crop.width - 0.3)) < 1e-9);
      assert.equal(sizeOf({ ...turned, crop: smaller }), expected);
      const larger = resizeCrop(smaller, [-1, -1], -5, -5, ratio, { width: 0.05, height: 0.05 });
      assert.ok(larger.x > -1e-9 && larger.y > -1e-9, "stays inside the photo");
      assert.equal(sizeOf({ ...turned, crop: larger }), expected);
    }
  }
});

test("a movement is one step to undo, and a new change removes what could be done again", () => {
  const history = createEditHistory(steps({ angle: 3 }));
  assert.deepEqual([history.canUndo, history.canRedo], [false, false]);
  for (const brightness of [10, 20, 30]) history.show({ brightness });
  history.keep();
  history.keep();
  history.show({ brightness: 70 });
  history.drop();
  assert.equal(history.current.brightness, 30);
  history.undo();
  assert.deepEqual([history.current, history.canUndo, history.canRedo], [steps({ angle: 3 }), false, true]);
  history.redo();
  assert.equal(history.current.brightness, 30);
  history.undo();
  history.show({ contrast: 5 });
  history.keep();
  assert.deepEqual([history.canUndo, history.canRedo, history.current], [true, false, steps({ angle: 3, contrast: 5 })]);
});

test("steps from a newer service never break the editor", () => {
  assert.equal(editFrom(null), null);
  assert.deepEqual(editFrom({ turns: 7, angle: 90, brightness: 12.5, contrast: "x", crop: { x: 2 }, blur: 4 }), noEdit);
  const edit = steps({ turns: 3, angle: -4, saturation: 20, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 } });
  assert.deepEqual(editFrom(JSON.parse(JSON.stringify(edit))), edit);
  assert.deepEqual(uprightSize({ width: 4000, height: 3000 }, { width: 1536, height: 2048 }), { width: 3000, height: 4000 });
});

function editing() {
  const pictures: PhotoEdit[] = [];
  let problem = "";
  const store = createStore(ada, async (photo, edit) => {
    if (problem) throw new Error(problem);
    pictures.push(edit);
    const unedited = photo.unedited ?? { width: 1200, height: 800 };
    const { width, height } = resultSize(unedited, edit, previewSide);
    return { url: `blob:edited-${pictures.length}`, shown: { width, height }, unedited };
  });
  const id = store.createAlbum({ title: "Album", description: "", location: "", date: "" }).id;
  const file = new File(["original"], "a.png");
  store.addPhotos(id, [{ name: "a.png", url: "blob:a", file }]);
  const photo = () => store.album(id)!.photos[0];
  return { store, id, file, photo, pictures, fail: (message: string) => { problem = message; } };
}

test("an edit is shared, can be continued and leads back to the untouched photo", async () => {
  const { store, id, file, photo, pictures, fail } = editing();
  const before = photo();
  assert.equal(store.album(id)!.editPhotos, true);
  await store.editPhoto(id, before.id, steps({ turns: 1 }), 0);
  assert.deepEqual([photo().url, photo().shownWidth, photo().shownHeight, photo().editVersion], ["blob:edited-1", 800, 1200, 1]);
  await store.editPhoto(id, before.id, steps({ turns: 1, contrast: 10 }), 1);
  assert.deepEqual([photo().unedited, photo().file], [{ url: "blob:a", width: 1200, height: 800 }, file]);

  await assert.rejects(store.editPhoto(id, before.id, null, 1), (error) => error instanceof EditConflict && error.latest.editVersion === 2);
  fail("No memory");
  await assert.rejects(store.editPhoto(id, before.id, steps({ turns: 2 }), 2), /No memory/);
  assert.deepEqual([photo().url, photo().edit?.turns, photo().editVersion], ["blob:edited-2", 1, 2]);

  // Steps that change nothing are the original too.
  await store.editPhoto(id, before.id, steps({}), 2);
  assert.deepEqual([photo().edit, photo().url, photo().unedited, photo().shownWidth, photo().editVersion], [null, "blob:a", undefined, undefined, 3]);
  assert.equal(pictures.length, 2);
});

test("faces stay on the right places while their photo is edited", async () => {
  const { store, id, photo } = editing();
  const { id: photoId } = photo();
  const nora = { x: 0.1, y: 0.2, width: 0.1, height: 0.2 };
  const luka = { x: 0.8, y: 0.6, width: 0.1, height: 0.2 };
  await store.faces.addTag(id, photoId, "Nora", nora, "1");
  const [, { id: lukasTag }] = await store.faces.addTag(id, photoId, "Luka", luka, "2");
  const shown = async () => (await store.faces.tags(id, photoId)).map(({ person, area, hidden }) => [person.name, area, hidden ?? false]);

  await store.editPhoto(id, photoId, steps({ turns: 1 }), 0);
  assert.deepEqual(await shown(), [
    ["Nora", { x: 0.6, y: 0.1, width: 0.2, height: 0.1 }, false], ["Luka", { x: 0.2, y: 0.8, width: 0.2, height: 0.1 }, false],
  ]);
  await store.editPhoto(id, photoId, steps({ crop: { x: 0, y: 0, width: 0.5, height: 1 } }), 1);
  assert.deepEqual(await shown(), [["Nora", { x: 0.2, y: 0.2, width: 0.2, height: 0.2 }, false], ["Luka", null, true]]);
  assert.equal((await store.faces.people(id)).find(({ name }) => name === "Luka")?.photoCount, 1);
  // A face that is marked on the edited photo is right on the original too.
  await store.faces.addTag(id, photoId, "Ida", { x: 0.6, y: 0.4, width: 0.2, height: 0.2 }, "3");
  await store.faces.changeTag(id, photoId, lukasTag, { name: "Luka R." });

  await store.editPhoto(id, photoId, null, 2);
  assert.deepEqual(await shown(), [
    ["Nora", nora, false], ["Luka R.", luka, false], ["Ida", { x: 0.3, y: 0.4, width: 0.1, height: 0.2 }, false],
  ]);
});

test("the demo starts without edited photos and calls no service", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", () => { throw new Error("The demo must not call a service."); });
  const store = createDemoStore(ada, async (photo) => ({ url: "blob:edited", shown: { width: 8, height: 12 }, unedited: { width: 12, height: 8 } }));
  const [{ id, photos }] = store.albums();
  assert.ok(photos.every(({ edit, editVersion }) => sameEdit(edit ?? null, null) && editVersion === 0));
  await store.editPhoto(id, photos[0].id, steps({ turns: 1 }), 0);
  assert.equal(store.album(id)!.photos[0].url, "blob:edited");
  assert.equal(mock.mock.callCount(), 0);
});
