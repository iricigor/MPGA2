import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { createPeople } = createRequire(import.meta.url)("../api/uploaders.js");

test("account names and pictures are looked up together and remembered briefly", async () => {
  const calls: unknown[] = [];
  let time = 0;
  const people = createPeople({ users: { getUserList: async (query: unknown) => {
    calls.push(query);
    return { data: [
      { id: "ana", firstName: "Ana", lastName: "Kova", hasImage: true, imageUrl: "https://img.example.com/ana" },
      // Clerk draws a picture for accounts without one, which is no better than initials.
      { id: "bob", firstName: null, lastName: null, hasImage: false, imageUrl: "https://img.example.com/default" },
    ] };
  } } }, () => time);
  const found = await people(["ana", "bob", "deleted"]);
  assert.equal(found.get("ana").name, "Ana Kova");
  assert.equal(found.get("ana").imageUrl, "https://img.example.com/ana");
  assert.equal(found.get("bob").name, "");
  assert.equal(found.get("bob").imageUrl, "");
  await people(["ana", "deleted"]);
  assert.deepEqual(calls, [{ userId: ["ana", "bob", "deleted"], limit: 3 }]);
  time = 10 * 60_000;
  await people(["ana"]);
  assert.equal(calls.length, 2);
});
