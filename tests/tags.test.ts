import assert from "node:assert/strict";
import { test } from "node:test";
import { addTags, suggestTags, tagsOf } from "../src/tags.ts";

const tagged = (...lists: string[][]) => lists.map((tags, index) => ({ id: `${index}`, name: "a.jpg", url: "", tags }));

test("tags that differ only in letter case or spacing are one tag, in the album's spelling", () => {
  const known = tagsOf([...tagged(["Lake", "Old  town"], ["lake"], ["Alps", "LAKE", "old town"]), { id: "x", name: "b.jpg", url: "" }]);
  assert.deepEqual(known, ["Lake", "Old  town", "Alps"], "most used first");
  assert.deepEqual(addTags(["Alps"], " lake ,,  new   one, ALPS,New one", known), ["Alps", "Lake", "new one"]);
  assert.deepEqual(addTags([], "Café", ["Cafe\u0301"]), ["Cafe\u0301"], "accents may be written in two ways");
});

test("suggestions fit what is typed, begin with the closest and leave out chosen tags", () => {
  const known = ["Sunset", "Old sun", "Lake", "Midsun", "Sun"];
  assert.deepEqual(suggestTags(known, ["sun"], "SUN"), ["Sunset", "Old sun", "Midsun"]);
  assert.deepEqual(suggestTags(known, [], "", 2), ["Sunset", "Old sun"]);
  assert.deepEqual(suggestTags(known, [], "x"), []);
});
