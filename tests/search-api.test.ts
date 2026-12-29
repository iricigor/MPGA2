import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { createGalleryApi, partitionKey, albumKey, memberKey, photoKey, batchKey } = require("./gallery");
const { TableClient } = require("@azure/data-tables");
const { uploaderId } = require("./uploaders");

type Identity = { subject: string; name: string; emails: string[] };
const ada: Identity = { subject: "user_ada", name: "Ada", emails: ["ada@example.com"] };
const bob: Identity = { subject: "user_bob", name: "Bob", emails: ["bob@example.com"] };
const outsider: Identity = { subject: "user_eve", name: "Eve", emails: ["eve@example.com"] };

const id = (index: number, batch = "0000") => `${String(index).padStart(21, "0")}-00000000-0000-4000-8000-00000000${batch}`;

async function gallery(t: TestContext) {
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "Search", { allowInsecureConnection: true });
  await table.createTable();
  const add = (rowKey: string, row: Record<string, unknown>) => table.createEntity({ partitionKey, rowKey, ...row });
  const addMember = (albumId: string, { subject, name, emails: [email] }: Identity, role = "Reader") =>
    add(memberKey(albumId, email), { kind: "membership", id: `${albumId}-${name}`, albumId, email, name, role, subject });
  const addAlbum = async (albumId: string, details: Record<string, unknown>, ...members: Identity[]) => {
    await add(albumKey(albumId), {
      kind: "album", id: albumId, title: albumId, description: "", location: "", date: "", photoCount: 0, coverPhotoId: "", revision: 0, ...details,
    });
    for (const member of members) await addMember(albumId, member);
  };
  const addPhoto = async (albumId: string, photoId: string, { tags = [], properties = [], ...fields }: {
    tags?: string[]; properties?: [string, string][]; [field: string]: unknown;
  } = {}) => {
    await add(photoKey(albumId, photoId), {
      kind: "photo", state: "ready", albumId, id: photoId, name: `${photoId}.jpg`, contentType: "image/jpeg", size: 1, width: 1, height: 1,
      tags: JSON.stringify(tags), properties: JSON.stringify(properties), uploadedAt: "2026-05-01T12:00:00Z", ...fields,
    });
  };
  /** Somebody in the given photos of one album. */
  const addPerson = async (albumId: string, personId: string, name: string, ...photoIds: string[]) => {
    await add(`n!${albumId}!${personId}`, { kind: "person", albumId, id: personId, name, createdAt: "2026-05-01T12:00:00Z" });
    for (const photoId of photoIds) {
      await add(`t!${albumId}!${photoId}!tag-${personId}`, {
        kind: "face", albumId, photoId, id: `tag-${personId}`, personId, source: "manual", state: "confirmed", createdAt: "2026-05-01T12:00:00Z",
      });
    }
  };
  const respond = (identity: Identity, query: Record<string, string>) => createGalleryApi({
    table, authenticate: async () => identity,
  })({
    method: "GET", params: { resource: "search" }, headers: new Headers(),
    url: `http://localhost/api/search?${new URLSearchParams(query)}`,
  });
  const step = async (identity: Identity, query: Record<string, string>) => {
    const { status, jsonBody } = await respond(identity, query);
    assert.equal(status, 200, JSON.stringify(jsonBody));
    return jsonBody;
  };
  /** Follows the search to its end, as the clients do. */
  const all = async (identity: Identity, query: Record<string, string>) => {
    const items: { id: string; name: string; albumId: string; albumTitle: string }[] = [];
    let checked = 0;
    let cursor: string | null = null;
    do {
      const result = await step(identity, { ...query, ...(cursor && { cursor }) });
      items.push(...result.items);
      checked += result.checked;
      cursor = result.cursor;
    } while (cursor);
    return { items, checked };
  };
  const names = async (identity: Identity, query: Record<string, string>) => (await all(identity, query)).items.map(({ name }) => name);
  return { table, add, addAlbum, addMember, addPhoto, addPerson, respond, step, all, names };
}

test("each search filter works alone and together with others", { timeout: 60_000 }, async (t) => {
  const { add, addAlbum, addPhoto, names, step } = await gallery(t);
  await addAlbum("sea", { title: "Šibenik summer", date: "2024-07-01", photoCount: 3 }, ada, bob);
  await addAlbum("city", { title: "City walk", createdAt: "2025-02-01T10:00:00Z", photoCount: 2 }, ada);
  await addPhoto("sea", id(1), { name: "Pier.jpg", caption: "Đorđe on the pier", tags: ["Žurka", "Boats"], uploadedBy: ada.subject,
    properties: [["Date taken", "2024-07-09 10:00"], ["Camera", "Fuji X100"], ["Location", "43.7, 15.9"]] });
  // Neither the account nor a date is in the row itself.
  await addPhoto("sea", id(2, "0b0b"), { name: "Dive.jpg", tags: ["boats"], properties: [["Camera", "FUJI X100"]] });
  await add(batchKey("sea", id(2, "0b0b").slice(22)), { subject: bob.subject });
  await addPhoto("sea", id(3), { name: "Old card.jpg", date: "1998", uploadedBy: bob.subject });
  await addPhoto("city", id(1), { name: "Tram.jpg", uploadedBy: ada.subject, uploadedAt: "2025-02-28T23:30:00Z" });
  await addPhoto("city", "an-older-id", { name: "Bridge.jpg", tags: ["Boats"], uploadedAt: "2025-03-05T12:00:00Z" });
  const favorite = (identity: Identity, albumId: string, photoId: string) =>
    add(`f!${createHash("sha256").update(`favorites!${identity.subject}`).digest("hex")}!${albumId}!${photoId}`, { kind: "favorite", albumId, photoId });
  await favorite(ada, "sea", id(2, "0b0b"));
  await favorite(bob, "sea", id(3));

  for (const [query, expected] of [
    [{ q: "sibenik" }, ["Pier.jpg", "Dive.jpg", "Old card.jpg"]],
    [{ q: "PIER.JPG" }, ["Pier.jpg"]],
    [{ q: "dorde" }, ["Pier.jpg"]],
    [{ q: "zurka" }, ["Pier.jpg"]],
    [{ q: "x100" }, ["Pier.jpg", "Dive.jpg"]],
    [{ q: "ŠIBENIK pier" }, ["Pier.jpg"]],
    [{ q: "sibenik tram" }, []],
    [{ album: "city" }, ["Tram.jpg", "Bridge.jpg"]],
    [{ tag: "BOATS" }, ["Pier.jpg", "Dive.jpg", "Bridge.jpg"]],
    [{ camera: "fuji x100" }, ["Pier.jpg", "Dive.jpg"]],
    [{ location: "1" }, ["Pier.jpg"]],
    [{ favorite: "1" }, ["Dive.jpg"]],
    [{ uploader: uploaderId(bob.subject) }, ["Dive.jpg", "Old card.jpg"]],
    // The photo was dated by its camera, the album and the upload day, in this order.
    [{ from: "2024-07-02", to: "2024-12-31" }, ["Pier.jpg"]],
    [{ from: "2024-07-01", to: "2024-07-01" }, ["Dive.jpg"]],
    [{ from: "2025-01-01" }, ["Tram.jpg", "Bridge.jpg"]],
    // Only the year is known, so any day of it can be the right one.
    [{ from: "1998-03-01", to: "1998-03-31" }, ["Old card.jpg"]],
    [{ to: "2024-07-09", from: "2024-07-09" }, ["Pier.jpg"]],
    [{ from: "2024-12-31", to: "2024-07-02" }, ["Pier.jpg"]],
    [{ from: "2025-03-01" }, ["Bridge.jpg"]],
    [{ from: "2025-03-01", zone: "Europe/Belgrade" }, ["Tram.jpg", "Bridge.jpg"]],
    [{ from: "2025-03-01", zone: "Nowhere/Town" }, ["Bridge.jpg"]],
    [{ tag: "boats", camera: "Fuji X100", favorite: "1" }, ["Dive.jpg"]],
    [{ q: "boats", album: "sea", uploader: uploaderId(ada.subject), location: "1", from: "2024-07-09", to: "2024-07-09" }, ["Pier.jpg"]],
    [{ tag: "boats", album: "city", location: "1" }, []],
  ] as [Record<string, string>, string[]][]) {
    assert.deepEqual(await names(ada, query), expected, JSON.stringify(query));
  }

  const [pier] = (await step(ada, { q: "pier" })).items;
  assert.equal(pier.albumId, "sea");
  assert.equal(pier.albumTitle, "Šibenik summer");
  assert.equal(pier.uploader.name, "Ada");
  assert.equal(pier.favorite, false);

  const choices = await step(ada, { choices: "1" });
  assert.deepEqual(choices.tags, ["Žurka", "Boats"]);
  assert.deepEqual(choices.cameras, ["Fuji X100"]);
  assert.deepEqual(choices.uploaders.map(({ name, isSelf }: { name: string; isSelf: boolean }) => [name, isSelf]), [["Ada", true], ["Bob", false]]);
  assert.equal(choices.cursor, null);
  assert.equal(JSON.stringify(choices).includes("example.com"), false);
  assert.equal(JSON.stringify(choices).includes("user_"), false);
  assert.deepEqual((await step(ada, { choices: "1", album: "city" })).tags, ["Boats"]);
});

test("a search shows nothing of albums the person is not in, and nobody else's favorites", { timeout: 60_000 }, async (t) => {
  const { table, add, addAlbum, addMember, addPhoto, addPerson, all, step, respond } = await gallery(t);
  await addAlbum("ours", { title: "Ours", date: "2020-01-01", photoCount: 1 }, ada, bob);
  await addAlbum("secret", { title: "Secret", date: "2021-01-01", photoCount: 2 }, bob);
  await addAlbum("other", { title: "Other", date: "2022-01-01", photoCount: 0 }, outsider);
  const secret = { tags: ["Hidden"], properties: [["Camera", "Spy cam"], ["Location", "1, 1"]] as [string, string][], uploadedBy: bob.subject };
  await addPhoto("ours", id(1), { name: "shared.jpg", tags: ["Shared"] });
  await addPhoto("secret", id(1), { name: "one.jpg", ...secret });
  await addPhoto("secret", id(2), { name: "two.jpg", ...secret });
  await add(`f!${createHash("sha256").update(`favorites!${bob.subject}`).digest("hex")}!ours!${id(1)}`, { kind: "favorite", albumId: "ours", photoId: id(1) });
  await addPerson("secret", "hidden-nora", "Nora", id(1));

  const nothing = { items: [], checked: 0, cursor: null };
  for (const query of [{ q: "secret" }, { q: "jpg", album: "secret" }, { album: "secret" }, { tag: "Hidden" }, { camera: "Spy cam" },
    { location: "1" }, { uploader: uploaderId(bob.subject) }, { favorite: "1" }, { person: "hidden-nora" }] as Record<string, string>[]) {
    assert.deepEqual((await all(outsider, query)).items, [], JSON.stringify(query));
    assert.deepEqual((await all(ada, query)).items, [], JSON.stringify(query));
    assert.ok((await all(ada, query)).checked <= 1, "photos of other albums must not be counted");
  }
  // An album of other people and one that does not exist cannot be told apart.
  assert.deepEqual(await step(ada, { album: "secret" }), nothing);
  assert.deepEqual(await step(ada, { album: "missing" }), nothing);
  assert.deepEqual((await step(ada, { choices: "1" })).cameras, []);
  assert.deepEqual((await step(ada, { choices: "1" })).people, []);
  assert.deepEqual(await step(ada, { choices: "1", album: "secret" }), { tags: [], cameras: [], uploaders: [], people: [], checked: 0, cursor: null });
  assert.equal((await all(bob, {})).items.length, 3);
  assert.equal((await all(bob, { person: "hidden-nora" })).items.length, 1);

  // A continuation token can be rewritten by anybody, so it must not lead anywhere else.
  const query = { limit: "1" };
  const { cursor } = await step(bob, query);
  const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString());
  const forge = (change: object) => Buffer.from(JSON.stringify({ ...parsed, ...change })).toString("base64url");
  for (const change of [{ place: ["2021-01-01", "secret"], row: photoKey("secret", id(1)) }, { place: ["2021-01-01", "secret"], row: "" },
    { place: ["", ""], row: photoKey("secret", id(1)) }, { place: ["2020-01-01", "ours"], row: photoKey("secret", id(1)) }, { place: ["", ""], row: "a!" }]) {
    const { items, checked } = await step(ada, { ...query, cursor: forge(change) });
    assert.ok(items.every(({ albumId }: { albumId: string }) => albumId === "ours") && checked <= 1, JSON.stringify(change));
  }
  for (const change of [{ row: "p!ours!' or RowKey gt 'a" }, { row: 1 }, { place: ["2021-01-01"] }, { scope: "x" }]) {
    assert.equal((await respond(ada, { ...query, cursor: forge(change) })).status, 400, JSON.stringify(change));
  }
  assert.equal((await respond(bob, { q: "jpg", limit: "1", cursor })).status, 400, "a token belongs to one search");

  // Leaving or joining an album takes effect in the middle of a search.
  await table.deleteEntity(partitionKey, memberKey("secret", bob.emails[0]));
  assert.deepEqual((await step(bob, { ...query, cursor })).items, []);
  await addMember("secret", ada);
  assert.equal((await all(ada, { q: "secret" })).items.length, 2);
});

test("a search finds the people of each album separately, also after a merge and while photos are in the bin", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, addPerson, names, step } = await gallery(t);
  await addAlbum("sea", { date: "2024-07-01" }, ada);
  await addAlbum("city", { date: "2025-02-01" }, ada);
  for (const [index, name] of ["one.jpg", "two.jpg", "three.jpg"].entries()) await addPhoto("sea", id(index), { name, tags: index ? [] : ["Boats"] });
  await addPhoto("sea", id(3), { name: "binned.jpg", state: "binned" });
  await addPhoto("city", id(0), { name: "tram.jpg" });
  await addPerson("sea", "nora-1", "Nora", id(0), id(1), id(3));
  await addPerson("sea", "eleonora", "Eleonora", id(2));
  await addPerson("sea", "gone", "Only in the bin", id(3));
  await addPerson("city", "nora-2", "Nora", id(0));

  assert.deepEqual(await names(ada, { person: "nora-1" }), ["one.jpg", "two.jpg"]);
  assert.deepEqual(await names(ada, { person: "nora-2" }), ["tram.jpg"]);
  assert.deepEqual(await names(ada, { person: "nora-1", album: "city" }), []);
  assert.deepEqual(await names(ada, { person: "nora-1", tag: "boats" }), ["one.jpg"]);
  assert.deepEqual(await names(ada, { person: "gone" }), []);
  assert.deepEqual(await names(ada, { person: "nobody" }), []);
  // The names are only for the filter, so the text does not find them.
  assert.deepEqual(await names(ada, { q: "nora" }), []);
  assert.deepEqual((await step(ada, { choices: "1" })).people, [
    { id: "nora-1", name: "Nora", albumId: "sea" }, { id: "eleonora", name: "Eleonora", albumId: "sea" }, { id: "nora-2", name: "Nora", albumId: "city" },
  ]);
  assert.deepEqual((await step(ada, { choices: "1", album: "city" })).people.map(({ id }: { id: string }) => id), ["nora-2"]);

  await table.updateEntity({ partitionKey, rowKey: "n!sea!eleonora", kind: "person", albumId: "sea", id: "eleonora", mergedInto: "nora-1" }, "Replace");
  for (const person of ["nora-1", "eleonora"]) assert.deepEqual(await names(ada, { person }), ["one.jpg", "two.jpg", "three.jpg"]);
  assert.equal((await step(ada, { choices: "1", album: "sea" })).people.length, 1);
  await table.updateEntity({ partitionKey, rowKey: "n!sea!nora-1", kind: "person", albumId: "sea", id: "nora-1", state: "deleting" }, "Replace");
  assert.deepEqual(await names(ada, { person: "nora-1" }), []);
  assert.deepEqual((await step(ada, { choices: "1", album: "sea" })).people, []);
});

test("a connected person is one search choice and finds photos in every album the viewer can open", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, addPerson, names, step } = await gallery(t);
  await addAlbum("sea", { date: "2024-07-01" }, ada, bob);
  await addAlbum("city", { date: "2025-02-01" }, ada);
  await addAlbum("other", { date: "2025-03-01" }, ada);
  await addPhoto("sea", id(1), { name: "one.jpg" });
  await addPhoto("sea", id(2), { name: "two.jpg" });
  await addPhoto("city", id(1), { name: "three.jpg" });
  await addPhoto("other", id(1), { name: "someone-else.jpg" });
  await addPerson("sea", "nora-sea", "Nora", id(1), id(2));
  await addPerson("city", "nora-city", "Mum", id(1));
  await addPerson("other", "another-nora", "Nora", id(1));
  const sharedId = "11111111-1111-4111-8111-111111111111";
  for (const [albumId, personId] of [["sea", "nora-sea"], ["city", "nora-city"]]) {
    await table.updateEntity({ partitionKey, rowKey: `n!${albumId}!${personId}`, sharedId }, "Merge");
  }

  const choices = (await step(ada, { choices: "1" })).people;
  assert.equal(choices.length, 2, "the connected human and the unrelated namesake stay separate");
  const nora = choices.find(({ id }: { id: string }) => id === sharedId);
  assert.deepEqual(nora, {
    id: sharedId, name: "Nora", albumId: "sea",
    people: [
      { id: "nora-sea", name: "Nora", albumId: "sea", photoCount: 2 },
      { id: "nora-city", name: "Mum", albumId: "city", photoCount: 1 },
    ],
  });
  assert.deepEqual(await names(ada, { person: "nora-sea" }), ["one.jpg", "two.jpg", "three.jpg"]);
  assert.deepEqual(await names(ada, { person: "nora-city" }), ["one.jpg", "two.jpg", "three.jpg"]);
  assert.deepEqual(await names(ada, { person: sharedId }), ["one.jpg", "two.jpg", "three.jpg"]);
  assert.deepEqual(await names(ada, { person: "nora-sea", album: "city" }), ["three.jpg"]);
  assert.deepEqual((await step(ada, { choices: "1", album: "city" })).people, [{
    id: "nora-city", name: "Mum", albumId: "city", groupId: sharedId,
    people: [
      { id: "nora-sea", name: "Nora", albumId: "sea", photoCount: 0 },
      { id: "nora-city", name: "Mum", albumId: "city", photoCount: 1 },
    ],
  }]);

  // Bob can open only one part of the connection, so it looks exactly like an ordinary person.
  assert.deepEqual((await step(bob, { choices: "1" })).people,
    [{ id: "nora-sea", name: "Nora", albumId: "sea" }]);
  assert.deepEqual(await names(bob, { person: "nora-sea" }), ["one.jpg", "two.jpg"]);
  for (const hidden of [sharedId, "nora-city"]) assert.deepEqual(await names(bob, { person: hidden }), []);

  // Separating the people makes them independent search choices and filters again.
  await table.updateEntity({
    partitionKey, rowKey: "n!city!nora-city", kind: "person", albumId: "city", id: "nora-city",
    name: "Mum", createdAt: "2026-05-01T12:00:00Z",
  }, "Replace");
  assert.deepEqual((await step(ada, { choices: "1" })).people.map(({ id }: { id: string }) => id),
    ["nora-sea", "nora-city", "another-nora"]);
  assert.deepEqual(await names(ada, { person: "nora-sea" }), ["one.jpg", "two.jpg"]);
  assert.deepEqual(await names(ada, { person: "nora-city" }), ["three.jpg"]);
});

test("only photos that are on show are found", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, names, step } = await gallery(t);
  await addAlbum("a", { photoCount: 1 }, ada);
  for (const [index, state] of ["pending", "binned", "cleaning", "deleting", "deleted", "ready"].entries()) {
    await addPhoto("a", id(index), { name: `${state}.jpg`, state, tags: [state] });
  }
  assert.deepEqual(await names(ada, {}), ["ready.jpg"]);
  assert.deepEqual((await step(ada, { choices: "1" })).tags, ["ready"]);
  await table.updateEntity({ partitionKey, rowKey: albumKey("a"), kind: "deleting" }, "Merge");
  await addAlbum("b", {}, ada);
  assert.deepEqual(await names(ada, {}), []);
});

test("a search over thousands of photos answers in bounded steps and misses none", { timeout: 120_000 }, async (t) => {
  const { table, addAlbum, step } = await gallery(t);
  await addAlbum("big", { title: "Big", date: "2020-01-01", photoCount: 4500 }, ada);
  await addAlbum("next", { title: "Next", date: "2021-01-01", photoCount: 100 }, ada);
  const seed = async (albumId: string, count: number) => {
    for (let start = 0; start < count; start += 100) {
      await table.submitTransaction(Array.from({ length: Math.min(100, count - start) }, (_, index) => {
        const photoId = id(start + index);
        return ["create", { partitionKey, rowKey: photoKey(albumId, photoId), kind: "photo", state: "ready", albumId, id: photoId,
          name: (start + index) % 50 ? "plain.jpg" : "wanted.jpg", uploadedAt: "2026-05-01T12:00:00Z" }];
      }));
    }
  };
  await seed("big", 4500);
  await seed("next", 100);

  for (const [query, expected] of [[{ q: "wanted" }, 92], [{ q: "nowhere" }, 0], [{ q: "wanted", limit: "7" }, 92]] as [Record<string, string>, number][]) {
    const found = new Set<string>();
    let steps = 0;
    let checked = 0;
    let cursor: string | null = null;
    do {
      const result = await step(ada, { ...query, ...(cursor && { cursor }) });
      assert.ok(result.items.length <= Number(query.limit ?? 50));
      assert.ok(result.checked <= 3000, `one step read ${result.checked} photos`);
      for (const { albumId, id } of result.items) found.add(`${albumId}/${id}`);
      checked += result.checked;
      steps += 1;
      cursor = result.cursor;
    } while (cursor);
    assert.equal(found.size, expected);
    assert.equal(checked, 4600);
    assert.ok(steps >= 2);
  }
});

test("a search refuses filters it cannot understand", { timeout: 60_000 }, async (t) => {
  const { addAlbum, respond } = await gallery(t);
  await addAlbum("a", {}, ada);
  for (const query of [{ q: "x".repeat(201) }, { from: "2024-02-31" }, { to: "soon" }, { uploader: "ada@example.com" }, { person: "a!b" }, { album: "a!b" },
    { favorite: "yes" }, { location: "0" }, { limit: "51" }, { tag: "x".repeat(51) }, { cursor: "nonsense" }] as Record<string, string>[]) {
    assert.equal((await respond(ada, query)).status, 400, JSON.stringify(query));
  }
  assert.equal((await respond(outsider, { q: "x" })).status, 403);
});
