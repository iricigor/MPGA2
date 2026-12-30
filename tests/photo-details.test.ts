import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createApiStore, GalleryApiError } from "../src/gallery-api.ts";
import { hasSamePlace } from "../src/nearby-details.ts";
import { byPeriod, photoDate } from "../src/photo-dates.ts";
import type { Album, GalleryStore } from "../src/store.ts";
import { ada, bob, carol, gallery, id, type Identity } from "./small-gallery.ts";

const user = { id: "user_ada", name: "Ada", email: "ada@example.com", role: "Reader" } as const;
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** The photos as they are shown, below their months or years. */
const arranged = (album: Album) => (["month", "year"] as const).flatMap((unit) => [false, true].map((newestFirst) =>
  byPeriod(album.photos, (photo) => photoDate(photo, album), newestFirst, unit)
    .map(({ key, label, items }) => [key, label, items.map((photo) => [photo.id, photoDate(photo, album)])])));

test("the short list gives the same order, months and shapes as all details, also after dates change", { timeout: 60_000 }, async (t) => {
  const { addPhoto, answer } = await gallery(t);
  const taken = (date: string) => ({ properties: [["Date taken", date], ["Location", "43.70000, -15.90000"]] });
  const turned = { turns: 1, angle: 0, crop: { x: 0, y: 0, width: 1, height: 1 }, brightness: 0, contrast: 0, saturation: 0 };
  const edited = { date: "1998-07-14", edit: JSON.stringify(turned), editVersion: 2, shownWidth: 30, shownHeight: 40 };
  const photos: Record<string, unknown>[] = [
    taken("2026-07-01 18:30"), { fileDate: "2025-02-28T23:30:00.000Z" }, taken("2026-07-01 09:15"), {}, { date: "1998" },
    { date: "2026-07", ...taken("2001-01-01 10:00") }, taken("2026-07-01 18:30"), { uploadedAt: undefined }, taken("not known"),
    { date: "2026-07-01" }, { fileDate: "not a date", uploadedAt: "2026-06-30T22:30:00Z" }, edited,
    { fileDate: "2025-02-28T23:30:00.000Z", tags: '["Sea"]', caption: "Pier" }, { date: "1998" }, { uploadedAt: "2026-06-30T21:30:00Z" },
  ];
  for (const [index, fields] of photos.entries()) await addPhoto(id(index, 1 + index % 2), fields);

  const open = async (identity: Identity, modern: boolean) => {
    const requests: string[] = [];
    const store = createApiStore(user, async () => "token", async (address, options) => {
      requests.push(`${options?.method ?? "GET"} ${String(address)}`);
      const response = await answer(identity)(address, options);
      return modern ? response
        : new Response((await response.text()).replaceAll(/"photoList":\d+,?/g, ""), { status: response.status, headers: response.headers });
    });
    await store.load!();
    await store.loadAlbum!("a");
    return { store, requests, album: () => store.album("a")! };
  };
  for (const identity of [ada, bob, carol]) {
    const [short, complete] = [await open(identity, true), await open(identity, false)];
    const same = (moment: string) =>
      assert.deepEqual(arranged(short.album()), arranged(complete.album()), `${identity.name}, ${moment}`);
    same("with the date of the album");
    assert.ok(short.album().photos.every(({ details, name }) => details === "missing" && name === ""));
    assert.ok(complete.album().photos.every(({ details, name }) => !details && name === "Private name.jpg"));
    assert.ok(!short.requests.some((request) => request.includes("/a/photos")), "not all details are read");
    const layout = ({ photos }: Album) => plain(photos.map(({ id, width, height, shownWidth, shownHeight, editVersion, location, tags }) =>
      ({ id, width, height, shownWidth, shownHeight, editVersion, location, tags })));
    assert.deepEqual(layout(short.album()), layout(complete.album()));
    assert.ok(short.album().photos.every((photo, index) => hasSamePlace(photo, complete.album().photos[index])), "details move nothing");

    if (identity === ada) {
      // Changes of the open album lead to what somebody sees who loads it from now on.
      await short.store.updateAlbum("a", { title: "a", description: "", location: "", date: "" });
      await complete.store.loadAlbum!("a");
      same("without a date of the album");
      for (const [index, date] of [[1, "2026-07-01"], [2, "1998"], [4, ""]] as const) {
        await short.store.setPhotoDate("a", [id(index, 1 + index % 2)], date);
        await complete.store.loadAlbum!("a");
        same(`after photo ${index} got the date "${date}"`);
      }
    }
    await short.store.loadPhotos!("a");
    assert.deepEqual(plain(short.album().photos), plain(complete.album().photos), `${identity.name} gets the same details`);
    same("with all details");
  }
});

interface Entry { readonly id: string; readonly [field: string]: unknown }

/** A service with one album. Answers with details wait while they are held. */
async function opened(t: TestContext, photos: Entry[], { photoList = 50 as number | null, knowsList = true } = {}) {
  const album = () => ({ id: "one", title: "Album", description: "", location: "", date: "", role: "Admin", photoCount: photos.length,
    coverPhotoId: null, etag: "v1", photoList, ...state.about });
  const requests: { method: string; path: string; ids?: string[] }[] = [];
  const state = { photos, hold: undefined as Promise<void> | undefined, holdPhoto: undefined as Promise<void> | undefined,
    holdAlbums: undefined as Promise<void> | undefined, about: {} as object, users: [] as object[],
    failure: undefined as Response | undefined, most: 0, thumbnail: {} as object };
  let running = 0;
  const brief = ({ id, date, editVersion }: Entry) => ({ id, date, editVersion });
  const respond = async (method: string, path: string, body: { photoIds?: string[]; date?: string }): Promise<Response> => {
    if (path === "/api/albums") {
      const answer = Response.json({ items: [album()], cursor: null, canCreate: true, favorites: true, overview: true });
      await state.holdAlbums;
      return answer;
    }
    if (path === "/api/albums/one") return Response.json(album());
    if (path === "/api/albums/one/users") return Response.json({ items: state.users, cursor: null });
    if (path === "/api/albums/one/photos" && method === "GET") return Response.json({ items: state.photos, cursor: null });
    if (path === "/api/albums/one/photos" && method === "PATCH") return Response.json({ items: body.photoIds!.map((id) => ({ id, date: body.date })), album: album() });
    if (path === "/api/albums/one/photo-list" && knowsList) {
      if (method === "GET") return Response.json({ items: state.photos.map(brief), cursor: null });
      const answer = state.photos.filter(({ id }) => body.photoIds!.includes(id)).map((photo) => ({ ...photo, thumbnail: state.thumbnail }));
      state.most = Math.max(state.most, ++running);
      await state.hold;
      running--;
      return state.failure?.clone() ?? Response.json({ items: answer }, { status: 201 });
    }
    if (path.startsWith("/api/overview?")) return Response.json({ albums: [], cursor: null });
    if (path.endsWith("/thumbnail")) return Response.json({ url: `https://photos.blob.core.windows.net/asked/${path.split("/")[5]}`, expiresOn: "2126-01-01T00:00:00Z" });
    if (path.endsWith("/favorite")) return Response.json({ favorite: method === "PUT" });
    if (path === "/api/albums/one/photos/moved") {
      return Response.json({ error: "Moved.", code: "photo_moved", movedTo: { albumId: "two", photoId: "there" } }, { status: 404 });
    }
    const single = method === "GET" && state.photos.find(({ id }) => path === `/api/albums/one/photos/${id}`);
    if (single) {
      await state.holdPhoto;
      return Response.json({ ...single, properties: [] });
    }
    if (method === "DELETE") {
      state.photos = state.photos.filter(({ id }) => !path.endsWith(`/${id}`));
      return Response.json({ cleanupPending: false, album: { ...album(), photoCount: state.photos.length } });
    }
    return new Response("Not found", { status: 404 });
  };
  const store = createApiStore(user, async () => "token", async (address, options) => {
    const path = String(address);
    const method = options?.method ?? "GET";
    const body = JSON.parse(String(options?.body ?? "{}"));
    requests.push({ method, path, ...(body.photoIds && { ids: body.photoIds }) });
    return respond(method, path, body);
  }) as Required<GalleryStore>;
  await store.load();
  const holdDetails = () => {
    let release!: () => void;
    state.hold = new Promise((resolve) => { release = () => { state.hold = undefined; resolve(); }; });
    t.after(release);
    return release;
  };
  const asked = () => requests.flatMap(({ method, path, ids }) => method === "POST" && path.endsWith("/photo-list") ? [ids!.join()] : []);
  return { store, state, requests, holdDetails, asked, photos: () => store.album("one")!.photos };
}
const names = (photos: Album["photos"]) => photos.map(({ id, name, details }) => `${id} ${name || "-"}${details ? ` ${details}` : ""}`);
const numbered = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `p${index}`, name: `${index}.jpg` }));

test("an album opens with one round of requests, or as before with an older service", async (t) => {
  const open = async (options?: { photoList?: null; knowsList?: boolean }) => {
    const { store, requests, photos } = await opened(t, numbered(2), options);
    requests.length = 0;
    const loading = store.loadAlbum("one");
    await settled();
    const first = requests.map(({ path }) => path.replace("/api/albums/one", "")).sort();
    await loading;
    return { first, paths: requests.map(({ path }) => path.replace("/api/albums/one", "")).sort(), names: names(photos()) };
  };
  const together = ["", "/photo-list", "/users"];
  assert.deepEqual(await open(), { first: together, paths: together, names: ["p0 - missing", "p1 - missing"] });
  assert.deepEqual((await open({ photoList: null })).paths, ["", "/photos", "/users"]);
  const older = await open({ knowsList: false });
  assert.deepEqual([older.paths, older.names], [["", "/photo-list", "/photos", "/users"], ["p0 0.jpg", "p1 1.jpg"]],
    "the website can be newer than the service for a few minutes");
});

test("details come for up to 50 photos at once in four requests at a time, and only once", async (t) => {
  const { store, state, asked, photos, holdDetails } = await opened(t, numbered(320));
  await store.loadAlbum("one");
  const release = holdDetails();
  const near = store.loadPhotos("one", ["p7", "p3"]);
  const all = store.loadPhotos("one");
  const again = store.loadPhotos("one", ["p3"]);
  await settled();
  assert.deepEqual(asked().map((ids) => ids.split(",").length), [2, 50, 50, 50, 50]);
  assert.equal(asked()[0], "p7,p3", "in the order asked for");
  release();
  await Promise.all([near, again]);
  assert.ok(photos().filter(({ id }) => ["p3", "p7"].includes(id)).every(({ name, details }) => name && !details));
  await all;
  assert.deepEqual(names(photos()), numbered(320).map(({ id, name }) => `${id} ${name}`), "complete, in the same order");
  assert.equal(new Set(asked().flatMap((ids) => ids.split(","))).size, 320);
  assert.equal(asked().join().split(",").length, 320, "nothing is asked for twice");
  assert.equal(state.most, 5);
  await store.loadPhotos("one");
  await store.loadPhotos("other");
  assert.equal(asked().length, 8);
});

test("a photo that is gone leaves the album with its details, while a failure removes nothing", async (t) => {
  const { store, state, photos } = await opened(t, numbered(3));
  await store.loadAlbum("one");
  state.failure = Response.json({ error: "Please retry." }, { status: 503 });
  await assert.rejects(store.loadPhotos("one"), (error: unknown) => error instanceof GalleryApiError && error.status === 503);
  assert.deepEqual(names(photos()), ["p0 - missing", "p1 - missing", "p2 - missing"]);
  assert.equal(store.album("one")!.photoCount, 3);

  state.failure = undefined;
  state.photos = state.photos.filter(({ id }) => id !== "p1");
  assert.deepEqual(names(await store.loadPhotos("one", ["p2", "p1"])), ["p2 2.jpg"]);
  assert.deepEqual(names(photos()), ["p0 - missing", "p2 2.jpg"]);
  assert.equal(store.album("one")!.photoCount, 2);
  assert.deepEqual(names(await store.loadPhotos("one")), ["p0 0.jpg", "p2 2.jpg"]);
});

test("whoever asks for photos gets them all, even if the list of albums is loaded again meanwhile", async (t) => {
  const { store, photos, holdDetails } = await opened(t, numbered(120));
  const complete = numbered(120).map(({ id, name }) => `${id} ${name}`);
  await store.loadAlbum("one");
  await store.loadPhotos("one", ["p0"]);
  const release = holdDetails();
  const loading = store.loadPhotos("one");
  await store.load();
  assert.deepEqual(names(photos()).slice(0, 2), ["p0 0.jpg", "p1 - missing"]);
  release();
  assert.deepEqual(names(await loading), complete);
  assert.deepEqual(names(photos()), complete);

  const older = await opened(t, numbered(3), { photoList: null });
  await older.store.loadAlbum("one");
  assert.deepEqual(names(await older.store.loadPhotos("one", ["p2", "p0"])), ["p2 2.jpg", "p0 0.jpg"], "an older service gave all details at once");
});

test("a list of albums keeps the photos and members of an album, and undoes no newer change", async (t) => {
  const { store, state } = await opened(t, numbered(2));
  const known = () => {
    const { title, etag, role, photos, users } = store.album("one")!;
    return [title, etag, role, photos.length, users.length];
  };
  state.users = [{ id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader", isSelf: false, etag: "u1" }];
  let arrive!: () => void;
  state.holdAlbums = new Promise((resolve) => { arrive = resolve; });
  const late = store.load();
  await store.loadAlbum("one");
  state.about = { title: "Renamed", etag: "v2" };
  await store.updateAlbum("one", { title: "Renamed", description: "", location: "", date: "" });
  arrive();
  await late;
  assert.deepEqual(known(), ["Renamed", "v2", "Admin", 2, 1]);

  state.about = { title: "Renamed again", etag: "v3" };
  await store.load();
  assert.deepEqual(known(), ["Renamed again", "v3", "Admin", 2, 1]);
  state.about = { role: null };
  await store.load();
  assert.deepEqual(known(), ["Album", undefined, null, 0, 0], "nothing is left after access was lost");
});

test("details that arrive late do not undo what the user changed meanwhile", async (t) => {
  const { store, state, asked, photos, holdDetails } = await opened(t, numbered(4));
  await store.loadAlbum("one");
  const release = holdDetails();
  const loading = store.loadPhotos("one");
  await settled();
  await store.setPhotoDate("one", ["p0"], "1998");
  await store.setFavorite("one", "p1", true);
  await store.deletePhoto("one", "p2");
  state.photos = state.photos.map((photo) => photo.id === "p0" ? { ...photo, date: "1998" } : photo.id === "p1" ? { ...photo, favorite: true } : photo);
  release();
  assert.deepEqual(names(await loading), ["p0 0.jpg", "p1 1.jpg", "p3 3.jpg"]);
  assert.deepEqual(asked(), ["p0,p1,p2,p3", "p0,p1"], "what changed is asked for again");
  assert.deepEqual(names(photos()), ["p0 0.jpg", "p1 1.jpg", "p3 3.jpg"], "a deleted photo stays away");
  assert.deepEqual(photos().map(({ date, favorite }) => [date, favorite]), [["1998", undefined], [undefined, true], [undefined, undefined]]);
  assert.equal(store.album("one")!.photoCount, 3);
});

test("an album that is loaded again shows what it knew until newer details arrive", async (t) => {
  const { store, state, asked, photos, holdDetails } = await opened(t, [{ id: "p0", name: "a.jpg", canDelete: true }, { id: "p1", name: "b.jpg" }, { id: "p2", name: "c.jpg" }]);
  await store.loadAlbum("one");
  await store.loadPhotos("one", ["p0", "p1"]);
  state.photos = [{ id: "p0", name: "a.jpg", date: "1998" }, { id: "p1", name: "b.jpg", editVersion: 1 }, { id: "p2", name: "c.jpg" }];
  await store.loadAlbum("one");
  assert.deepEqual(names(photos()), ["p0 a.jpg outdated", "p1 - missing", "p2 - missing"], "an edited photo has another picture");
  assert.deepEqual([photos()[0].date, photos()[0].canDelete], ["1998", true]);

  const release = holdDetails();
  const loading = store.loadPhotos("one", ["p0"]);
  await settled();
  state.photos = state.photos.map((photo) => photo.id === "p0" ? { ...photo, name: "newer.jpg" } : photo);
  await store.loadAlbum("one");
  release();
  await loading;
  assert.deepEqual(names(photos()).slice(0, 1), ["p0 newer.jpg"], "an answer from before the album was loaded again does not count");
  assert.deepEqual([photos()[0].canDelete, asked().at(-1)], [false, "p0"]);
});

test("a linked photo is there before its album, and stays complete when the album arrives", async (t) => {
  const { store, state, requests, photos } = await opened(t, numbered(3));
  requests.length = 0;
  const found = await store.findPhoto("one", "p1");
  assert.deepEqual([names([found!.photo!]), names(photos())], [["p1 1.jpg"], ["p1 1.jpg"]]);
  assert.deepEqual(requests.map(({ path }) => path), ["/api/albums/one/photos/p1"]);
  await store.setFavorite("one", "p1", true);
  await store.loadAlbum("one");
  assert.deepEqual(names(photos()), ["p0 - missing", "p1 1.jpg outdated", "p2 - missing"], "in its place, with what is known");
  assert.equal(photos()[1].favorite, true);

  await store.findPhoto("one", "p2");
  assert.deepEqual(names(photos()), ["p0 - missing", "p1 1.jpg outdated", "p2 2.jpg"]);
  assert.deepEqual(plain(await store.findPhoto("one", "moved")), { place: { albumId: "two", photoId: "there" } });
  assert.equal(await store.findPhoto("one", "gone"), undefined);
  const { photos: before } = state;
  await store.deletePhoto("one", "p2");
  state.photos = before;
  await store.findPhoto("one", "p2");
  assert.deepEqual(names(photos()), ["p0 - missing", "p1 1.jpg outdated"], "a deleted photo stays away");
});

test("the answer for a linked photo does not undo what the user changed since the album arrived", async (t) => {
  const { store, state, photos } = await opened(t, numbered(3));
  const late = Promise.withResolvers<void>();
  state.holdPhoto = late.promise;
  const linked = ["p0", "p1", "p2"].map((photoId) => store.findPhoto("one", photoId));
  await store.loadAlbum("one");
  await store.loadPhotos("one", ["p0"]);
  await store.setFavorite("one", "p0", true);
  await store.setPhotoDate("one", ["p1"], "1998");
  late.resolve();
  await Promise.all(linked);
  assert.deepEqual(names(photos()), ["p0 0.jpg", "p1 - missing", "p2 2.jpg"]);
  assert.deepEqual([photos()[0].favorite, photos()[1].date], [true, "1998"]);
});

test("the address of a thumbnail comes with the details, also when they are still on their way", async (t) => {
  const { store, state, requests, photos, holdDetails } = await opened(t, numbered(3));
  const address = "https://photos.blob.core.windows.net/with-details";
  state.thumbnail = { url: address, expiresOn: "2126-01-01T00:00:00Z" };
  await store.loadAlbum("one");
  await store.onThisDay("2026-07-01");
  requests.length = 0;
  const release = holdDetails();
  const loading = store.loadPhotos("one", ["p0"]);
  const thumbnail = photos()[0].media!("thumbnail");
  await settled();
  release();
  await loading;
  assert.equal(await thumbnail, address);
  assert.equal(await photos()[0].media!("thumbnail"), address);
  await store.onThisDay("2026-07-01");
  assert.deepEqual(requests.map(({ method }) => method), ["POST"], "neither the thumbnail nor the start page asks again");
  assert.match(await photos()[0].media!("thumbnail", true), /asked\/p0$/, "an address that does not work is asked for again");

  state.thumbnail = { url: "https://elsewhere.example/picture", expiresOn: "2126-01-01T00:00:00Z" };
  await store.loadPhotos("one", ["p1"]);
  assert.match(await photos()[1].media!("thumbnail"), /asked\/p1$/, "other servers are never used");
  assert.match(await photos()[2].media!("thumbnail"), /asked\/p2$/, "a thumbnail does not need details");
});
