import assert from "node:assert/strict";
import test from "node:test";
import { isAccepted, pastedName } from "../src/paste-upload.ts";

const now = new Date(2026, 6, 9, 8, 5, 3);

test("a pasted photo without a useful name is named after the date and time, others keep their name", () => {
  const nameOf = (name: string, type = "image/png") => pastedName({ name, type }, now);
  assert.equal(nameOf("image.png"), "Pasted photo 2026-07-09 08.05.03.png");
  assert.equal(nameOf("Image.JPG", "image/jpeg"), "Pasted photo 2026-07-09 08.05.03.JPG");
  assert.equal(nameOf("", "image/webp"), "Pasted photo 2026-07-09 08.05.03.webp");
  assert.equal(nameOf("blob", "image/svg+xml"), "Pasted photo 2026-07-09 08.05.03.svg");
  assert.equal(nameOf("Lake.jpg"), "Lake.jpg");
  assert.equal(nameOf("image of a lake.png"), "image of a lake.png");
  assert.equal(nameOf("Lake"), "Lake");
});

test("files are accepted by type, or by extension where the browser knows no type", () => {
  const accept = "image/png,image/heic,.heic";
  assert.equal(isAccepted({ name: "", type: "image/png" }, accept), true);
  assert.equal(isAccepted({ name: "IMG_1.HEIC", type: "" }, accept), true);
  assert.equal(isAccepted({ name: "a.gif", type: "image/gif" }, accept), false);
  assert.equal(isAccepted({ name: "a.gif", type: "image/gif" }, "image/*"), true);
  assert.equal(isAccepted({ name: "notes.txt", type: "text/plain" }, "image/*"), false);
});
