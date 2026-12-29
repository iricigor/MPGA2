import assert from "node:assert/strict";
import { test } from "node:test";
import { AlreadyMember, createStore, DescriptionConflict, ValidationError } from "../src/store.ts";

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

test("deleted photos wait in their album's recycle bin and return to their place", () => {
  const store = newStore();
  const { id } = store.createAlbum(details("First"));
  const other = store.createAlbum(details("Second")).id;
  store.addPhotos(id, ["a.png", "b.png", "c.png"].map((name) => ({ ...photo(name), digest: name, date: "2001" })));
  store.addPhotos(other, [photo("d.png")]);
  const names = () => store.album(id)!.photos.map(({ name }) => name);
  const [a, b] = store.album(id)!.photos;

  store.setCover(id, b.id);
  store.deletePhoto(id, a.id);
  store.deletePhoto(id, b.id);
  store.deletePhoto(other, store.album(other)!.photos[0].id);
  assert.deepEqual(names(), ["c.png"]);
  assert.equal(store.album(id)!.coverPhotoId, undefined);
  assert.deepEqual(store.bin(id).map(({ name, deletedBy }) => [name, deletedBy]), [["b.png", "Ada"], ["a.png", "Ada"]]);
  assert.equal(Date.parse(store.bin(id)[0].expiresAt) - Date.parse(store.bin(id)[0].deletedAt), 30 * 86_400_000);
  assert.deepEqual(store.findPhotos(id, ["c.png", "a.png", "unknown", ""]).map(({ name, inBin }) => [name, inBin]),
    [["c.png", false], ["a.png", true]]);

  store.restorePhoto(id, a.id);
  assert.deepEqual(names(), ["a.png", "c.png"]);
  assert.deepEqual(store.album(id)!.photos[0], a);
  store.deletePermanently(id, b.id);
  store.restorePhoto(id, b.id);
  assert.deepEqual([names(), store.bin(id)], [["a.png", "c.png"], []]);
  store.deletePhoto(id, a.id);
  store.emptyBin(id);
  assert.deepEqual(store.bin(id), []);
  assert.equal(store.bin(other).length, 1);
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

test("rejects missing, invalid or duplicate emails", () => {
  const store = newStore();
  const { id } = store.createAlbum(details("Album"));
  const add = (name: string, email: string) => () =>
    store.addUser(id, { name, email, role: "Reader" });

  assert.throws(add("Bob", ""), rejects("email"));
  assert.throws(add("Bob", "bob@example"), rejects("email"));
  assert.throws(add("Bob", "ADA@example.com"), rejects("email"));
  add("Bob", "bob@example.com")();
  assert.throws(add("Bob", "BOB@example.com"), AlreadyMember);
  assert.equal(store.album(id)?.users.length, 2);
  assert.equal(store.album(id)?.users[0]?.role, "Admin");
});

test("shows the email of a person without a name, but not in the activity", () => {
  const store = newStore();
  const { id } = store.createAlbum(details("Album"));
  assert.equal(store.addUser(id, { name: " ", email: "bob@example.com", role: "Reader" }).name, "bob@example.com");
  assert.equal(store.activity(id).entries[0]?.person?.name, "");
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

test("demo cover positioning survives reads, rejects stale saves and resets with a different cover", async () => {
  const store = newStore();
  const album = store.createAlbum(details("Framing"));
  store.addPhotos(album.id, [photo("portrait.jpg"), photo("landscape.jpg")]);
  const [first, second] = store.album(album.id)!.photos;
  const snapshot = await store.loadCoverFraming(album.id);
  assert.equal(snapshot.photoId, first.id);
  await store.saveCoverFraming(album.id, snapshot, { x: -0.1, y: 1.2, zoom: 0.5 });
  assert.deepEqual(store.album(album.id)!.coverFraming, { x: -0.1, y: 1.2, zoom: 0.5, mode: "manual" });
  await assert.rejects(store.saveCoverFraming(album.id, snapshot, { x: 1, y: 1 }), /cover changed/i);
  const beforeReplacement = await store.loadCoverFraming(album.id);
  store.setCover(album.id, second.id);
  assert.deepEqual(store.album(album.id)!.coverFraming, { x: 0.5, y: 0.5, mode: "automatic" });
  await assert.rejects(store.saveCoverFraming(album.id, beforeReplacement, null), /cover changed/i);
  const current = await store.loadCoverFraming(album.id);
  await store.saveCoverFraming(album.id, current, { x: 1, y: 0 });
  store.deletePhoto(album.id, second.id);
  assert.deepEqual(store.album(album.id)!.coverFraming, { x: 0.5, y: 0.5, mode: "automatic" });
});

test("captions and tags are tidied and limited, and an older version cannot overwrite a newer one", () => {
  const store = newStore();
  const { id } = store.createAlbum(details("Trip"));
  store.addPhotos(id, [photo("a.jpg")]);
  const { id: photoId, descriptionVersion = -1 } = store.album(id)!.photos[0];
  const save = (caption: string, tags: string[], version = descriptionVersion) =>
    store.describePhoto(id, photoId, { caption, tags }, version);

  assert.throws(() => save("x".repeat(501), []), rejects("caption"));
  assert.throws(() => save("", ["x".repeat(51)]), rejects("tags"));
  assert.throws(() => save("", Array.from({ length: 21 }, (_, index) => `${index}`)), rejects("tags"));
  save("  First\nline ", [" Old   town ", "old town", ""]);
  assert.throws(() => save("Mine", []), (error: unknown) =>
    error instanceof DescriptionConflict && error.latest.caption === "First\nline");
  assert.deepEqual(store.album(id)?.photos[0].tags, ["Old town"]);
  save("", [], descriptionVersion + 1);
  assert.equal(store.album(id)?.photos[0].caption, "");
});

test("favorites come from every album, and wait while their photo is in the recycle bin", () => {
  const store = newStore();
  const [first, second] = ["Trip", "Garden"].map((title) => {
    const { id } = store.createAlbum(details(title));
    store.addPhotos(id, [photo(`${title}.jpg`)]);
    return { id, photoId: store.album(id)!.photos[0].id };
  });
  const names = () => store.favorites().map(({ name, albumTitle }) => `${name} in ${albumTitle}`).sort();
  store.setFavorite(first.id, first.photoId, true);
  store.setFavorite(second.id, second.photoId, true);
  assert.deepEqual(names(), ["Garden.jpg in Garden", "Trip.jpg in Trip"]);
  store.deletePhoto(first.id, first.photoId);
  assert.deepEqual(names(), ["Garden.jpg in Garden"]);
  store.restorePhoto(first.id, first.photoId);
  store.setFavorite(second.id, second.photoId, false);
  assert.deepEqual(names(), ["Trip.jpg in Trip"]);
  store.deleteAlbum(first.id);
  assert.deepEqual(names(), []);
});

test("one album at a time is featured, without changing it, until it is removed or deleted", () => {
  const store = newStore();
  const [first, second] = ["Trip", "Garden"].map((title) => store.createAlbum(details(title)).id);
  assert.equal(store.featuredAlbumId(), null);
  const before = structuredClone(store.albums());
  store.featureAlbum(first);
  store.featureAlbum(second);
  assert.equal(store.featuredAlbumId(), second);
  assert.throws(() => store.featureAlbum("missing"));
  assert.equal(store.featuredAlbumId(), second);
  assert.deepEqual(structuredClone(store.albums()), before);
  assert.equal(newStore().featuredAlbumId(), null, "every demo starts without one");
  store.featureAlbum(null);
  assert.equal(store.featuredAlbumId(), null);
  store.featureAlbum(first);
  store.deleteAlbum(second);
  assert.equal(store.featuredAlbumId(), first);
  store.deleteAlbum(first);
  assert.equal(store.featuredAlbumId(), null);
});
