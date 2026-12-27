import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore, ValidationError } from "../src/store.ts";

const newStore = () =>
  createStore({ name: "Ada", email: "ada@example.com", role: "Admin" });

const details = (title: string) => ({
  title,
  description: "",
  location: "",
  date: "",
});

const photo = (name: string) => ({
  name,
  url: `blob:${name}`,
  file: new File([], name),
});

const rejects = (field: string) => (error: unknown) =>
  error instanceof ValidationError && error.field === field;

test("creates albums with trimmed details and rejects blank titles", () => {
  const store = newStore();
  const album = store.createAlbum({
    title: "  Summer  ",
    description: " By the sea ",
    location: " Split ",
    date: "2026-07-01",
  });

  assert.equal(album.title, "Summer");
  assert.equal(album.description, "By the sea");
  assert.equal(album.location, "Split");
  assert.equal(album.date, "2026-07-01");
  assert.throws(() => store.createAlbum(details("   ")), rejects("title"));
  assert.equal(store.albums().length, 1);
});

test("updates one album's details without touching its photos or users", () => {
  const store = newStore();
  const first = store.createAlbum(details("First"));
  const second = store.createAlbum(details("Second"));
  store.addPhotos(first.id, [photo("a.png")]);

  store.updateAlbum(first.id, { ...details("Renamed"), location: "Split" });
  assert.throws(
    () => store.updateAlbum(first.id, details(" ")),
    rejects("title"),
  );

  const updated = store.album(first.id);
  assert.equal(updated?.title, "Renamed");
  assert.equal(updated?.location, "Split");
  assert.equal(updated?.photos.length, 1);
  assert.deepEqual(updated?.users, [store.currentUser]);
  assert.equal(store.album(second.id)?.title, "Second");
});

test("adds photos only to the chosen album, keeping earlier ones", () => {
  const store = newStore();
  const first = store.createAlbum(details("First"));
  const second = store.createAlbum(details("Second"));

  store.addPhotos(first.id, [photo("a.png")]);
  store.addPhotos(first.id, [photo("b.png"), photo("c.png")]);

  assert.deepEqual(
    store.album(first.id)?.photos.map(({ name }) => name),
    ["a.png", "b.png", "c.png"],
  );
  assert.equal(store.album(second.id)?.photos.length, 0);
});

test("deletes one photo or one album without touching the others", () => {
  const store = newStore();
  const first = store.createAlbum(details("First"));
  const second = store.createAlbum(details("Second"));
  store.addPhotos(first.id, [photo("a.png"), photo("b.png")]);
  store.addPhotos(second.id, [photo("c.png")]);

  store.deletePhoto(first.id, store.album(first.id)!.photos[0].id);
  assert.deepEqual(store.album(first.id)?.photos.map(({ name }) => name), ["b.png"]);
  store.deleteAlbum(first.id);
  assert.deepEqual(store.albums().map(({ title }) => title), ["Second"]);
  assert.equal(store.album(second.id)?.photos.length, 1);
});

test("keeps users and roles separate for each album", () => {
  const store = newStore();
  const first = store.createAlbum(details("First"));
  const second = store.createAlbum(details("Second"));
  const bob = { name: " Bob ", email: " bob@example.com ", role: "Reader" } as const;

  const inFirst = store.addUser(first.id, bob);
  assert.equal(inFirst.name, "Bob");
  assert.equal(inFirst.email, "bob@example.com");
  assert.deepEqual(store.album(second.id)?.users, [store.currentUser]);

  const inSecond = store.addUser(second.id, bob);
  store.setRole(first.id, inFirst.id, "Contributor");
  assert.equal(store.album(first.id)?.users[1]?.role, "Contributor");
  assert.equal(store.album(second.id)?.users[1]?.role, "Reader");

  store.removeUser(first.id, inFirst.id);
  assert.deepEqual(store.album(first.id)?.users, [store.currentUser]);
  assert.deepEqual(store.album(second.id)?.users, [
    store.currentUser,
    inSecond,
  ]);
});

test("rejects missing names and missing, invalid or duplicate emails", () => {
  const store = newStore();
  const { id } = store.createAlbum(details("Album"));
  const add = (name: string, email: string) => () =>
    store.addUser(id, { name, email, role: "Reader" });

  assert.throws(add(" ", "bob@example.com"), rejects("name"));
  assert.throws(add("Bob", ""), rejects("email"));
  assert.throws(add("Bob", "bob@example"), rejects("email"));
  assert.throws(add("Bob", "ADA@example.com"), rejects("email"));
  assert.equal(store.album(id)?.users.length, 1);
});

test("does not let the signed-in user be removed or demoted", () => {
  const store = newStore();
  const album = store.createAlbum(details("Album"));
  const { id } = store.currentUser;

  assert.throws(() => store.setRole(album.id, id, "Reader"), ValidationError);
  assert.throws(() => store.removeUser(album.id, id), ValidationError);
  assert.deepEqual(store.album(album.id)?.users, [store.currentUser]);
});

test("a chosen cover must belong to the album and survives later uploads", () => {
  const store = newStore();
  const first = store.createAlbum(details("First"));
  const second = store.createAlbum(details("Second"));
  store.addPhotos(first.id, [photo("a.png"), photo("b.png")]);
  store.addPhotos(second.id, [photo("c.png")]);
  const chosen = store.album(first.id)!.photos[1].id;
  store.setCover(first.id, chosen);
  assert.throws(() => store.setCover(first.id, store.album(second.id)!.photos[0].id), /not found/);
  store.addPhotos(first.id, [photo("d.png")]);
  assert.equal(store.album(first.id)?.coverPhotoId, chosen);
  assert.deepEqual(store.album(first.id)?.photos.map(({ name }) => name), ["a.png", "b.png", "d.png"]);
});
