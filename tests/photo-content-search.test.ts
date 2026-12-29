import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { createGalleryApi, partitionKey, albumKey, memberKey, photoKey } = require("./gallery");
const { fingerprintKey, saveFingerprint } = require("./photo-search");
const { TableClient } = require("@azure/data-tables");

type Identity = { subject: string; name: string; emails: string[] };
const ada: Identity = { subject: "user_ada", name: "Ada", emails: ["ada@example.com"] };
const bob: Identity = { subject: "user_bob", name: "Bob", emails: ["bob@example.com"] };

const id = (index: number) => `${String(index).padStart(21, "0")}-00000000-0000-4000-8000-000000000000`;

/** A fingerprint with the given score for every search text, whose own fingerprint is the first axis. */
const scoring = (score: number) => Float32Array.from({ length: 768 }, (_, index) => index === 0 ? score : index === 1 ? Math.sqrt(1 - score * score) : 0);

async function gallery(t: TestContext) {
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "Content", { allowInsecureConnection: true });
  await table.createTable();
  const add = (rowKey: string, row: Record<string, unknown>) => table.createEntity({ partitionKey, rowKey, ...row });
  const addAlbum = async (albumId: string, details: Record<string, unknown>, ...members: Identity[]) => {
    await add(albumKey(albumId), {
      kind: "album", id: albumId, title: `Album ${albumId}`, description: "", location: "", date: "", photoCount: 0, coverPhotoId: "", revision: 0, ...details,
    });
    for (const { subject, name, emails: [email] } of members) {
      await add(memberKey(albumId, email), { kind: "membership", id: `${albumId}-${name}`, albumId, email, name, role: "Reader", subject });
    }
  };
  /** Without a score the photo was not processed yet. */
  const addPhoto = async (albumId: string, photoId: string, score?: number, fields: Record<string, unknown> = {}) => {
    await add(photoKey(albumId, photoId), {
      kind: "photo", state: "ready", albumId, id: photoId, name: `${albumId} ${score}.jpg`, contentType: "image/jpeg", size: 1, width: 1, height: 1,
      tags: "[]", properties: "[]", uploadedAt: "2026-05-01T12:00:00Z", ...fields,
    });
    if (score !== undefined) await saveFingerprint(table, albumId, photoId, scoring(score));
  };
  const texts: string[] = [];
  const respond = (identity: Identity, query: Record<string, string>, options: Record<string, unknown> = {}, context?: unknown) => createGalleryApi({
    table, authenticate: async () => identity, photoSearch: {},
    describeText: async (text: string) => {
      texts.push(text);
      return scoring(1);
    },
    ...options,
  })({
    method: "GET", params: { resource: "photo-search" }, headers: new Headers(),
    url: `http://localhost/api/photo-search?${new URLSearchParams(query)}`,
  }, context);
  const find = async (identity: Identity, query: Record<string, string> = { q: "a dog" }, options = {}) => {
    const { status, jsonBody } = await respond(identity, query, options);
    assert.equal(status, 200, JSON.stringify(jsonBody));
    return jsonBody;
  };
  const names = async (identity: Identity) => (await find(identity)).items.map(({ name }: { name: string }) => name);
  return { table, add, addAlbum, addPhoto, texts, respond, find, names };
}

test("the best photos of all open albums come first, twelve at a time", { timeout: 60_000 }, async (t) => {
  const { addAlbum, addPhoto, find, texts } = await gallery(t);
  await addAlbum("sea", { photoSearch: true }, ada);
  await addAlbum("city", { photoSearch: true }, ada);
  for (let index = 1; index <= 30; index++) await addPhoto(index % 2 ? "sea" : "city", id(index), index / 100);
  await addPhoto("city", "an-older-id", 0.5);

  const first = await find(ada);
  assert.deepEqual(first.items.map(({ name }: { name: string }) => name), ["city 0.5.jpg",
    ...Array.from({ length: 11 }, (_, at) => 30 - at).map((index) => `${index % 2 ? "sea" : "city"} ${index / 100}.jpg`)]);
  assert.equal(first.items[1].albumId, "city");
  assert.equal(first.items[1].albumTitle, "Album city");
  assert.equal(first.items[1].canDelete, false);
  assert.equal(first.waiting, 0);
  const second = await find(ada, { q: "a dog", cursor: first.cursor });
  const third = await find(ada, { q: "a dog", cursor: second.cursor });
  assert.equal(third.items.length, 7);
  assert.equal(third.cursor, null);
  const all = [first, second, third].flatMap(({ items }) => items);
  assert.equal(new Set(all.map((photo) => `${photo.albumId} ${photo.id}`)).size, 31);
  assert.deepEqual(new Set(texts), new Set(["a dog"]));
  assert.doesNotMatch(JSON.stringify(first), /score|data|fingerprint/i);
});

test("photos and counts come only from open albums with photo search on", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, find, names, texts, respond } = await gallery(t);
  await addAlbum("shared", { photoSearch: true }, ada, bob);
  await addAlbum("off", { photoSearch: false }, ada);
  await addAlbum("never", {}, ada);
  await addAlbum("private", { photoSearch: true }, bob);
  for (const album of ["shared", "off", "never", "private"]) {
    await addPhoto(album, id(1), 0.5);
    await addPhoto(album, id(2));
  }
  assert.deepEqual(await names(ada), ["shared 0.5.jpg"]);
  assert.equal((await find(ada)).waiting, 1);
  assert.equal((await find(bob)).waiting, 2);

  await table.deleteEntity(partitionKey, memberKey("shared", "ada@example.com"));
  texts.length = 0;
  assert.deepEqual(await find(ada), { items: [], waiting: 0, cursor: null });
  assert.deepEqual(texts, [], "the model is not needed without an album");

  await table.deleteEntity(partitionKey, memberKey("off", "ada@example.com"));
  await table.deleteEntity(partitionKey, memberKey("never", "ada@example.com"));
  assert.equal((await respond(ada, { q: "a dog" })).status, 403);
});

test("an album that closes during the search leaves nothing in the answer", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, find } = await gallery(t);
  await addAlbum("stays", { photoSearch: true }, ada);
  for (const album of ["leaves", "stops"]) await addAlbum(album, { photoSearch: true }, ada);
  for (const album of ["stays", "leaves", "stops"]) {
    await addPhoto(album, id(1), 0.5);
    await addPhoto(album, id(2));
  }
  const { items, waiting } = await find(ada, { q: "a dog" }, {
    describeText: async () => {
      await table.deleteEntity(partitionKey, memberKey("leaves", "ada@example.com"));
      await table.updateEntity({ partitionKey, rowKey: albumKey("stops"), photoSearch: false }, "Merge");
      return scoring(1);
    },
  });
  assert.deepEqual(items.map(({ albumId }: { albumId: string }) => albumId), ["stays"]);
  assert.equal(waiting, 1);
});

test("only photos on show are found, and the others are not counted as being processed", { timeout: 60_000 }, async (t) => {
  const { table, add, addAlbum, addPhoto, find } = await gallery(t);
  await addAlbum("sea", { photoSearch: true }, ada);
  await addPhoto("sea", id(1), 0.1);
  await addPhoto("sea", id(2), 0.9, { state: "binned", deletedAt: "2026-05-02T12:00:00Z" });
  await addPhoto("sea", id(3), undefined, { state: "binned", deletedAt: "2026-05-02T12:00:00Z" });
  await addPhoto("sea", id(4), undefined, { state: "pending" });
  await saveFingerprint(table, "sea", id(5), scoring(0.9));
  await addPhoto("sea", id(6));
  await add(fingerprintKey("sea", id(6)), { kind: "fingerprint-failed", version: 1 });
  await addPhoto("sea", id(7));
  await add(fingerprintKey("sea", id(7)), { kind: "fingerprint", version: 0, data: Buffer.alloc(2) });
  await addPhoto("sea", id(8));
  const { items, waiting, cursor } = await find(ada);
  assert.deepEqual(items.map((photo: { id: string }) => photo.id), [id(1)]);
  assert.equal(waiting, 2, "one photo has no row and one belongs to another version");
  assert.equal(cursor, null);
});

test("an album with more photos than one page is compared completely", { timeout: 120_000 }, async (t) => {
  const { table, addAlbum, addPhoto, find } = await gallery(t);
  await addAlbum("large", { photoSearch: true }, ada);
  const { packFingerprint } = require("./photo-search");
  const low = packFingerprint(scoring(0.01));
  for (let start = 1; start <= 2100; start += 100) {
    const indexes = Array.from({ length: 100 }, (_, at) => start + at);
    await table.submitTransaction(indexes.map((index) => ["create", {
      partitionKey, rowKey: photoKey("large", id(index)), kind: "photo", state: "ready", albumId: "large", id: id(index), name: "x", tags: "[]", properties: "[]",
    }]));
    await table.submitTransaction(indexes.filter((index) => index % 1000).map((index) => ["create", {
      partitionKey, rowKey: fingerprintKey("large", id(index)), kind: "fingerprint", version: 1, data: low,
    }]));
  }
  await addPhoto("large", id(5000), 0.8);
  await saveFingerprint(table, "large", id(1500), scoring(0.9));
  const { items, waiting } = await find(ada);
  assert.deepEqual(items.slice(0, 2).map((photo: { id: string }) => photo.id), [id(1500), id(5000)]);
  assert.equal(items.length, 12);
  assert.equal(waiting, 2);
});

test("the search text is required, limited and tied to its next page", { timeout: 60_000 }, async (t) => {
  const { addAlbum, addPhoto, find, respond } = await gallery(t);
  await addAlbum("sea", { photoSearch: true }, ada);
  for (let index = 1; index <= 13; index++) await addPhoto("sea", id(index), 0.1);
  const { cursor } = await find(ada);
  for (const query of [{}, { q: "  " }, { q: "x".repeat(201) }, { q: "a cat", cursor }, { q: "a dog", cursor: "nonsense" }]) {
    assert.equal((await respond(ada, query as Record<string, string>)).status, 400, JSON.stringify(query));
  }
});

test("nothing answers while the setting is off, and a failure does not log the search text", { timeout: 60_000 }, async (t) => {
  const { addAlbum, addPhoto, respond, texts } = await gallery(t);
  await addAlbum("sea", { photoSearch: true }, ada);
  await addPhoto("sea", id(1), 0.5);
  assert.equal((await respond(ada, { q: "a dog" }, { photoSearch: undefined })).status, 404);
  assert.deepEqual(texts, []);

  const logged: unknown[] = [];
  const { status, jsonBody } = await respond(ada, { q: "a secret" }, {
    describeText: async (text: string) => { throw new Error(`No model for ${text}`); },
  }, { error: (...entry: unknown[]) => logged.push(entry) });
  assert.equal(status, 503);
  assert.equal(logged.length, 1);
  assert.doesNotMatch(JSON.stringify([logged, jsonBody]), /secret/);
});