import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore, ValidationError } from "../src/store.ts";

const newStore = () =>
  createStore({ name: "Ada", email: "ada@example.com", role: "Admin" });

const rejects = (field: string) => (error: unknown) =>
  error instanceof ValidationError && error.field === field;

test("creates albums with trimmed titles and rejects blank ones", () => {
  const store = newStore();
  const album = store.createAlbum("  Summer  ");

  assert.equal(store.album(album.id)?.title, "Summer");
  assert.throws(() => store.createAlbum("   "), rejects("title"));
  assert.equal(store.albums().length, 1);
});

test("adds photos only to the chosen album, keeping earlier ones", () => {
  const store = newStore();
  const first = store.createAlbum("First");
  const second = store.createAlbum("Second");

  store.addPhotos(first.id, [{ name: "a.png", url: "blob:a" }]);
  store.addPhotos(first.id, [
    { name: "b.png", url: "blob:b" },
    { name: "c.png", url: "blob:c" },
  ]);

  assert.deepEqual(
    store.album(first.id)?.photos.map((photo) => photo.name),
    ["a.png", "b.png", "c.png"],
  );
  assert.equal(store.album(second.id)?.photos.length, 0);
});

test("adds, re-roles and removes users", () => {
  const store = newStore();
  const user = store.addUser({
    name: " Bob ",
    email: " bob@example.com ",
    role: "Reader",
  });
  assert.equal(user.name, "Bob");
  assert.equal(user.email, "bob@example.com");

  store.setRole(user.id, "Contributor");
  assert.equal(store.users()[1]?.role, "Contributor");

  store.removeUser(user.id);
  assert.deepEqual(store.users(), [store.currentUser]);
});

test("rejects missing names and missing, invalid or duplicate emails", () => {
  const store = newStore();
  const add = (name: string, email: string) => () =>
    store.addUser({ name, email, role: "Reader" });

  assert.throws(add(" ", "bob@example.com"), rejects("name"));
  assert.throws(add("Bob", ""), rejects("email"));
  assert.throws(add("Bob", "bob@example"), rejects("email"));
  assert.throws(add("Bob", "ADA@example.com"), rejects("email"));
  assert.equal(store.users().length, 1);
});

test("does not let the signed-in user be removed or demoted", () => {
  const store = newStore();
  const { id } = store.currentUser;

  assert.throws(() => store.setRole(id, "Reader"), ValidationError);
  assert.throws(() => store.removeUser(id), ValidationError);
  assert.deepEqual(store.users(), [store.currentUser]);
});
