import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { createGalleryApi, partitionKey, albumKey, batchKey, commentPrefix, memberKey, photoKey, reactionPrefix } = require("./gallery");
const { sweep } = require("./photos");
const { countResponses } = require("./responses");
const { TableClient } = require("@azure/data-tables");

type Identity = { subject: string; name: string; emails: string[] };
type Entry = { id: string; [field: string]: unknown };
const person = (name: string): Identity => ({ subject: `user_${name}`, name, emails: [`${name.toLowerCase()}@example.com`] });
const [ada, bob, carol, eve] = ["Ada", "Bob", "Carol", "Eve"].map(person);

const batch = (upload: number) => `00000000-0000-4000-8000-${String(upload).padStart(12, "0")}`;
const id = (index: number, upload = 1) => `${String(upload).padStart(12, "0")}${String(index).padStart(9, "0")}-${batch(upload)}`;
const uploadedAt = "2026-05-01T12:00:00Z";

async function gallery(t: TestContext) {
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "PhotoList", { allowInsecureConnection: true });
  await table.createTable();
  const filters: string[] = [];
  const listEntities = table.listEntities.bind(table);
  table.listEntities = (options: { queryOptions: { filter: string } }) => {
    filters.push(options.queryOptions.filter);
    return listEntities(options);
  };
  const media = {
    remove: async () => {},
    link: async (prefix: string, variant: string) => {
      if (prefix === "broken") throw new Error("no address");
      return { url: `https://photos.example/${prefix}/${variant}`, expiresOn: "2026-05-01T12:05:00.000Z" };
    },
  };
  for (const albumId of ["a", "b"]) {
    await table.createEntity({
      partitionKey, rowKey: albumKey(albumId), kind: "album", id: albumId, title: albumId, description: "", location: "", date: "2020-01-01",
      photoCount: 9, coverPhotoId: "", revision: 0, createdAt: "2020-02-02T12:00:00Z",
    });
  }
  for (const [albumId, { subject, name, emails: [email] }, role] of
    [["a", ada, "Admin"], ["a", bob, "Contributor"], ["a", carol, "Reader"], ["b", eve, "Admin"]] as const) {
    await table.createEntity({ partitionKey, rowKey: memberKey(albumId, email), kind: "membership", id: name, albumId, email, name, role, subject });
  }
  for (const [upload, { subject }] of [[1, ada], [2, bob]] as const) {
    await table.createEntity({ partitionKey, rowKey: batchKey("a", batch(upload)), kind: "batch", albumId: "a", subject });
  }
  const row = (photoId: string, { properties = [], albumId = "a", ...fields }: { properties?: string[][]; albumId?: string; [field: string]: unknown } = {}) => ({
    partitionKey, rowKey: photoKey(albumId, photoId), kind: "photo", state: "ready", albumId, id: photoId, name: "Private name.jpg",
    contentType: "image/jpeg", size: 7, width: 40, height: 30, uploadedAt, blobPrefix: `files-of-${photoId}`, digest: "private-digest",
    properties: JSON.stringify(properties), ...fields,
  });
  const addPhoto = (photoId: string, fields = {}) => table.createEntity(row(photoId, fields));
  type Options = { resource?: string; recordId?: string; variant?: string; albumId?: string; query?: string; body?: unknown };
  const send = async (identity: Identity, method: string,
    { resource = "photo-list", recordId, variant, albumId = "a", query = "", body }: Options = {}) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { albumId, resource, recordId, variant }, headers: new Headers(),
      url: `http://localhost/api/albums/${albumId}/${resource}${query}`, text: async () => JSON.stringify(body),
    });
  const list = async (identity = ada, query = ""): Promise<{ items: Entry[]; cursor: string | null }> => {
    const { status, jsonBody } = await send(identity, "GET", { query });
    assert.equal(status, 200, JSON.stringify(jsonBody));
    return jsonBody;
  };
  const details = async (identity: Identity, ...photoIds: string[]): Promise<Entry[]> => {
    const { status, jsonBody } = await send(identity, "POST", { body: { photoIds } });
    assert.equal(status, 201, JSON.stringify(jsonBody));
    return jsonBody.items;
  };
  /** The filters of the queries for photos that the given action needs. */
  const photoQueries = async (action: () => Promise<unknown>) => {
    filters.length = 0;
    await action();
    return filters.filter((filter) => /'p!|kind eq 'photo'/.test(filter));
  };
  return { table, row, addPhoto, send, list, details, photoQueries };
}

test("the short list tells every member what arranging the photos needs, and nothing else", { timeout: 60_000 }, async (t) => {
  const { table, addPhoto, list, send } = await gallery(t);
  await addPhoto(id(3), { uploadedAt: undefined, properties: [["Date taken", "unknown"], ["Location", "north of the pier"]] });
  await addPhoto(id(2), { fileDate: "2025-02-28T23:30:00.000Z", editVersion: 3, shownWidth: 30, shownHeight: 40, uploaderName: "Ada", uploadedBy: ada.subject });
  await addPhoto(id(1), {
    date: "1998-07", properties: [["Camera", "Private camera"], ["Date taken", "2026-07-01 18:30"], ["Location", "43.70000, -15.90000"]],
    caption: "Private caption", tags: '["Sea","Sun"]', descriptionVersion: 1,
  });
  await addPhoto(id(4), { state: "binned" });
  await addPhoto(id(5), { state: "processing" });
  await addPhoto(id(6), { albumId: "b" });
  const { timestamp } = await table.getEntity(partitionKey, photoKey("a", id(3)));

  const size = { width: 40, height: 30 };
  const expected = { cursor: null, items: [
    { id: id(1), date: "1998-07", captured: "2026-07-01 18:30", uploadedAt, ...size, location: [43.7, -15.9], tags: ["Sea", "Sun"] },
    { id: id(2), fileDate: "2025-02-28T23:30:00.000Z", uploadedAt, ...size, shownWidth: 30, shownHeight: 40, editVersion: 3 },
    { id: id(3), uploadedAt: timestamp, ...size },
  ] };
  // The first answer is read from the photos, the others from what was remembered.
  for (const identity of [ada, bob, carol]) assert.deepEqual(await list(identity), expected, identity.name);

  const { photoList } = (await send(carol, "GET", { resource: "" })).jsonBody;
  assert.equal(photoList, 50, "the album tells that it has a short list");
});

test("only members get the short list and details, and only of photos in their album", { timeout: 60_000 }, async (t) => {
  const { table, addPhoto, send, list, details } = await gallery(t);
  await addPhoto(id(1));
  await addPhoto(id(2), { state: "binned" });
  await addPhoto(id(3), { albumId: "b" });
  await list();
  assert.deepEqual((await details(ada, id(3), id(2), id(1), id(9))).map((photo) => photo.id), [id(1)]);

  const body = { photoIds: [id(1)] };
  assert.equal((await send(eve, "GET")).status, 403);
  assert.equal((await send(eve, "POST", { body })).status, 403);
  assert.equal((await send(ada, "GET", { albumId: "missing" })).status, 404);
  assert.equal((await send(person("Mallory"), "POST", { body })).status, 403);
  // Leaving an album takes effect at once, although its photos are remembered.
  await table.createEntity({ partitionKey, rowKey: memberKey("b", carol.emails[0]), kind: "membership", id: "other", albumId: "b", email: carol.emails[0], name: "Carol", role: "Reader", subject: carol.subject });
  await table.deleteEntity(partitionKey, memberKey("a", carol.emails[0]));
  assert.equal((await send(carol, "GET")).status, 403);
  assert.equal((await send(carol, "POST", { body })).status, 403);

  for (const photoIds of [undefined, [], "abc", [id(1), id(1)], ["a!b"], [7], Array.from({ length: 51 }, (_, index) => id(index))]) {
    assert.equal((await send(ada, "POST", { body: { photoIds } })).status, 400, JSON.stringify(photoIds)?.slice(0, 80));
  }
  assert.equal((await send(ada, "POST", { body: { ...body, more: 1 } })).status, 400);
});

test("details are the same as in the whole list, with the rights and stars of whoever asks", { timeout: 60_000 }, async (t) => {
  const { addPhoto, send, details } = await gallery(t);
  await addPhoto(id(1), { properties: [["Date taken", "2026-07-01 18:30"]], caption: "Lake", tags: '["Sea"]', uploadedBy: ada.subject, uploaderName: "Ada" });
  await addPhoto(id(2), { blobPrefix: "broken" });
  await addPhoto(id(1, 2), { editVersion: 2, editPrefix: "edited", shownWidth: 30, shownHeight: 40 });
  assert.equal((await send(carol, "PUT", { resource: "photos", recordId: id(2), variant: "favorite" })).status, 200);
  assert.equal((await send(bob, "PUT", { resource: "reactions", recordId: id(1), body: { reaction: "❤️" } })).status, 200);

  for (const [identity, own, stars] of [[ada, [true, true, true], []], [bob, [false, false, true], []], [carol, [false, false, false], [id(2)]]] as const) {
    const whole: Entry[] = (await send(identity, "GET", { resource: "photos" })).jsonBody.items;
    const asked = await details(identity, id(1, 2), id(1), id(2));
    assert.deepEqual(asked.map((photo) => photo.id), [id(1, 2), id(1), id(2)]);
    const items = [asked[1], asked[2], asked[0]];
    assert.deepEqual(items.map(({ thumbnail: _, ...photo }) => photo), whole, identity.name);
    assert.deepEqual(items.map(({ canDelete }) => canDelete), own);
    assert.deepEqual(items.filter(({ favorite }) => favorite).map((photo) => photo.id), stars);
    const expiresOn = "2026-05-01T12:05:00.000Z";
    assert.deepEqual(items.map(({ thumbnail }) => thumbnail), [
      { url: `https://photos.example/files-of-${id(1)}/thumbnail`, expiresOn }, undefined, { url: "https://photos.example/edited/thumbnail", expiresOn },
    ]);
  }
});

test("the photos of an album are read again only after something changed", { timeout: 60_000 }, async (t) => {
  const { table, addPhoto, send, list, photoQueries } = await gallery(t);
  for (const index of [1, 2, 3]) await addPhoto(id(index));
  // Rows of the version before this one hold other facts and stay valid until their album changes.
  const { etag } = await table.getEntity(partitionKey, albumKey("a"));
  await table.createEntity({ partitionKey, rowKey: "l!a!photos", kind: "overview", albumId: "a", version: etag, part0: Buffer.from("old") });
  assert.equal((await photoQueries(() => list())).length, 1);
  assert.equal((await photoQueries(() => list(bob))).length, 0, "nothing changed");
  await send(carol, "PUT", { resource: "photos", recordId: id(1), variant: "favorite" });
  assert.equal((await photoQueries(() => list())).length, 0, "a star changes nothing for the others");

  const facts = async () => (await list()).items.map(({ id, date, tags }) => [id, date, tags]);
  assert.equal((await send(ada, "PUT", { resource: "photos", recordId: id(1), variant: "description", body: { caption: "", tags: ["Sea"], version: 0 } })).status, 200);
  assert.deepEqual(await facts(), [[id(1), undefined, ["Sea"]], [id(2), undefined, undefined], [id(3), undefined, undefined]]);
  assert.equal((await send(ada, "PATCH", { resource: "photos", body: { photoIds: [id(2)], date: "1998-07-04" } })).status, 200);
  assert.equal((await send(ada, "DELETE", { resource: "photos", recordId: id(3) })).status, 200);
  assert.deepEqual(await facts(), [[id(1), undefined, ["Sea"]], [id(2), "1998-07-04", undefined]]);

  await sweep(table, { remove: async () => {}, files: async function* () {} });
  const keys: string[] = [];
  for await (const { rowKey } of table.listEntities({ queryOptions: { filter: "RowKey ge 'l!' and RowKey lt 'l!~'" } })) keys.push(rowKey);
  assert.deepEqual(keys, ["l!a!list"]);
});

test("an album that takes too long comes in steps, and a cursor leads to no other album", { timeout: 60_000 }, async (t) => {
  const { table, row, addPhoto, send, list } = await gallery(t);
  await table.submitTransaction(Array.from({ length: 100 }, (_, index) => ["create", row(id(index))]));
  await table.submitTransaction(Array.from({ length: 50 }, (_, index) => ["create", row(id(100 + index))]));
  await addPhoto(id(1), { albumId: "b" });
  let now = Date.now();
  const clock = t.mock.method(Date, "now", () => now += 10_000);
  const first = await list();
  const second = await list(ada, `?cursor=${first.cursor}`);
  clock.mock.restore();
  assert.deepEqual([first.items.length, second.items.length, second.cursor], [100, 50, null]);
  const whole = (await list()).items;
  assert.deepEqual([...first.items, ...second.items], whole);

  assert.equal((await send(eve, "GET", { albumId: "b", query: `?cursor=${first.cursor}` })).status, 400);
  // A cursor can be rewritten by anybody.
  const forge = (changes: object) => Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(first.cursor!, "base64url").toString()), ...changes })).toString("base64url");
  assert.deepEqual((await list(ada, `?cursor=${forge({ row: photoKey("b", id(1)) })}`)).items, whole, "it starts again in the same album");
  for (const cursor of ["nonsense", forge({ row: "p!a' or RowKey gt '" })]) assert.equal((await send(ada, "GET", { query: `?cursor=${cursor}` })).status, 400);
});

test("photos with old IDs are found without reading the photos of other albums", { timeout: 60_000 }, async (t) => {
  const { addPhoto, list, details, photoQueries } = await gallery(t);
  for (const photoId of ["beach", "harbour", id(1)]) await addPhoto(photoId);
  assert.deepEqual((await list()).items.map((photo) => photo.id), [id(1), "beach", "harbour"]);
  const queries = await photoQueries(async () => {
    assert.deepEqual((await details(ada, "harbour", "missing", id(1), "beach")).map((photo) => photo.id), ["harbour", id(1), "beach"]);
  });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /RowKey ge 'p!a!' and RowKey lt 'p!a!~'/);
});

test("reactions and comments are counted for photos far apart, also with many others in between", { timeout: 120_000 }, async (t) => {
  const { table } = await gallery(t);
  const counts = new Map<string, number>();
  const rows: { photoId: string; rowKey: string }[] = [];
  for (let index = 0; index < 60; index++) {
    const photoId = id(index);
    counts.set(photoId, index % 7 ? index % 5 : 300);
    for (let number = 0; number < counts.get(photoId)!; number++) {
      rows.push(...[reactionPrefix, commentPrefix].map((prefix) => ({ photoId, rowKey: `${prefix("a", photoId)}${String(number).padStart(4, "0")}` })));
    }
  }
  for (let start = 0; start < rows.length; start += 100) {
    await table.submitTransaction(rows.slice(start, start + 100).map((row) => ["create", { partitionKey, albumId: "a", ...row }]));
  }
  for (const indexes of [[59, 0], [14, 15, 16], [21, 28, 22, 58, 59], [5], [70], [0, 70], Array.from({ length: 50 }, (_, index) => index)]) {
    const found = await countResponses(table, "a", indexes.map((index) => ({ id: id(index) })));
    const expected = indexes.map((index) => [id(index), { reactionCount: counts.get(id(index)) ?? 0, commentCount: counts.get(id(index)) ?? 0 }]);
    assert.deepEqual(Object.fromEntries(found), Object.fromEntries(expected), String(indexes));
  }
});
