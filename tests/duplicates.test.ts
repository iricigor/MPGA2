import assert from "node:assert/strict";
import { test } from "node:test";
import { copyToKeep, duplicateGroups, fileDigest, matchFiles } from "../src/duplicates.ts";

test("files are matched by content with the album, its recycle bin and each other", async () => {
  const digest = await fileDigest(new Blob(["abc"]));
  assert.equal(digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(await fileDigest({ arrayBuffer: async () => { throw new Error("gone"); } } as unknown as Blob), "");

  const known = { digest: "x", id: "1", name: "Lake.jpg", inBin: true };
  const files = [["Copy.jpg", "x"], ["New.jpg", "y"], ["New (1).jpg", "y"], ["Unreadable.jpg", ""], ["Unreadable.jpg", ""], ["Other.jpg", "z"]]
    .map(([name, digest]) => ({ name, digest }));
  assert.deepEqual(matchFiles(files, [known]),
    [{ photo: known }, undefined, { file: "New.jpg" }, undefined, undefined, undefined]);
});

test("identical photos form groups that always keep one sensible copy", () => {
  const photo = (id: string, digest?: string, more = {}) => ({ id, digest, name: id, url: "", canDelete: true, ...more });
  const photos = [photo("1", "a"), photo("2", "b"), photo("3", "a"), photo("4"), photo("5"), photo("6", ""), photo("7", ""), photo("8", "a", { date: "2001" })];
  const groups = duplicateGroups(photos);
  assert.deepEqual(groups.map((group) => group.map(({ id }) => id)), [["1", "3", "8"]]);
  const [group] = groups;
  assert.equal(copyToKeep(group, new Set()).id, "8", "a corrected date would be lost");
  assert.equal(copyToKeep(group, new Set(), "3").id, "3");
  assert.equal(copyToKeep(group, new Set(["1"]), "3").id, "1");
  assert.equal(copyToKeep([photo("1", "a"), photo("2", "a", { canDelete: false })], new Set()).id, "2");
  assert.equal(copyToKeep([photo("1", "a"), photo("2", "a")], new Set(["9"])).id, "1");
});
