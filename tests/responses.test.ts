import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoStore } from "../src/demo-store.ts";
import { createApiStore, GalleryApiError } from "../src/gallery-api.ts";
import { createStore } from "../src/store.ts";

const ada = { name: "Ada", email: "ada@example.com", role: "Admin" } as const;

function storeWithPhotos() {
  const store = createStore(ada);
  const { id } = store.createAlbum({ title: "First", description: "", location: "", date: "" });
  store.addPhotos(id, ["a.png", "b.png"].map((name) => ({ name, url: `blob:${name}`, file: new File([], name) })));
  const [a, b] = store.album(id)!.photos;
  const counts = () => store.album(id)!.photos.map(({ reactionCount = 0, commentCount = 0 }) => [reactionCount, commentCount]);
  return { store, album: id, a: a.id, b: b.id, counts };
}

test("in memory, a second reaction replaces the first and the counts follow", async () => {
  const { store, album, a, counts } = storeWithPhotos();
  assert.equal((await store.responses.react(album, a, "❤️")).mine, "❤️");
  const { mine, items } = await store.responses.react(album, a, "🎉");
  assert.deepEqual([mine, items.map(({ reaction, person }) => [reaction, person?.name])], ["🎉", [["🎉", "Ada"]]]);
  assert.deepEqual(counts(), [[1, 0], [0, 0]]);
  assert.deepEqual(await store.responses.react(album, a, null), { mine: null, items: [] });
  assert.deepEqual(counts(), [[0, 0], [0, 0]]);
});

test("in memory, comments are paged oldest first, added once per request and marked only when changed", async () => {
  const { store: { responses }, album, a, counts } = storeWithPhotos();
  for (let index = 1; index <= 21; index++) await responses.addComment(album, a, ` ${index} `, `request-${index}`);
  await responses.addComment(album, a, "21", "request-21");
  assert.deepEqual(counts(), [[0, 21], [0, 0]]);
  const first = await responses.comments(album, a);
  const second = await responses.comments(album, a, first.cursor!);
  assert.deepEqual([...first.items, ...second.items].map(({ text }) => text), Array.from({ length: 21 }, (_, index) => String(index + 1)));
  assert.equal(second.cursor, null);

  const [{ id }] = first.items;
  assert.equal((await responses.editComment(album, a, id, "1")).editedAt, undefined);
  assert.ok((await responses.editComment(album, a, id, "one")).editedAt);
  await assert.rejects(responses.editComment(album, a, id, "x".repeat(1001)));
  await assert.rejects(responses.addComment(album, a, "  ", "blank"));
  await responses.deleteComment(album, a, id);
  await assert.rejects(responses.editComment(album, a, id, "again"), /deleted/);
  assert.deepEqual(counts(), [[0, 20], [0, 0]]);
});

test("in memory, reactions and comments wait with a binned photo and leave with a deleted one", async () => {
  const { store, album, a, b, counts } = storeWithPhotos();
  for (const id of [a, b]) {
    await store.responses.react(album, id, "❤️");
    await store.responses.addComment(album, id, "Lovely", id);
    store.deletePhoto(album, id);
    await assert.rejects(store.responses.comments(album, id), /not found/);
    await assert.rejects(store.responses.react(album, id, "🎉"), /not found/);
  }
  store.restorePhoto(album, a);
  assert.deepEqual(counts(), [[1, 1]]);
  assert.equal((await store.responses.comments(album, a)).items[0].text, "Lovely");
  store.deletePermanently(album, b);
  // The same ID again, as nothing else shows what is still kept.
  store.addPhotos(album, [{ name: "b.png", url: "blob:b", file: new File([], "b.png") }]);
  Object.assign(store.album(album)!.photos[1], { id: b });
  assert.deepEqual((await store.responses.comments(album, b)).items, []);
});

test("the demo has responses from its fictional people, which an Admin may delete but not edit", async () => {
  const store = createDemoStore(ada);
  const [album] = store.albums();
  const photo = album.photos.find(({ commentCount }) => commentCount === 2)!;
  assert.equal(photo.reactionCount, 2);
  const { items } = await store.responses.comments(album.id, photo.id);
  assert.ok(items.every(({ author, canEdit, canDelete }) => /Sample$/.test(author!.name) && !canEdit && canDelete));
  await assert.rejects(store.responses.editComment(album.id, photo.id, items[0].id, "Changed"), /only your own/);
  await store.responses.deleteComment(album.id, photo.id, items[0].id);
  assert.equal(store.album(album.id)!.photos.find(({ id }) => id === photo.id)!.commentCount, 1);
});

test("the API client sends each change to its own address and keeps the counts in step", async (t) => {
  const album = { id: "one", title: "Album", description: "", location: "", date: "", role: "Reader", photoCount: 1,
    coverPhotoId: null, etag: "v1", responses: { reactions: ["❤️", "🎉", ""], commentLength: 1000 } };
  const author = { id: "u1", name: "Bo", isSelf: true, imageUrl: "" };
  const comment = { id: "c/1", text: "Hi", createdAt: "2026-01-02T03:04:05.000Z", editedAt: "", author, canEdit: true, canDelete: true };
  const calls: unknown[] = [];
  let status = 200;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = String(url).replace("/api/albums/one/", "");
    if (path.endsWith("/albums")) return Response.json({ items: [album], cursor: null, canCreate: false });
    if (path === "photos") return Response.json({ items: [{ id: "p 1", name: "a.jpg", reactionCount: 3, commentCount: 4 }], cursor: null });
    if (path === "users") return Response.json({ items: [], cursor: null });
    if (!/^(reactions|comments)/.test(path)) return Response.json(album);
    calls.push([options?.method ?? "GET", path, options?.body && JSON.parse(String(options.body))].filter(Boolean));
    if (status !== 200) return Response.json({ error: "Please retry." }, { status });
    if (path.startsWith("reactions")) {
      const mine = options?.method === "PUT" ? "🎉" : null;
      return Response.json({ mine, items: [{ reaction: "❤️", person: null }, ...(mine ? [{ reaction: mine, person: author }] : [])] });
    }
    if (options?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(options?.method === "GET" || !options?.method
      ? { items: [comment, { ...comment, id: "c2", author: null, editedAt: comment.createdAt }], cursor: path.includes("cursor") ? null : "n&1" } : comment);
  });
  const store = createApiStore({ id: "user_bo", email: "bo@example.com", ...{ name: "Bo", role: "Reader" } }, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  const counts = () => { const [photo] = store.album("one")!.photos; return [photo.reactionCount, photo.commentCount]; };
  assert.deepEqual(store.album("one")!.responses, { reactions: ["❤️", "🎉"], commentLength: 1000 });
  assert.deepEqual(counts(), [3, 4]);

  const { responses } = store;
  assert.deepEqual((await responses.react("one", "p 1", "🎉")).items.map(({ person }) => person?.name), [undefined, "Bo"]);
  assert.deepEqual(counts(), [2, 4]);
  await responses.react("one", "p 1", null);
  const page = await responses.comments("one", "p 1");
  assert.deepEqual(page.items.map(({ author: by, editedAt }) => [by?.name, editedAt]), [["Bo", undefined], [undefined, comment.createdAt]]);
  await responses.comments("one", "p 1", page.cursor!);
  await responses.addComment("one", "p 1", "Hi", "request");
  assert.deepEqual(counts(), [1, 5]);
  await responses.editComment("one", "p 1", "c/1", "Hi");
  await responses.deleteComment("one", "p 1", "c/1");
  assert.deepEqual(counts(), [1, 4]);
  assert.deepEqual(calls, [
    ["PUT", "reactions/p%201", { reaction: "🎉" }],
    ["DELETE", "reactions/p%201"],
    ["GET", "comments/p%201"],
    ["GET", "comments/p%201?cursor=n%261"],
    ["POST", "comments/p%201", { text: "Hi", requestId: "request" }],
    ["PATCH", "comments/p%201/c%2F1", { text: "Hi" }],
    ["DELETE", "comments/p%201/c%2F1"],
  ]);
  status = 503;
  await assert.rejects(responses.addComment("one", "p 1", "Hi", "request"), GalleryApiError);
  assert.deepEqual(counts(), [1, 4]);
});
