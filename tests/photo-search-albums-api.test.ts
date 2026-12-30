import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createRequire } from "node:module";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { TableClient } = require("@azure/data-tables");
const { BlobServiceClient } = require("@azure/storage-blob");
const { createGalleryApi, albumKey, memberKey, partitionKey, photoKey } = require("./gallery");
const { mediaStore } = require("./media");
const { sweep } = require("./photos");
const { fingerprintKey, fingerprintVersion, listFingerprints } = require("./photo-search");
const { processMessage, photoSearchProgress } = require("./photo-search-albums");

const person = (name: string) => ({ subject: `user_${name.toLowerCase()}`, name, emails: [`${name.toLowerCase()}@example.com`] });
const [ada, bob, carol, eve] = ["Ada", "Bob", "Carol", "Eve"].map(person);
type Person = typeof ada;
type Message = { albumId: string; photoId?: string };
const later = (hours = 2) => Date.now() + hours * 3600_000;

/** Ada is Admin of the albums a and b, Bob is Contributor and Carol is Reader of a. */
async function gallery(t: TestContext) {
  const [tables, blobs] = await Promise.all([azurite(t, "table"), azurite(t, "blob")]);
  const table = TableClient.fromConnectionString(tables, "Gallery", { allowInsecureConnection: true });
  await table.createTable();
  const service = BlobServiceClient.fromConnectionString(blobs);
  await service.getContainerClient("photos").create();
  const media = mediaStore(service, true);
  for (const id of ["a", "b"]) {
    await table.createEntity({ partitionKey, rowKey: albumKey(id), id, kind: "album", title: id, photoCount: 0, coverPhotoId: "", revision: 0 });
  }
  for (const [albumId, { subject, name, emails: [email] }, role] of [["a", ada, "Admin"], ["b", ada, "Admin"], ["a", bob, "Contributor"], ["a", carol, "Reader"]] as const) {
    await table.createEntity({ partitionKey, rowKey: memberKey(albumId, email), kind: "membership", id: `${albumId}-${name}`, albumId, subject, name, email, role });
  }

  let messages: Message[] = [];
  const queue = {
    down: false,
    async send(message: Message) { if (queue.down) throw Object.assign(new Error("secret"), { code: "ServerBusy" }); messages.push(message); },
    queuePhoto: (albumId: string, photoId: string) => queue.send({ albumId, photoId }),
    queueAlbum: (albumId: string) => queue.send({ albumId }),
    isEmpty: async () => messages.length === 0,
  };
  const model = {
    calls: 0,
    describe: async (_preview: Buffer): Promise<Float32Array> => { model.calls++; return Float32Array.from({ length: 768 }, (_, index) => index === 5 ? 1 : 0); },
  };
  const tools = { table, media, queue, describe: (preview: Buffer) => model.describe(preview) };
  const send = (identity: Person, method: string, albumId: string, resource?: string,
    { recordId, variant, body, photoSearch = queue }: { recordId?: string; variant?: string; body?: unknown; photoSearch?: unknown } = {}) =>
    createGalleryApi({ table, media, authenticate: async () => identity, photoSearch })({
      method, params: { albumId, resource, recordId, variant }, headers: new Headers(),
      url: `http://localhost/api/albums/${albumId}/${resource ?? ""}`, text: async () => JSON.stringify(body),
    });
  let color = 0;
  const upload = async (identity = ada, albumId = "a", photoSearch: unknown = queue): Promise<string> => {
    const file = await require("sharp")({ create: { width: 8, height: 8, channels: 3, background: { r: color++, g: 90, b: 200 } } }).jpeg().toBuffer();
    const result = await createGalleryApi({ table, media, authenticate: async () => identity, photoSearch })({
      method: "POST", params: { albumId, resource: "photos" }, headers: new Headers({ "X-Photo-Name": "photo.jpg" }),
      url: `http://localhost/api/albums/${albumId}/photos?batch=${crypto.randomUUID()}&index=0`, arrayBuffer: async () => file,
    });
    assert.equal(result.status, 201, JSON.stringify(result.jsonBody));
    return result.jsonBody.id;
  };
  const turn = (enabled: unknown, identity = ada, albumId = "a") => send(identity, "PUT", albumId, "photo-search", { body: { enabled } });
  /** Handles everything in the queue, as its trigger does: a failing message comes back up to five times. */
  const work = async () => {
    const errors: string[] = [];
    while (messages.length) {
      const message = messages.shift()!;
      for (let attempt = 1; attempt <= 5; attempt++) {
        try { await processMessage(message, attempt, tools); break; }
        catch (error) { errors.push((error as Error).message); }
      }
    }
    return errors;
  };
  const progress = async (albumId = "a") => photoSearchProgress(table, albumId);
  const fingerprints = async (albumId = "a") => {
    const ids: string[] = [];
    for await (const { photoId } of listFingerprints(table, albumId)) ids.push(photoId);
    return ids;
  };
  const rows = async () => {
    const keys: string[] = [];
    for await (const { rowKey } of table.listEntities()) if (rowKey.startsWith("g!")) keys.push(rowKey);
    return keys;
  };
  const take = () => messages.splice(0);
  return { table, media, queue, model, tools, send, upload, turn, work, progress, fingerprints, rows, take };
}

test("an Admin turns photo search on, existing and new photos are processed once, and turning it off deletes everything", { timeout: 60_000 }, async (t) => {
  const { model, send, upload, turn, work, progress, fingerprints, rows, take } = await gallery(t);
  const describe = async (identity: Person) => (await send(identity, "GET", "a")).jsonBody.photoSearch;
  const existing = [await upload(), await upload(bob)];
  assert.deepEqual(take(), [], "nothing is asked for while the album is off");
  assert.deepEqual(await describe(carol), { on: false }, "off by default");
  assert.equal((await send(ada, "GET", "a", "photo-search")).jsonBody.code, "photo_search_off");
  for (const identity of [bob, carol, eve]) assert.equal((await turn(true, identity)).status, 403);
  assert.equal((await turn("yes")).status, 400);
  assert.deepEqual([await rows(), take()], [[], []]);

  const answer = await turn(true);
  assert.deepEqual([answer.status, answer.jsonBody.album.photoSearch, answer.jsonBody.cleanupPending], [200, { on: true }, false]);
  assert.deepEqual((await send(carol, "GET", "a", "photo-search")).jsonBody, { total: 2, done: 0, failed: 0 }, "every member sees the progress");
  assert.equal((await send(eve, "GET", "a", "photo-search")).status, 403);
  assert.deepEqual(await work(), []);
  const added = await upload(bob);
  assert.deepEqual(await progress(), { total: 3, done: 2, failed: 0 });
  await work();
  assert.deepEqual(await progress(), { total: 3, done: 3, failed: 0 });
  assert.deepEqual((await fingerprints()).sort(), [...existing, added].sort());

  await turn(true);
  await work();
  assert.equal(model.calls, 3, "repeated requests and messages process nothing again");
  for (const resource of [undefined, "photos", "photo-search"]) {
    assert.doesNotMatch(JSON.stringify((await send(ada, "GET", "a", resource)).jsonBody), /fingerprint|"data"/);
  }

  assert.deepEqual((await turn(false)).jsonBody.album.photoSearch, { on: false });
  assert.deepEqual(await rows(), []);
  await upload();
  assert.deepEqual(take(), []);
});

test("nothing arrives after an album was turned off or a photo was deleted while it was being processed", { timeout: 60_000 }, async (t) => {
  const { table, media, model, send, upload, turn, work, rows } = await gallery(t);
  const describe = model.describe;
  const id = await upload();
  await turn(true);
  model.describe = async (preview) => { await turn(false); return describe(preview); };
  await work();
  assert.deepEqual(await rows(), []);

  await turn(true);
  model.describe = async (preview) => {
    await send(ada, "DELETE", "a", "photos", { recordId: id });
    await send(ada, "DELETE", "a", "bin", { recordId: id });
    return describe(preview);
  };
  await work();
  assert.deepEqual(await rows(), ["g!!a"]);
  await sweep(table, media);
  assert.deepEqual(await rows(), ["g!!a"]);
});

test("one bad photo is tried again, does not stop the others and reveals nothing in the log", { timeout: 60_000 }, async (t) => {
  const { table, media, queue, model, upload, turn, work, progress, fingerprints, take } = await gallery(t);
  const log: unknown[] = [];
  for (const level of ["log", "info", "warn", "error"] as const) t.mock.method(console, level, (...values: unknown[]) => log.push(...values));
  const describe = model.describe;
  await upload();
  await upload();
  let bad: Buffer | undefined;
  let failures = 0;
  model.describe = async (preview) => {
    bad ??= preview;
    if (!preview.equals(bad)) return describe(preview);
    failures++;
    throw Object.assign(new Error("secret 0.123"), { name: "ModelError" });
  };
  await turn(true);
  const errors = await work();
  assert.deepEqual([failures, errors.length], [5, 4], "the last attempt ends without poisoning the queue");
  assert.deepEqual(await progress(), { total: 2, done: 1, failed: 1 });
  assert.equal((await fingerprints()).length, 1, "a failed photo is no fingerprint");

  // The cleanup tries again after a day, and gives up after three days of failures.
  await sweep(table, media, later(), queue);
  assert.deepEqual(take(), []);
  for (const expected of [10, 15, 15]) {
    await sweep(table, media, later(25), queue);
    await work();
    assert.equal(failures, expected);
  }

  await turn(false);
  bad = Buffer.alloc(0);
  await turn(true);
  await work();
  assert.deepEqual(await progress(), { total: 2, done: 2, failed: 0 });
  assert.doesNotMatch([...log, ...errors].join("\n"), /secret|0\.123|preview/);
});

test("a last attempt that ends the process leaves the photo marked as failed", { timeout: 60_000 }, async (t) => {
  const { model, tools, upload, turn, progress, take } = await gallery(t);
  await turn(true);
  take();
  const photoId = await upload();
  let seen: unknown;
  const describe = model.describe;
  model.describe = async (preview) => { seen = await progress(); return describe(preview); };
  await processMessage({ albumId: "a", photoId }, 5, tools);
  assert.deepEqual(seen, { total: 1, done: 0, failed: 1 });
  assert.deepEqual(await progress(), { total: 1, done: 1, failed: 0 });
});

test("the cleanup finishes what was interrupted", { timeout: 60_000 }, async (t) => {
  const { table, media, queue, upload, turn, work, progress, rows, take } = await gallery(t);
  await turn(true);
  take();
  t.mock.method(console, "warn", () => {});
  queue.down = true;
  const ids = [await upload(), await upload()];
  queue.down = false;
  await sweep(table, media);
  assert.deepEqual(take(), [], "the cleanup only deletes while the feature is off");
  await sweep(table, media, Date.now(), queue);
  assert.deepEqual(await progress(), { total: 2, done: 0, failed: 0 });
  await sweep(table, media, Date.now(), queue);
  const waiting = take();
  assert.deepEqual(waiting.map(({ photoId }) => photoId).sort(), ids.sort(), "waiting photos are not asked for twice");
  for (const { photoId } of waiting) await queue.queuePhoto("a", photoId!);
  await work();
  assert.deepEqual(await progress(), { total: 2, done: 2, failed: 0 });

  // A fingerprint without its photo, and a removal that stopped halfway.
  await table.createEntity({ partitionKey, rowKey: fingerprintKey("a", "gone"), kind: "fingerprint", version: fingerprintVersion });
  await sweep(table, media);
  assert.equal((await rows()).includes(fingerprintKey("a", "gone")), false);
  await table.updateEntity({ partitionKey, rowKey: "g!!a", state: "removing" }, "Merge");
  await sweep(table, media);
  assert.deepEqual(await rows(), []);
});

test("fingerprints follow photos through the recycle bin, moves and deletion", { timeout: 60_000 }, async (t) => {
  const { table, media, model, send, upload, turn, work, progress, fingerprints, rows, take } = await gallery(t);
  await turn(true);
  const [kept, deleted, moved] = [await upload(), await upload(), await upload()];
  await work();
  const bin = (id: string) => send(ada, "DELETE", "a", "photos", { recordId: id });
  const restore = (id: string) => send(ada, "POST", "a", "bin", { recordId: id, variant: "restore" });
  for (const id of [kept, deleted]) assert.equal((await bin(id)).status, 200);
  assert.equal((await fingerprints()).length, 3, "photos in the bin keep theirs");
  assert.deepEqual(await progress(), { total: 1, done: 1, failed: 0 });
  assert.equal((await restore(kept)).status, 201);
  await work();
  assert.deepEqual([await progress(), model.calls], [{ total: 2, done: 2, failed: 0 }, 3]);
  assert.equal((await send(ada, "DELETE", "a", "bin", { recordId: deleted })).status, 200);
  assert.deepEqual((await fingerprints()).sort(), [kept, moved].sort());

  // Photos that were in the bin when the album was turned on are processed once restored.
  await bin(kept);
  await turn(false);
  await turn(true);
  await work();
  assert.deepEqual(await fingerprints(), [moved]);
  await restore(kept);
  await work();
  assert.deepEqual((await fingerprints()).sort(), [kept, moved].sort());

  const move = async (id: string, from: string, to: string) =>
    (await send(ada, "POST", from, "move", { body: { targetAlbumId: to, photoIds: [id] } })).jsonBody.items[0].newId;
  const inOff = await move(moved, "a", "b");
  assert.ok(inOff);
  assert.deepEqual([take(), await fingerprints("a"), await fingerprints("b")], [[], [kept], []]);
  const back = await move(inOff, "b", "a");
  await work();
  assert.deepEqual((await fingerprints()).sort(), [kept, back].sort());

  const { headers } = await send(ada, "GET", "a");
  const gone = await createGalleryApi({ table, media, authenticate: async () => ada, photoSearch: undefined })({
    method: "DELETE", params: { albumId: "a" }, url: "http://localhost/api/albums/a", headers: new Headers({ "if-match": headers.ETag ?? headers.etag }),
    text: async () => "",
  });
  assert.ok(gone.status < 300, JSON.stringify(gone.jsonBody));
  assert.deepEqual(await rows(), [], "also while the feature is off");
});

test("while the server setting is off, albums and uploads are as before", { timeout: 60_000 }, async (t) => {
  const { table, send, upload, turn, take } = await gallery(t);
  await turn(true);
  take();
  const off = { photoSearch: null };
  assert.equal("photoSearch" in (await send(ada, "GET", "a", undefined, off)).jsonBody, false);
  for (const method of ["GET", "PUT"]) assert.equal((await send(ada, method, "a", "photo-search", { ...off, body: { enabled: true } })).status, 405);
  const id = await upload(ada, "a", null);
  assert.equal((await table.getEntity(partitionKey, photoKey("a", id))).state, "ready");
  assert.deepEqual(take(), []);
});
