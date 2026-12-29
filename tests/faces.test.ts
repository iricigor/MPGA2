import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoStore } from "../src/demo-store.ts";
import { areaBetween, faceCrop, moveArea, resizeArea, shownRectangle } from "../src/face-areas.ts";
import { createApiStore } from "../src/gallery-api.ts";
import { createStore, ValidationError } from "../src/store.ts";

const ada = { name: "Ada", email: "ada@example.com", role: "Admin" } as const;
const area = { x: 0.1, y: 0.2, width: 0.2, height: 0.3 };
const larger = { x: 0.5, y: 0.2, width: 0.3, height: 0.3 };

function album(...names: string[]) {
  const store = createStore(ada);
  const create = (title: string) => store.createAlbum({ title, description: "", location: "", date: "" }).id;
  const id = create("First");
  store.addPhotos(id, names.map((name) => ({ name, url: `blob:${name}`, file: new File([], name) })));
  let requests = 0;
  const tag = (photoId: string, name: string, place: typeof area | null = null) =>
    store.faces.addTag(id, photoId, name, place, `request-${++requests}`);
  const people = async () => (await store.faces.people(id)).map(({ name, photoCount }) => [name, photoCount]);
  return { store, id, create, tag, people, photos: store.album(id)!.photos.map((photo) => photo.id) };
}

const shown = (tags: readonly { person: { name: string }; area: unknown }[]) => tags.map(({ person, area: place }) => [person.name, place]);

test("the same name is the same person within an album and somebody else in another one", async () => {
  const { store, id, create, tag, people, photos: [a, b] } = album("a.png", "b.png");
  await tag(a, " Nora  Reed ", area);
  await tag(b, "nora reed", larger);
  await tag(b, "Luka");
  assert.deepEqual(await people(), [["Nora Reed", 2], ["Luka", 1]]);
  const [nora] = await store.faces.people(id);
  assert.deepEqual(nora.face, { photoId: b, area: larger });
  assert.deepEqual((await store.faces.person(id, nora.id)).photoIds, [a, b]);

  const other = create("Second");
  assert.deepEqual(await store.faces.people(other), []);
  await assert.rejects(store.faces.person(other, nora.id), /no longer in the album/);
  await assert.rejects(store.faces.tags(other, a), /Photo not found/);
  await assert.rejects(tag(a, "  "), ValidationError);
  await assert.rejects(tag(a, "x".repeat(81)), ValidationError);
});

test("a person is mentioned once in a photo, and a box completes the mention", async () => {
  const { store, id, tag, photos: [a] } = album("a.png");
  const [{ id: first }] = await tag(a, "Nora");
  assert.deepEqual(shown(await tag(a, "Nora")), [["Nora", null]]);
  const marked = await tag(a, "Nora", area);
  assert.deepEqual([shown(marked), marked[0].id], [[["Nora", area]], first]);
  assert.deepEqual(shown(await tag(a, "Nora")), [["Nora", area]]);
  // A mirror can show somebody twice.
  assert.equal((await tag(a, "Nora", larger)).length, 2);
  await store.faces.addTag(id, a, "Luka", null, "lost answer");
  assert.equal((await store.faces.addTag(id, a, "Luka", null, "lost answer")).length, 3);
  assert.deepEqual(shown(await store.faces.changeTag(id, a, first, { name: "Ida", area: larger }))[0], ["Ida", larger]);
  await assert.rejects(store.faces.changeTag(id, a, "gone", { name: "Ida" }), /was removed/);
});

test("renaming, merging and deleting reach every photo, also in the recycle bin", async () => {
  const { store, id, tag, people, photos: [a, b, c] } = album("a.png", "b.png", "c.png");
  for (const photo of [a, b, c]) await tag(photo, "Nora", area);
  await tag(b, "Nora R.", larger);
  await tag(c, "Nora R.");
  const find = async (wanted: string) => (await store.faces.people(id)).find(({ name }) => name === wanted)!.id;
  store.deletePhoto(id, c);
  assert.deepEqual(await people(), [["Nora", 2], ["Nora R.", 1]]);
  await assert.rejects(store.faces.tags(id, c), /Photo not found/);

  await assert.rejects(store.faces.rename(id, await find("Nora R."), "NORA"), /already a person in this album/);
  assert.equal((await store.faces.rename(id, await find("Nora"), "nora")).name, "nora");
  const merged = await store.faces.merge(id, await find("Nora R."), await find("nora"));
  assert.deepEqual([merged.name, merged.photoIds], ["nora", [a, b]]);
  store.restorePhoto(id, c);
  assert.deepEqual(await people(), [["nora", 3]]);
  assert.deepEqual(shown(await store.faces.tags(id, b)), [["nora", area], ["nora", larger]]);
  assert.deepEqual(shown(await store.faces.tags(id, c)), [["nora", area]]);

  store.deletePhoto(id, c);
  await store.faces.remove(id, await find("nora"));
  store.restorePhoto(id, c);
  assert.deepEqual([await people(), await store.faces.tags(id, c)], [[], []]);
});

test("people leave with their last photo", async () => {
  const { store, id, tag, people, photos: [a, b] } = album("a.png", "b.png");
  await tag(a, "Nora");
  const [{ id: luka }] = await tag(b, "Luka");
  store.deletePhoto(id, a);
  assert.deepEqual(await people(), [["Luka", 1], ["Nora", 0]]);
  store.deletePermanently(id, a);
  assert.deepEqual(await people(), [["Luka", 1]]);
  await store.faces.removeTag(id, b, luka);
  assert.deepEqual(await people(), []);
});

test("a photo that moves to another album leaves its people behind", async () => {
  const { store, id, tag, people, photos: [a, b] } = album("a.png", "b.png");
  await tag(a, "Nora", area);
  await tag(b, "Nora");
  await tag(a, "Luka");
  const other = store.createAlbum({ title: "Other", description: "", location: "", date: "" }).id;
  await store.movePhotos(id, [a], other);
  assert.deepEqual(await people(), [["Nora", 1]]);
  assert.deepEqual(await store.faces.people(other), []);
  const [arrived] = store.album(other)!.photos;
  assert.deepEqual(await store.faces.tags(other, arrived.id), []);
  await store.movePhotos(other, [arrived.id], id);
  assert.deepEqual(await people(), [["Nora", 1]], "coming back does not bring the names back");
});

test("in the demo, a no between people of two albums is remembered until one of them is gone", async () => {
  const { store, id, create, tag, photos: [a] } = album("a.png");
  const other = create("Second");
  store.addPhotos(other, [{ name: "b.png", url: "blob:b", file: new File([], "b.png") }]);
  const { person } = (await tag(a, "Anna"))[0];
  const place = store.album(other)!.photos[0].id;
  const add = async (request: string) => ({ albumId: other, personId: (await store.faces.addTag(other, place, "mum", null, request))[0].person.id });
  const mum = await add("one");
  const asked = async () => {
    const { humans, different } = await store.faces.everybody();
    return [humans.map(({ people }) => people.map(({ name }) => name)), different.length];
  };
  assert.deepEqual(await asked(), [[["Anna"], ["mum"]], 0]);
  await store.faces.different(id, person.id, mum);
  assert.deepEqual(await asked(), [[["Anna"], ["mum"]], 1]);
  await store.faces.remove(other, mum.personId);
  assert.deepEqual(await asked(), [[["Anna"]], 0]);
  await store.faces.join(id, person.id, await add("two"));
  assert.deepEqual(await asked(), [[["Anna", "mum"]], 0]);
});

test("the demo starts with fictional people, some of them not tagged yet", async () => {
  const store = createDemoStore(ada);
  const [{ id, photos, faces }] = store.albums();
  assert.deepEqual(faces, { nameLength: 80, connect: true, compare: true });
  assert.deepEqual((await store.faces.people(id)).map(({ name, photoCount, face }) => [name, photoCount, Boolean(face?.area)]),
    [["Luka", 3, true], ["Nora", 3, true], ["Grandma Ida", 1, true]]);
  const tags = await Promise.all(photos.map(async (photo) => [photo.name, (await store.faces.tags(id, photo.id)).map(({ person }) => person.name)]));
  assert.deepEqual(Object.fromEntries(tags), {
    "Morning hills.svg": ["Nora", "Luka"], "Pine ridge.svg": ["Nora"], "Evening walk.svg": ["Nora", "Luka", "Grandma Ida"],
    "Lakeside.svg": ["Luka"], "Way home.svg": [], "Old postcard.svg": [],
  });
});

const near = (actual: object, expected: Record<string, number>) => {
  const values = Object.entries(actual);
  assert.deepEqual(values.map(([side]) => side).sort(), Object.keys(expected).sort());
  for (const [side, value] of values) assert.ok(Math.abs(value - expected[side]) < 1e-6, `${side}: ${value}, not ${expected[side]}`);
};

test("boxes stay inside the photo while they are drawn, moved and resized", () => {
  near(areaBetween({ x: 0.6, y: -1 }, { x: 0.4, y: 0.5 }), { x: 0.4, y: 0, width: 0.2, height: 0.5 });
  near(moveArea(area, -1, 1), { x: 0, y: 0.7, width: 0.2, height: 0.3 });
  const smallest = { width: 0.05, height: 0.05 };
  near(resizeArea(area, [1, 1], 5, 0.1, smallest), { x: 0.1, y: 0.2, width: 0.9, height: 0.4 });
  near(resizeArea(area, [-1, -1], -5, 0.1, smallest), { x: 0, y: 0.3, width: 0.3, height: 0.2 });
  // A corner cannot pass the opposite one.
  near(resizeArea(area, [-1, 1], 5, -5, smallest), { x: 0.25, y: 0.2, width: 0.05, height: 0.05 });
});

test("a box that is too small at the edge of the photo grows inwards", () => {
  const smallest = { width: 0.2, height: 0.2 };
  const grown = resizeArea({ x: 0.95, y: 0.88, width: 0.05, height: 0.12 }, [1, 1], 0.01, 0.01, smallest);
  near(grown, { x: 0.8, y: 0.8, width: 0.2, height: 0.2 });
  near(resizeArea(grown, [-1, -1], -5, -5, smallest), { x: 0, y: 0, width: 1, height: 1 });
  near(resizeArea({ x: 0, y: 0, width: 0.05, height: 0.12 }, [-1, -1], 0.01, 0.01, smallest), { x: 0, y: 0, width: 0.2, height: 0.2 });
});

test("boxes and crops follow the photo as it is shown", () => {
  const photo = { width: 400, height: 200 };
  near(shownRectangle({ width: 1000, height: 400 }, photo, false), { left: 300, top: 100, width: 400, height: 200 });
  near(shownRectangle({ width: 200, height: 400 }, photo, false), { left: 0, top: 150, width: 200, height: 100 });
  // A square around the middle of the box, a little larger than its 100 pixels.
  const side = 1.3;
  near(faceCrop({ x: 0.25, y: 0.25, width: 0.25, height: 0.5 }, photo), { left: -85 / side, top: -35 / side, width: 400 / side, height: 200 / side });
  // At the edge, the crop stays inside the photo.
  near(faceCrop({ x: 0, y: 0, width: 0.25, height: 0.5 }, photo), { left: 0, top: 0, width: 400 / side, height: 200 / side });
  near(faceCrop({ x: 0, y: 0, width: 1, height: 1 }, photo), { left: -50, top: 0, width: 200, height: 100 });
});

test("people in photos are read and changed through the service, and the album stays current", async (t) => {
  const reader = { id: "user_ada", ...ada };
  const row = { id: "one", title: "Album", description: "", location: "", date: "", role: "Admin", photoCount: 1, coverPhotoId: null, etag: "v1" };
  const calls: string[] = [];
  let etag = 1;
  let refuse = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).split("/api")[1];
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path} ${init?.body ?? ""}`.trim());
    const changed = { ...row, etag: `v${++etag}`, faces: { nameLength: 80 } };
    const person = { id: "p 1", name: "Nora", photoCount: 1, face: { photoId: "a", area }, photoIds: ["a"] };
    const tags = { items: [{ id: "t1", person: { id: "p 1", name: "Nora" }, area: null }] };
    if (refuse) return Response.json({ error: "“Luka” is already a person in this album.", field: "name", code: "name_taken" }, { status: 409 });
    if (path.startsWith("/albums?") || path === "/albums") return Response.json({ items: [{ ...row, faces: { nameLength: 80 } }], cursor: null, canCreate: false });
    if (path === "/people") return Response.json({ items: [{ albumIds: ["one"], people: [{ albumId: "one", albumTitle: "Album", ...person }] }], different: [] });
    if (path.endsWith("/different")) return new Response(null, { status: 204 });
    if (path.endsWith("/faces")) return Response.json({ items: [person] });
    if (path.includes("/face-tags/")) return Response.json(method === "GET" ? tags : { ...tags, album: changed });
    if (path.includes("/people?")) return Response.json({ items: [{ albumId: "two", personId: "p9", name: "Mum", albums: ["Two"], face: null }] });
    if (path.endsWith("/correct")) {
      return Response.json({ items: [{ photoId: "a", status: "changed" }, { photoId: "b", status: "skipped", reason: "gone" }], album: changed });
    }
    if (method === "GET") return Response.json(person);
    return Response.json(method === "DELETE" ? { cleanupPending: true, album: changed } : { person, album: changed });
  });
  const store = createApiStore(reader, async () => "token");
  await store.load?.();
  assert.deepEqual(store.album("one")?.faces, { nameLength: 80 });
  calls.length = 0;
  assert.deepEqual((await store.faces.people("one"))[0].face, { photoId: "a", area });
  assert.deepEqual((await store.faces.person("one", "p 1")).photoIds, ["a"]);
  assert.deepEqual(shown(await store.faces.tags("one", "a")), [["Nora", null]]);
  await store.faces.addTag("one", "a", "Nora", null, "r1");
  await store.faces.addTag("one", "a", "Nora", area, "r2");
  await store.faces.changeTag("one", "a", "t1", { name: "Ida" });
  await store.faces.removeTag("one", "a", "t1");
  await store.faces.rename("one", "p 1", "Ida");
  await store.faces.merge("one", "p 1", "p2");
  assert.deepEqual(await store.faces.remove("one", "p 1"), { cleanupPending: true });
  assert.deepEqual(calls, [
    "GET /albums/one/faces",
    "GET /albums/one/faces/p%201",
    "GET /albums/one/face-tags/a",
    'POST /albums/one/face-tags/a {"name":"Nora","requestId":"r1"}',
    `POST /albums/one/face-tags/a ${JSON.stringify({ name: "Nora", area, requestId: "r2" })}`,
    'PATCH /albums/one/face-tags/a/t1 {"name":"Ida"}',
    "DELETE /albums/one/face-tags/a/t1",
    'PATCH /albums/one/faces/p%201 {"name":"Ida"}',
    'POST /albums/one/faces/p%201/merge {"into":"p2"}',
    "DELETE /albums/one/faces/p%201",
  ]);
  assert.equal(store.album("one")?.etag, `v${etag}`);

  calls.length = 0;
  const other = { albumId: "two", personId: "p9" };
  await store.faces.join("one", "p 1", { ...other });
  await store.faces.separate("one", "p 1");
  await store.faces.different("one", "p 1", { ...other });
  assert.deepEqual((await store.faces.everybody()).humans.map(({ people }) => people[0].name), ["Nora"]);
  await store.faces.addTag("one", "a", "Nora", null, "r3", undefined, other);
  assert.deepEqual(await store.faces.offers("one", "p 1"), [{ ...other, name: "Mum", albums: ["Two"], face: null }]);
  assert.deepEqual(await store.faces.correct("one", "p 1", ["a", "b"], { name: "Mum", join: other }),
    [{ photoId: "a", status: "changed" }, { photoId: "b", status: "skipped", reason: "gone" }]);
  assert.deepEqual(calls, [
    'POST /albums/one/faces/p%201/join {"albumId":"two","personId":"p9"}',
    "POST /albums/one/faces/p%201/separate",
    'POST /albums/one/faces/p%201/different {"albumId":"two","personId":"p9"}',
    "GET /people",
    'POST /albums/one/face-tags/a {"name":"Nora","requestId":"r3","join":{"albumId":"two","personId":"p9"}}',
    "GET /albums/one/people?person=p%201",
    'POST /albums/one/faces/p%201/correct {"photoIds":["a","b"],"to":{"name":"Mum","join":{"albumId":"two","personId":"p9"}}}',
  ]);
  refuse = true;
  await assert.rejects(store.faces.rename("one", "p 1", "Luka"), ValidationError);
});

/** Nora in two photos of one album and in one photo of each of two others. */
async function threeAlbums() {
  const first = album("a.png", "b.png");
  const { store, id, create, tag, photos: [a, b] } = first;
  await tag(a, "Nora", area);
  await tag(b, "Nora");
  const add = async (title: string, name: string) => {
    const albumId = create(title);
    store.addPhotos(albumId, [{ name: "x.png", url: "blob:x", file: new File([], "x.png") }]);
    const photoId = store.album(albumId)!.photos[0].id;
    const [{ person }] = await store.faces.addTag(albumId, photoId, name, larger, `${title}-1`);
    return { albumId, photoId, personId: person.id };
  };
  const nora = (await store.faces.people(id))[0].id;
  return { ...first, a, b, nora, second: await add("Second", "Mum"), third: await add("Third", "nora"), faces: store.faces };
}

test("joined people share a page under the most used name, and separating restores what was there", async () => {
  const { id, nora, second, third, faces } = await threeAlbums();
  const before = await Promise.all([faces.person(id, nora), faces.person(second.albumId, second.personId)]);
  await faces.join(id, nora, second);
  // Whoever joins one of them joins everybody.
  await faces.join(third.albumId, third.personId, second);
  const { connected, name, photoCount } = await faces.person(second.albumId, second.personId);
  assert.deepEqual([name, photoCount, connected!.photoCount], ["Mum", 1, 4]);
  assert.equal(connected!.name.toLowerCase(), "nora");
  assert.deepEqual(connected!.people.map(({ albumTitle }) => albumTitle), ["Second", "First", "Third"]);

  await faces.separate(third.albumId, third.personId);
  assert.equal((await faces.person(id, nora)).connected!.people.length, 2);
  await faces.separate(id, nora);
  assert.deepEqual(await Promise.all([faces.person(id, nora), faces.person(second.albumId, second.personId)]), before);
});

test("two people of one album are never the same human, and merging keeps the connection", async () => {
  const { id, tag, b, nora, second, third, faces } = await threeAlbums();
  await tag(b, "Ida");
  const ida = (await faces.people(id)).find(({ name }) => name === "Ida")!.id;
  await faces.join(id, nora, second);
  await faces.join(id, ida, third);
  await assert.rejects(faces.join(second.albumId, second.personId, third), /“Nora” and “Ida” in the album “First”.*merge them there first/);
  await faces.merge(id, nora, ida);
  assert.deepEqual((await faces.person(id, ida)).connected!.people.map(({ albumTitle }) => albumTitle), ["First", "Second", "Third"]);
});

test("a name is offered from other albums, and only choosing it connects", async () => {
  const { store, id, create, nora, second, faces } = await threeAlbums();
  const fresh = create("Fourth");
  store.addPhotos(fresh, ["d", "e"].map((name) => ({ name, url: `blob:${name}`, file: new File([], name) })));
  const [d, e] = store.album(fresh)!.photos.map((photo) => photo.id);
  await faces.addTag(fresh, d, "Mum", null, "typed");
  const mum = (await faces.people(fresh))[0].id;
  assert.equal((await faces.person(fresh, mum)).connected!.people.length, 1);

  await faces.join(id, nora, second);
  assert.deepEqual((await faces.offers(fresh)).map(({ name, albums }) => [name, albums]), [["Mum", ["Second"]], ["nora", ["Third"]], ["Nora", ["First"]]]);
  await faces.addTag(fresh, e, "Mum", area, "chosen", undefined, second);
  assert.equal((await faces.person(fresh, mum)).connected!.people.length, 3);
  // Whoever is connected already is not offered again.
  assert.deepEqual((await faces.offers(fresh)).map(({ name }) => name), ["nora"]);
});

test("several photos are corrected at once and keep the marked faces", async () => {
  const { id, tag, a, b, nora, second, people, faces } = await threeAlbums();
  assert.deepEqual(await faces.correct(id, nora, [a, "gone"], { name: "Ida" }),
    [{ photoId: a, status: "changed" }, { photoId: "gone", status: "skipped", reason: "gone" }]);
  assert.deepEqual(shown(await faces.tags(id, a)), [["Ida", area]]);
  await assert.rejects(faces.correct(id, nora, [b], { name: "nora" }), ValidationError);
  assert.deepEqual(await faces.correct(id, nora, [a]), [{ photoId: a, status: "skipped", reason: "untagged" }]);
  await tag(a, "Nora");
  await faces.correct(id, nora, [b], { name: "Mum", join: second });
  const mum = (await faces.people(id)).find(({ name }) => name === "Mum")!;
  assert.equal((await faces.person(id, mum.id)).connected!.people.length, 2);
  await faces.correct(id, nora, [a]);
  assert.deepEqual(await people(), [["Ida", 1], ["Mum", 1]]);
});
