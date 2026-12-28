import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { createGalleryApi, partitionKey, albumKey, memberKey, photoKey } = require("./gallery");
const { sweep } = require("./photos");
const { TableClient } = require("@azure/data-tables");

type Identity = { subject: string; name: string; emails: string[] };
const ada: Identity = { subject: "user_ada", name: "Ada", emails: ["ada@example.com"] };
const bob: Identity = { subject: "user_bob", name: "Bob", emails: ["bob@example.com"] };
type Entry = { id: string; date: string; location?: [number, number] };
type Overview = { albums: { id: string; title: string; photos: Entry[] }[]; cursor: string | null };

const id = (index: number) => `${String(index).padStart(21, "0")}-00000000-0000-4000-8000-000000000000`;
const media = { remove: async () => {} };

async function gallery(t: TestContext) {
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "Overview", { allowInsecureConnection: true });
  await table.createTable();
  let photoReads = 0;
  const listEntities = table.listEntities.bind(table);
  table.listEntities = (options: { queryOptions: { filter: string; select?: string[] } }) => {
    if (options.queryOptions.filter.includes("'p!") && options.queryOptions.select) photoReads++;
    return listEntities(options);
  };
  const addAlbum = async (albumId: string, details: Record<string, unknown>, ...members: Identity[]) => {
    await table.createEntity({
      partitionKey, rowKey: albumKey(albumId), kind: "album", id: albumId, title: `Album ${albumId}`, description: "", location: "", date: "",
      photoCount: 0, coverPhotoId: "", revision: 0, createdAt: "2020-02-02T12:00:00Z", ...details,
    });
    for (const { subject, name, emails: [email] } of members) {
      await table.createEntity({
        partitionKey, rowKey: memberKey(albumId, email), kind: "membership", id: `${albumId}-${name}`, albumId, email, name, role: "Admin", subject,
      });
    }
  };
  const photoRow = (albumId: string, index: number, { taken, location, ...fields }: { taken?: string; location?: string; [field: string]: unknown } = {}) => ({
    partitionKey, rowKey: photoKey(albumId, id(index)), kind: "photo", state: "ready", albumId, id: id(index), name: `${index}.jpg`,
    contentType: "image/jpeg", size: 1, width: 1, height: 1, tags: "[]", uploadedAt: "2026-05-01T12:00:00Z",
    properties: JSON.stringify([...(taken ? [["Date taken", taken]] : []), ...(location ? [["Location", location]] : [])]), ...fields,
  });
  const addPhoto = (albumId: string, index: number, fields = {}) => table.createEntity(photoRow(albumId, index, fields));
  const call = async (identity: Identity, method: string, query: Record<string, string>, body?: unknown) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { resource: "overview" }, headers: new Headers(), text: async () => JSON.stringify(body),
      url: `http://localhost/api/overview?${new URLSearchParams(query)}`,
    });
  const step = async (identity: Identity, query: Record<string, string> = {}): Promise<Overview> => {
    const { status, jsonBody } = await call(identity, "GET", query);
    assert.equal(status, 200, JSON.stringify(jsonBody));
    return jsonBody;
  };
  /** What the overview says, as "album/number date place". */
  const all = async (identity: Identity, query: Record<string, string> = {}) => {
    const lines: string[] = [];
    let cursor: string | null = null;
    let steps = 0;
    do {
      const result = await step(identity, { ...query, ...(cursor && { cursor }) });
      for (const album of result.albums) {
        for (const { id, date, location } of album.photos) lines.push([`${album.id}/${Number(id.slice(0, 21))}`, date, ...location ?? []].join(" "));
      }
      cursor = result.cursor;
      steps++;
    } while (cursor);
    return { lines, steps };
  };
  const touch = async (albumId: string) => {
    const album = await table.getEntity(partitionKey, albumKey(albumId));
    await table.updateEntity({ ...album, revision: Number(album.revision) + 1 }, "Replace");
  };
  const stored = async () => {
    const keys: string[] = [];
    for await (const { rowKey } of listEntities({ queryOptions: { filter: "RowKey ge 'l!' and RowKey lt 'l!~'" } })) keys.push(rowKey);
    return keys;
  };
  return { table, addAlbum, addPhoto, photoRow, call, step, all, touch, stored, photoReads: () => photoReads };
}

test("the overview tells dates and places of the person's own albums only", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, all, call } = await gallery(t);
  await addAlbum("sea", { date: "2024-07-01" }, ada, bob);
  await addAlbum("city", { date: "" }, ada);
  await addAlbum("secret", { date: "2023-01-01" }, bob);
  await addPhoto("sea", 1, { taken: "2024-07-09 10:00", location: "43.70000, -15.90000" });
  await addPhoto("sea", 2, { date: "1998-07", taken: "2024-07-09 10:00" });
  await addPhoto("sea", 3, { location: "north of the pier" });
  await addPhoto("sea", 4, { state: "binned", location: "1, 1" });
  await addPhoto("city", 1, { fileDate: "2025-02-28T23:30:00.000Z", location: "95.0, 10.0" });
  await addPhoto("city", 2, { fileDate: "never" });
  await addPhoto("secret", 1, { location: "50.08750, 14.42130" });

  const sea = ["sea/1 2024-07-09 43.7 -15.9", "sea/2 1998-07", "sea/3 2024-07-01"];
  assert.deepEqual((await all(ada)).lines, ["city/1 2025-02-28", "city/2 2026-05-01", ...sea]);
  assert.deepEqual((await all(ada, { zone: "Europe/Belgrade" })).lines[0], "city/1 2025-03-01");
  assert.deepEqual((await all(bob)).lines, ["secret/1 2023-01-01 50.0875 14.4213", ...sea]);

  // Leaving an album takes effect at once, although its photos are remembered.
  await table.deleteEntity(partitionKey, memberKey("sea", bob.emails[0]));
  assert.deepEqual((await all(bob)).lines, ["secret/1 2023-01-01 50.0875 14.4213"]);
  assert.equal((await call({ subject: "user_eve", name: "Eve", emails: ["eve@example.com"] }, "GET", {})).status, 403);
  for (const query of [{ onThisDay: "2025-02-29" }, { onThisDay: "05-01" }, { cursor: "nonsense" }] as Record<string, string>[]) {
    assert.equal((await call(ada, "GET", query)).status, 400, JSON.stringify(query));
  }
});

test("on this day finds only photos whose day is known, also around 29 February", { timeout: 60_000 }, async (t) => {
  const { addAlbum, addPhoto, all } = await gallery(t);
  await addAlbum("a", { date: "" }, ada);
  await addAlbum("dated", { date: "2019-05-03" }, ada);
  await addPhoto("a", 1, { taken: "2021-05-03 23:59" });
  await addPhoto("a", 2, { taken: "2026-05-03 08:00" });
  await addPhoto("a", 3, { date: "2020-05" });
  await addPhoto("a", 4, { date: "2020-05-04", taken: "2021-05-03 10:00" });
  await addPhoto("a", 5, { fileDate: "2022-05-03T12:00:00.000Z", uploadedAt: "2023-05-03T12:00:00Z" });
  await addPhoto("a", 6, { date: "2020-02-29" });
  await addPhoto("a", 7, { date: "2021-02-28" });
  await addPhoto("a", 8, { date: "2024-02-29" });
  await addPhoto("dated", 1);

  const on = async (onThisDay: string) => (await all(ada, { onThisDay })).lines;
  assert.deepEqual(await on("2026-05-03"), ["dated/1 2019-05-03", "a/1 2021-05-03"]);
  assert.deepEqual(await on("2027-05-03"), ["dated/1 2019-05-03", "a/1 2021-05-03", "a/2 2026-05-03"]);
  assert.deepEqual(await on("2026-02-28"), ["a/6 2020-02-29", "a/7 2021-02-28", "a/8 2024-02-29"]);
  assert.deepEqual(await on("2028-02-28"), ["a/7 2021-02-28"]);
  assert.deepEqual(await on("2028-02-29"), ["a/6 2020-02-29", "a/8 2024-02-29"]);
  assert.deepEqual(await on("2026-03-01"), []);
});

test("photos are read again only after their album changed", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, photoRow, all, touch, stored, photoReads } = await gallery(t);
  await addAlbum("a", { date: "2024-01-01" }, ada, bob);
  await addAlbum("b", { date: "2025-01-01" }, ada);
  await addPhoto("a", 1, { location: "1.00000, 2.00000" });
  await addPhoto("b", 1);
  await all(ada);
  assert.equal(photoReads(), 2);
  await all(ada, { onThisDay: "2026-01-01" });
  await all(bob);
  assert.equal(photoReads(), 2, "nothing changed");
  assert.deepEqual(await stored(), ["l!a!photos", "l!b!photos"]);

  await table.updateEntity({ ...photoRow("a", 1), state: "binned" }, "Replace");
  await touch("a");
  assert.deepEqual((await all(ada)).lines, ["b/1 2025-01-01"]);
  assert.equal(photoReads(), 3);

  // What was remembered before the change is gone after the hourly cleanup, also when nobody looks again.
  await touch("a");
  await sweep(table, media);
  assert.deepEqual(await stored(), ["l!b!photos"]);
  await all(ada);
  assert.deepEqual(await stored(), ["l!a!photos", "l!b!photos"]);
});

test("an edited or reverted photo tells its version, also from what is remembered", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, photoRow, step, touch, photoReads } = await gallery(t);
  await addAlbum("a", { date: "2024-01-01" }, ada);
  for (const [index, location] of [[1, "1.00000, 2.00000"], [2, undefined], [3, "3.00000, 4.00000"]] as const) await addPhoto("a", index, { location });
  const photos = async () => (await step(ada)).albums[0].photos;
  const date = "2024-01-01";
  const before = [{ id: id(1), date, location: [1, 2] }, { id: id(2), date }, { id: id(3), date, location: [3, 4] }];
  assert.deepEqual(await photos(), before);

  await table.updateEntity({ ...photoRow("a", 1, { location: "1.00000, 2.00000" }), editVersion: 1 }, "Replace");
  await table.updateEntity({ ...photoRow("a", 2), editVersion: 2 }, "Replace");
  await touch("a");
  const after = [{ ...before[0], editVersion: 1 }, { ...before[1], editVersion: 2 }, before[2]];
  assert.deepEqual(await photos(), after);
  const reads = photoReads();
  assert.deepEqual(await photos(), after);
  assert.equal(photoReads(), reads, "the second answer was remembered");
});

test("deleting a photo or an album for good removes what the overview remembered", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, photoRow, all, stored } = await gallery(t);
  for (const albumId of ["a", "b", "c"]) {
    await addAlbum(albumId, {}, ada);
    await addPhoto(albumId, 1, { location: "1.00000, 2.00000" });
  }
  await all(ada);
  await table.updateEntity({ ...photoRow("a", 1), state: "binned", deletedAt: "2020-01-01T00:00:00Z" }, "Replace");
  await table.updateEntity({ partitionKey, rowKey: albumKey("b"), id: "b", kind: "deleted-album" }, "Replace");
  await sweep(table, media);
  assert.deepEqual(await stored(), ["l!c!photos"]);

  // The album changes while its photos are being read.
  const upsertEntity = table.upsertEntity.bind(table);
  table.upsertEntity = async (...input: unknown[]) => {
    await table.updateEntity({ partitionKey, rowKey: albumKey("a"), id: "a", kind: "deleted-album" }, "Replace");
    return upsertEntity(...input);
  };
  await all(ada);
  assert.deepEqual(await stored(), ["l!c!photos"]);
});

test("listed photos come complete, but only from albums the person is in", { timeout: 60_000 }, async (t) => {
  const { addAlbum, addPhoto, call } = await gallery(t);
  await addAlbum("ours", {}, ada, bob);
  await addAlbum("secret", {}, bob);
  await addPhoto("ours", 1);
  await addPhoto("ours", 2, { state: "binned" });
  await addPhoto("secret", 1);
  const photos = [["ours", id(1)], ["ours", id(1)], ["ours", id(2)], ["ours", id(3)], ["secret", id(1)], ["missing", id(1)]]
    .map(([albumId, photoId]) => ({ albumId, photoId }));
  const items = async (identity: Identity) => (await call(identity, "POST", {}, { photos })).jsonBody.items;
  const [photo, ...others] = await items(ada);
  assert.deepEqual([photo.id, photo.albumId, photo.albumTitle, photo.name, photo.favorite, others.length], [id(1), "ours", "Album ours", "1.jpg", false, 0]);
  assert.deepEqual((await items(bob)).map(({ albumId }: { albumId: string }) => albumId), ["ours", "secret"]);
  for (const body of [{}, { photos: [] }, { photos: Array(51).fill(photos[0]) }, { photos: [null] }, { photos: [{ albumId: "a!", photoId: id(1) }] },
    { photos: [photos[0]], more: 1 }]) {
    assert.equal((await call(ada, "POST", {}, body)).status, 400, JSON.stringify(body).slice(0, 80));
  }
});

test("thousands of photos are read in bounded steps, once", { timeout: 120_000 }, async (t) => {
  const { table, addAlbum, photoRow, all, step, photoReads } = await gallery(t);
  await addAlbum("big", { date: "2020-01-01" }, ada);
  await addAlbum("next", { date: "2021-01-01" }, ada);
  const seed = async (albumId: string, count: number) => {
    for (let start = 0; start < count; start += 100) {
      await table.submitTransaction(Array.from({ length: Math.min(100, count - start) }, (_, index) =>
        ["create", photoRow(albumId, start + index, { location: `${(index % 90)}.${start}, 14.42130` })]));
    }
  };
  await seed("big", 4500);
  await seed("next", 200);
  const { lines, steps } = await all(ada);
  assert.equal(new Set(lines).size, 4700);
  assert.equal(steps, 2);
  const reads = photoReads();
  assert.equal((await all(ada)).lines.length, 4700);
  assert.equal(photoReads(), reads);

  // A token can be rewritten by anybody, so it must not lead anywhere else.
  const { cursor } = await step(ada);
  const parsed = JSON.parse(Buffer.from(cursor!, "base64url").toString());
  const forged = Buffer.from(JSON.stringify({ ...parsed, place: ["", ""], row: photoKey("big", id(4498)) })).toString("base64url");
  assert.deepEqual((await step(ada, { cursor: forged })).albums.map(({ id, photos }) => [id, photos.length]), [["big", 1], ["next", 200]]);
});