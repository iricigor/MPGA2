import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { createGalleryApi, partitionKey, albumKey, memberKey, photoKey } = require("./gallery");
const { fingerprintKey, fingerprintVersion, saveFingerprint } = require("./photo-search");
const { readSearch } = require("./photo-search-query");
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
  const matchOf = (index: number) => all.find((photo) => photo.id === id(index)).match;
  assert.deepEqual([30, 10, 8, 7, 6, 1].map(matchOf), ["strong", "strong", "possible", "possible", "weak", "weak"]);
  assert.deepEqual([first, second, third].map(({ nextMatch }) => nextMatch), ["strong", "possible", null]);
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
  assert.deepEqual(await find(ada), { items: [], waiting: 0, cursor: null, nextMatch: null });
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
  await add(fingerprintKey("sea", id(6)), { kind: "fingerprint-failed", version: fingerprintVersion });
  await addPhoto("sea", id(7));
  await add(fingerprintKey("sea", id(7)), { kind: "fingerprint", version: fingerprintVersion - 1, data: Buffer.alloc(2) });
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
      partitionKey, rowKey: fingerprintKey("large", id(index)), kind: "fingerprint", version: fingerprintVersion, data: low,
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

test("with an album, photos and counts come only from that one, in the order they have without the others", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, find } = await gallery(t);
  /** A photo or text with a dog on one axis and a child on another. */
  const showing = (dog: number, child: number, other = 0) => {
    const length = Math.hypot(dog, child, other);
    return Float32Array.from({ length: 768 }, (_, axis) => ([other, dog, child][axis] ?? 0) / length);
  };
  const describeText = async (text: string) => showing(Number(text.includes("dog")), Number(text.includes("child")));
  const add = async (albumId: string, index: number, fingerprint: Float32Array) => {
    await addPhoto(albumId, id(index));
    await saveFingerprint(table, albumId, id(index), fingerprint);
  };
  const all = async (query: Record<string, string>) => {
    const pages = [await find(ada, query, { describeText })];
    while (pages.at(-1).cursor) pages.push(await find(ada, { ...query, cursor: pages.at(-1).cursor }, { describeText }));
    return pages.map(({ items, waiting }) => ({ ids: items.map((photo: { id: string }) => photo.id), waiting }));
  };
  await addAlbum("one", { photoSearch: true }, ada);
  for (let index = 1; index <= 15; index++) await add("one", index, showing(index, 16 - index, 10 + index % 4));
  await addPhoto("one", id(16));
  const searches = ["dog", "dog OR child", "dog AND !child"];
  const alone = await Promise.all(searches.map((q) => all({ q })));

  // These are better than all photos of the other album, and change the averages of a combined search.
  await addAlbum("two", { photoSearch: true }, ada);
  for (let index = 21; index <= 40; index++) await add("two", index, showing(1, index % 3));
  await addPhoto("two", id(41));
  assert.notDeepEqual(await all({ q: "dog OR child" }), alone[1]);
  assert.deepEqual(await Promise.all(searches.map((q) => all({ q, album: "one" }))), alone);
  assert.deepEqual(alone.map((pages) => pages.map(({ ids, waiting }) => [ids.length, waiting])), searches.map(() => [[12, 1], [3, 1]]));
});

test("an album that cannot be searched answers like one that does not exist", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, find, respond, texts } = await gallery(t);
  await addAlbum("open", { photoSearch: true }, ada);
  await addAlbum("shared", { photoSearch: true }, ada, bob);
  await addAlbum("off", { photoSearch: false }, ada);
  await addAlbum("private", { photoSearch: true }, bob);
  for (const album of ["open", "shared", "off", "private"]) {
    await addPhoto(album, id(1), 0.5);
    await addPhoto(album, id(2));
  }
  const nothing = { items: [], waiting: 0, cursor: null, nextMatch: null };
  for (const album of ["unknown", "private", "off"]) {
    assert.deepEqual(await find(ada, { q: "a dog", album }), nothing, album);
    assert.deepEqual(await find(ada, { q: "a dog AND !a cat", album }), { ...nothing, understood: "a dog, without a cat" }, album);
  }
  assert.deepEqual(texts, [], "the model is not needed without an album");
  assert.equal((await respond(ada, { q: "a dog", album: "a/b" })).status, 400);

  assert.equal((await find(ada, { q: "a dog", album: "shared" })).items.length, 1);
  assert.deepEqual(await find(ada, { q: "a dog", album: "shared" }, {
    describeText: async () => {
      await table.deleteEntity(partitionKey, memberKey("shared", "ada@example.com"));
      return scoring(1);
    },
  }), nothing, "access was lost during the search");
  assert.deepEqual(await find(ada, { q: "a dog", album: "shared" }), nothing, "access was lost before the search");
  assert.equal((await find(bob, { q: "a dog", album: "shared" })).items.length, 1);
});

test("the next page belongs to the album of the first one", { timeout: 60_000 }, async (t) => {
  const { addAlbum, addPhoto, find, respond } = await gallery(t);
  for (const album of ["one", "two"]) {
    await addAlbum(album, { photoSearch: true }, ada);
    for (let index = 1; index <= 13; index++) await addPhoto(album, id(index), 0.1);
  }
  const [everywhere, one] = [await find(ada), await find(ada, { q: "a dog", album: "one" })];
  for (const query of [{ album: "one", cursor: everywhere.cursor }, { album: "two", cursor: one.cursor }, { cursor: one.cursor }]) {
    assert.equal((await respond(ada, { q: "a dog", ...query })).status, 400, JSON.stringify(query));
  }
  assert.equal((await find(ada, { q: "a dog", album: "one", cursor: one.cursor })).items.length, 1);
  // Published apps and open pages may still hold a token like this.
  const token = Buffer.from(JSON.stringify({ scope: "photo-search:a dog", offset: 12 })).toString("base64url");
  assert.equal((await find(ada, { q: "a dog", cursor: token })).items.length, 12);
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
test("AND, OR, NOT and brackets are read in the usual order", () => {
  const side = (wanted: string[], unwanted: string[] = []) => ({ wanted, unwanted });
  const cases: [string, string, ReturnType<typeof side>[]][] = [
    ["birthday cake AND candles", "birthday cake and candles", [side(["birthday cake", "candles"])]],
    ["dog !cat", "dog, without cat", [side(["dog"], ["cat"])]],
    ["dog NOT cat", "dog, without cat", [side(["dog"], ["cat"])]],
    ["!cat AND dog", "dog, without cat", [side(["dog"], ["cat"])]],
    ["dog !! cat", "dog and cat", [side(["dog", "cat"])]],
    ["a OR b AND c", "a or (b and c)", [side(["a"]), side(["b", "c"])]],
    ["(a OR b) AND c", "(a or b) and c", [side(["a", "c"]), side(["b", "c"])]],
    ["(child OR dog) AND !cat", "(child or dog), without cat", [side(["child"], ["cat"]), side(["dog"], ["cat"])]],
    ["a !(b OR c)", "a, without (b or c)", [side(["a"], ["b", "c"])]],
    ["a !(b AND c)", "a, without (b and c)", [side(["a"], ["b"]), side(["a"], ["c"])]],
    ["((a OR (b AND !(c OR !d))))", "a or (b, without (c or (without d)))", [side(["a"]), side(["b", "d"], ["c"])]],
  ];
  for (const [q, understood, sides] of cases) assert.deepEqual(readSearch(q), { sides, understood }, q);

  for (const q of ["a dog and a cat", "not a cat", "Happy birthday!", "Bonne fête !", "wow!!", "!", "beach (summer)", ":)", "ANDY or NOTE"]) {
    assert.deepEqual(readSearch(q), { sides: [side([q])] }, `${q} is one phrase`);
  }
});

test("a search that cannot be understood says what to change", () => {
  const cases: [string, RegExp][] = [
    ...["dog AND", "OR dog", "dog AND OR cat", "dog NOT", "dog AND ()", "a OR !!"].map((q): [string, RegExp] => [q, /Something is missing/]),
    ...["(dog AND cat", "dog AND cat)", "a OR (b AND (c)"].map((q): [string, RegExp] => [q, /brackets do not match/]),
    ...["!cat", "NOT (a OR b)", "dog OR !cat", "dog !(a AND !b) OR !c"].map((q): [string, RegExp] => [q, /what to look for as well/]),
    [Array.from({ length: 9 }, (_, index) => `word${index}`).join(" OR "), /at most 8/],
  ];
  for (const [q, message] of cases) {
    assert.throws(() => readSearch(q), (error: Error & { status: number; code: string }) =>
      error.status === 400 && error.code === "unclear_search" && message.test(error.message), q);
  }
  assert.equal(readSearch(Array.from({ length: 8 }, (_, index) => `word${index}`).join(" OR ")).sides.length, 8);
});

test("a combined search moves unwanted photos down and gives each side of OR a place", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, addPhoto, find, respond } = await gallery(t);
  await addAlbum("open", { photoSearch: true }, ada);
  await addAlbum("closed", { photoSearch: true }, bob);
  /** What is in a photo or text, each on an axis of its own. */
  const showing = (parts: Record<string, number>) => {
    const fingerprint = new Float32Array(768);
    ["other", "dog", "cat", "child"].forEach((name, axis) => { fingerprint[axis] = parts[name] ?? 0; });
    const length = Math.hypot(...fingerprint);
    return fingerprint.map((value) => value / length);
  };
  const texts: string[] = [];
  const describeText = async (text: string) => {
    texts.push(text);
    return showing(Object.fromEntries(text.split(" and ").map((word) => [word, 1])));
  };
  const add = async (albumId: string, index: number, parts: Record<string, number>) => {
    await addPhoto(albumId, id(index));
    await saveFingerprint(table, albumId, id(index), showing(parts));
  };
  // Every photo of a dog is closer to its word than the two photos of a child are to theirs.
  for (let index = 1; index <= 20; index++) await add("open", index, { dog: 1, other: index / 100 });
  await add("open", 21, { dog: 1, cat: 0.5 });
  await add("open", 22, { child: 0.3, other: 1 });
  await add("open", 23, { child: 0.2, other: 1 });
  await add("open", 24, { other: 1 });
  await add("open", 25, { dog: 0.08, other: 1 });
  const idsOf = ({ items }: { items: { id: string }[] }) => items.map((photo) => photo.id);
  const all = async (q: string) => {
    const pages = [await find(ada, { q }, { describeText })];
    while (pages.at(-1).cursor) pages.push(await find(ada, { q, cursor: pages.at(-1).cursor }, { describeText }));
    return pages;
  };

  const without = await all("dog AND !cat");
  assert.equal(without[0].understood, "dog, without cat");
  assert.equal(without.flatMap(idsOf).indexOf(id(21)), 21, "after all photos without a cat that may match, but still in the list");
  assert.equal(without.flatMap(idsOf).length, 25);
  const matchesOf = (pages: { items: { id: string; match: string }[] }[]) =>
    pages.flatMap(({ items }) => items.map(({ match }) => match));
  assert.deepEqual(matchesOf(without), [...Array(20).fill("strong"), "possible", ...Array(4).fill("weak")]);

  const either = await all("dog OR child");
  assert.equal(either[0].understood, "dog or child");
  assert.equal(idsOf(either[0]).length, 12);
  for (const index of [22, 23]) assert.ok(idsOf(either[0]).includes(id(index)));
  assert.equal(new Set(either.flatMap(idsOf)).size, 25, "each photo is on one page");
  assert.equal(either.flatMap(idsOf).length, 25);
  assert.deepEqual(matchesOf(either), [...Array(23).fill("strong"), "possible", "weak"], "the side that fits best counts");

  // Another person's photos would change the averages, so the same answer shows that they do not count.
  for (let index = 1; index <= 20; index++) await add("closed", index, { child: 1 });
  assert.deepEqual((await all("dog OR child")).map(idsOf), either.map(idsOf));

  assert.equal("understood" in await find(ada, { q: "dog" }, { describeText }), false);
  texts.length = 0;
  const { status, jsonBody } = await respond(ada, { q: "dog AND" }, { describeText });
  assert.equal(status, 400);
  assert.equal(jsonBody.code, "unclear_search");
  assert.match(jsonBody.error, /Something is missing/);
  assert.deepEqual(texts, [], "the model is not needed for a search that is not understood");
});
