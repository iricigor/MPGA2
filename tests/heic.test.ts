import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { isHeic } from "../src/heic.ts";

test("a HEIC photo is recognized by its content, whatever it is called", async () => {
  const sample = await readFile(new URL("synthetic.heic", import.meta.url));
  const check = (content: BlobPart) => isHeic(new File([content], "photo.jpg", { type: "image/jpeg" }));
  assert.equal(await check(sample), true);
  assert.equal(await check("\0\0\0\x14ftypheix\0\0\0\0mif1"), true);
  assert.equal(await check("\0\0\0\x18ftypmif1\0\0\0\0mif1heic"), true, "listed only as a further format");

  for (const [content, what] of [
    ["\0\0\0\x1cftypavif\0\0\0\0mif1avifmiaf", "an AVIF photo"],
    ["\0\0\0\x18ftypmp42\0\0\0\0isommp42", "a video"],
    ["\0\0\0\x14ftypmif1heicmif1heic", "a version number, and what follows the list"],
    ["\xff\xd8\xff\xe0\0\x10JFIF heic", "a JPEG photo"],
    ["ftypheic", "an incomplete file"],
    ["", "an empty file"],
  ]) {
    assert.equal(await isHeic(new File([content], "photo.heic", { type: "image/heic" })), false, what);
  }
  const unreadable = { slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException("Gone", "NotReadableError")) }) };
  assert.equal(await isHeic(unreadable as unknown as Blob), false);
});
