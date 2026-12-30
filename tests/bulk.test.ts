import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { describeActivity } from "../src/activity.ts";
import { combine, deleting, describeBulk, moving, runBulk, tagging } from "../src/bulk.ts";
import { createDemoStore } from "../src/demo-store.ts";
import { createApiStore, GalleryApiError } from "../src/gallery-api.ts";
import { DescriptionConflict } from "../src/store.ts";
import type { GalleryStore, Photo } from "../src/store.ts";
import { changeTags } from "../src/tags.ts";

const never = new AbortController().signal;
const demo = () => {
  const store = createDemoStore({ name: "Ada", email: "ada@example.com", role: "Admin" });
  const albumOf = (title: string) => store.albums().find((album) => album.title === title)!;
  return { store, weekend: albumOf("Sample weekend"), autumn: albumOf("Autumn in Šarac") };
};

test("a delete that fails in part goes on, says what was skipped, and is completed by a retry", async () => {
  const { store, weekend } = demo();
  const ids = weekend.photos.map(({ id }) => id);
  const answers = new Map<string, number>([[ids[1], 503], [ids[2], 403], [ids[3], 404]]);
  const work = deleting({ ...store, deletePhoto(albumId, id) {
    const status = answers.get(id);
    if (status) throw new GalleryApiError(status, "The gallery is busy.");
    return store.deletePhoto(albumId, id);
  } } as GalleryStore, weekend.id);
  const seen: number[] = [];
  const first = await runBulk({ ids, signal: never, work, onProgress: (finished) => seen.push(finished) });
  assert.deepEqual(first, {
    done: [ids[0], ids[4], ids[5]], skipped: [{ id: ids[2], reason: "forbidden" }, { id: ids[3], reason: "gone" }],
    left: [ids[1]], stopped: false, message: "The gallery is busy.",
  });
  assert.deepEqual(seen, [1, 1, 2, 3, 4, 5]);
  const describe = (result: typeof first) =>
    describeBulk(result, { done: (photos) => `${photos} moved to the recycle bin`, verb: "delete", source: weekend });
  assert.deepEqual(describe(first), [
    "3 photos moved to the recycle bin.", "1 photo skipped: you can delete only photos that you added.",
    '1 photo skipped: no longer in "Sample weekend".', "1 photo left unchanged: The gallery is busy.",
  ]);
  answers.clear();
  const both = combine(first, await runBulk({ ids: first.left, signal: never, work }));
  assert.deepEqual(both.left, []);
  assert.equal(describe(both)[0], "4 photos moved to the recycle bin.");
  assert.equal(store.album(weekend.id)!.photos.length, 2);
});

test("an action ends when nothing works any more, and when it is stopped", async () => {
  const tried: string[] = [];
  const failing = (error: Error) => runBulk({
    ids: ["a", "b", "c", "d", "e"], signal: never, work: async ([id]) => { tried.push(id); throw error; },
  });
  assert.equal((await failing(new Error("Offline."))).left.length, 5);
  assert.deepEqual(tried.splice(0), ["a", "b", "c"]);
  await failing(new GalleryApiError(401, "Sign in again."));
  assert.deepEqual(tried, ["a"]);

  const stop = new AbortController();
  const result = await runBulk({
    ids: ["a", "b", "c"], signal: stop.signal,
    work: async ([id]) => { stop.abort(); return [{ id, status: "done" }]; },
  });
  assert.deepEqual([result.done, result.left, result.stopped], [["a"], ["b", "c"], true]);
});

test("tags are added to and removed from what each photo has, also after somebody else changed it", async () => {
  assert.deepEqual(changeTags(["Lake", "old  Town"], { add: ["lake", "Alps"], remove: ["Old town"] }), ["Lake", "Alps"]);
  assert.equal(changeTags(Array.from({ length: 20 }, (_, index) => `T${index}`), { add: ["More"], remove: [] }), undefined);

  const photo = (id: string, tags: string[]): Photo => ({ id, name: id, url: "", caption: `About ${id}`, tags, descriptionVersion: 1 });
  const photos = [photo("a", ["Lake"]), photo("b", ["Alps"]), photo("full", Array.from({ length: 20 }, (_, index) => `T${index}`))];
  const saved: unknown[] = [];
  const store = {
    album: () => ({ photos }),
    async describePhoto(_album: string, id: string, description: unknown, version: number) {
      if (id === "a" && version === 1) throw new DescriptionConflict({ ...photos[0], caption: "Theirs", tags: ["Snow"], descriptionVersion: 2 });
      saved.push([id, description, version]);
    },
  } as unknown as GalleryStore;
  const result = await runBulk({
    ids: ["a", "b", "full", "missing"], signal: never, work: tagging(store, "one", { add: ["Alps"], remove: ["Lake"] }),
  });
  assert.deepEqual(saved, [["a", { caption: "Theirs", tags: ["Snow", "Alps"] }, 2]], "photos that need no change are not saved");
  assert.deepEqual([result.done, result.skipped], [["a", "b"], [{ id: "full", reason: "full" }, { id: "missing", reason: "gone" }]]);
});

test("in the demo, a moved photo keeps its details, loses reactions, comments and the star, and can be followed", async () => {
  const { store, weekend, autumn } = demo();
  const [first, second] = weekend.photos;
  store.describePhoto(weekend.id, first.id, { caption: "Kept", tags: ["Kept"] }, first.descriptionVersion ?? 0);
  store.setFavorite(weekend.id, first.id, true);
  store.setCover(weekend.id, first.id);
  const result = await runBulk({ ids: [first.id, "missing"], size: 10, signal: never, work: moving(store, weekend.id, autumn.id) });
  assert.deepEqual([result.done, result.skipped, result.left], [[first.id], [{ id: "missing", reason: "gone" }], []]);

  const arrived = store.album(autumn.id)!.photos.at(-1)!;
  assert.notEqual(arrived.id, first.id);
  assert.deepEqual([arrived.name, arrived.caption, arrived.tags, arrived.uploadedAt, arrived.uploader, arrived.file, arrived.favorite],
    [first.name, "Kept", ["Kept"], first.uploadedAt, first.uploader, first.file, false]);
  assert.ok(!store.favorites().some(({ id }) => id === arrived.id || id === first.id));
  assert.ok(!store.album(weekend.id)!.photos.some(({ id }) => id === first.id));
  assert.equal(store.album(weekend.id)!.coverPhotoId, undefined);
  const [out] = store.activity(weekend.id).entries;
  const [into] = store.activity(autumn.id).entries;
  assert.equal(describeActivity(out), "You moved 1 photo to “Autumn in Šarac”");
  assert.equal(describeActivity(into), "You moved 1 photo here from “Sample weekend”");
  assert.equal(describeActivity({ ...into, album: null }), "You moved 1 photo here from another album");

  assert.deepEqual(await store.findPhoto(weekend.id, first.id), { place: { albumId: autumn.id, photoId: arrived.id } });
  assert.equal((await store.findPhoto(weekend.id, second.id))?.photo?.id, second.id);
  assert.equal(await store.findPhoto(weekend.id, "never-existed"), undefined);
  await store.movePhotos(autumn.id, [arrived.id], weekend.id);
  const back = store.album(weekend.id)!.photos.at(-1)!;
  assert.deepEqual(await store.findPhoto(weekend.id, first.id), { place: { albumId: weekend.id, photoId: back.id } });
  store.deletePhoto(weekend.id, back.id);
  assert.deepEqual(await store.findPhoto(weekend.id, first.id), {});
});

const user = { id: "user_ada", name: "Ada", email: "ada@example.com", role: "Reader" } as const;
const album = (id: string, photoCount: number) => ({
  id, title: id, description: "", location: "", date: "", role: "Contributor", photoCount, coverPhotoId: null, etag: "v1", movePhotos: 20 });

async function apiStore(t: TestContext, answer: (body: { photoIds: string[] }) => Response) {
  const moves: string[][] = [];
  t.mock.method(globalThis, "fetch", async (address: string, options?: RequestInit) => {
    const path = new URL(address, "https://galleb.test").pathname;
    if (path.endsWith("/move")) {
      const body = JSON.parse(String(options!.body));
      moves.push(body.photoIds);
      return answer(body);
    }
    if (path.endsWith("/users")) return Response.json({ items: [], cursor: null });
    if (path.endsWith("/photos")) return Response.json({ items: ["a", "b", "c"].map((id) => ({ id, name: id })), cursor: null });
    if (path.includes("/photos/")) {
      return Response.json({ error: "Moved.", code: "photo_moved", movedTo: path.endsWith("/a") ? { albumId: "two", photoId: "new-a" } : null },
        { status: 404 });
    }
    return Response.json(path === "/api/albums" ? { items: [album("one", 3), album("two", 0)], cursor: null, canCreate: true } : album("one", 3));
  });
  const store = createApiStore(user, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  return { store, moves };
}

test("a move whose answer was lost is repeated, and the album keeps only what stayed there", async (t) => {
  let lost = true;
  const { store, moves } = await apiStore(t, ({ photoIds }) => {
    if (lost) {
      lost = false;
      throw new TypeError("fetch failed");
    }
    return Response.json({
      items: photoIds.map((id) => id === "a" ? { id, status: "moved", newId: "new-a" }
        : id === "b" ? { id, status: "skipped", reason: "forbidden" } : { id, status: "failed", reason: "retry" }),
      cleanupPending: false, album: album("one", 2), target: album("two", 1),
    }, { status: 201 });
  });
  const result = await runBulk({ ids: ["a", "b", "c"], size: 10, signal: never, work: moving(store, "one", "two") });
  assert.deepEqual([result.done, result.skipped, result.left], [["a"], [{ id: "b", reason: "forbidden" }], ["c"]]);
  assert.deepEqual(moves, [["a", "b", "c"], ["a", "b", "c"]]);
  assert.deepEqual(store.album("one")!.photos.map(({ id }) => id), ["b", "c"]);
  assert.equal(store.album("two")!.photoCount, 1);
  assert.deepEqual(await store.findPhoto("one", "a"), { place: { albumId: "two", photoId: "new-a" } });
  assert.deepEqual(await store.findPhoto("one", "b"), { place: undefined });
});

test("a move that the other album refuses ends at once and changes nothing", async (t) => {
  const { store, moves } = await apiStore(t, () => Response.json({ error: "You cannot add photos there." }, { status: 403 }));
  const result = await runBulk({ ids: ["a", "b", "c"], size: 1, signal: never, work: moving(store, "one", "two") });
  assert.deepEqual([result.left, result.message, moves.length], [["a", "b", "c"], "You cannot add photos there.", 1]);
  assert.equal(store.album("one")!.photos.length, 3);
});
