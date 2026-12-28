import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { TableClient } = require("@azure/data-tables");
const { BlobServiceClient } = require("@azure/storage-blob");
const { createGalleryApi, albumKey, batchKey, memberKey, partitionKey, photoKey } = require("./gallery");
const { mediaStore } = require("./media");
const { measureStorage } = require("./storage-usage");
const { sweep } = require("./photos");

const person = (name: string) => ({ subject: `user_${name.toLowerCase()}`, name, emails: [`${name.toLowerCase()}@example.com`] });
const [ada, bob, carol, dora] = ["Ada", "Bob", "Carol", "Dora"].map(person);
type Person = typeof ada;

/** Album "a" is where photos leave, "b" is where they arrive. Bob contributes to both, Carol reads both. */
async function twoAlbums(t: TestContext) {
  const [tables, blobs] = await Promise.all([azurite(t, "table"), azurite(t, "blob")]);
  const table = TableClient.fromConnectionString(tables, "Gallery", { allowInsecureConnection: true });
  await table.createTable();
  const service = BlobServiceClient.fromConnectionString(blobs);
  await service.getContainerClient("photos").create();
  const media = mediaStore(service, true);
  const addMember = (albumId: string, identity: Person, role: string) => table.upsertEntity({
    partitionKey, rowKey: memberKey(albumId, identity.emails[0]), kind: "membership", id: `${albumId}-${identity.name}`,
    subject: identity.subject, name: identity.name, email: identity.emails[0], albumId, role,
  }, "Replace");
  const addAlbum = (id: string, title: string) => table.createEntity({
    partitionKey, rowKey: albumKey(id), id, kind: "album", title, photoCount: 0, coverPhotoId: "", revision: 0,
  });
  await addAlbum("a", "Lake house");
  await addAlbum("b", "Family secrets");
  await addMember("a", ada, "Admin");
  await addMember("b", ada, "Admin");
  await addMember("a", bob, "Contributor");
  await addMember("b", bob, "Contributor");
  await addMember("a", carol, "Reader");
  await addMember("b", carol, "Reader");
  await addMember("a", dora, "Admin");

  const send = async (identity: Person, method: string, albumId: string, resource?: string,
    { recordId, variant, body, etag }: { recordId?: string; variant?: string; body?: unknown; etag?: string } = {}) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { albumId, resource, recordId, variant }, headers: new Headers(etag ? { "If-Match": etag } : {}),
      url: `http://localhost/api/albums/${albumId}/${resource}`, text: async () => JSON.stringify(body),
    }, { error: () => {} });
  let color = 0;
  const upload = async (identity: Person, albumId: string, batch: string = crypto.randomUUID(), index = 0) => {
    const file = await require("sharp")({ create: { width: 8, height: 8, channels: 3, background: { r: color++, g: 90, b: 200 } } }).jpeg().toBuffer();
    const result = await createGalleryApi({ table, media, authenticate: async () => identity })({
      method: "POST", params: { albumId, resource: "photos" }, headers: new Headers({ "X-Photo-Name": `${index}.jpg` }),
      url: `http://localhost/api/albums/${albumId}/photos?batch=${batch}&index=${index}`, arrayBuffer: async () => file,
    });
    return { id: result.jsonBody.id as string, status: result.status as number, error: result.jsonBody.error as string, file, batch };
  };
  const move = (identity: Person, photoIds: string[], targetAlbumId = "b", albumId = "a") =>
    send(identity, "POST", albumId, "move", { body: { photoIds, targetAlbumId } });
  const photos = async (albumId: string, identity = ada) => (await send(identity, "GET", albumId, "photos")).jsonBody.items;
  const album = (id: string) => table.getEntity(partitionKey, albumKey(id));
  const rows = async (filter: (row: any) => boolean = () => true) => {
    const result = [];
    for await (const row of table.listEntities()) if (filter(row)) result.push(row);
    return result;
  };
  const files = async (prefix = "") => {
    const result: string[] = [];
    for await (const { name } of media.files()) if (name.startsWith(prefix)) result.push(name);
    return result.sort();
  };
  return { table, media, addMember, send, upload, move, photos, album, rows, files };
}

/** A tomorrow in which the hourly cleanup finds everything that was left behind today. */
const later = () => Date.now() + 2 * 3600_000;

test("moving keeps the original, its details, order and uploader, and leaves nothing behind", { timeout: 60_000 }, async (t) => {
  const { table, media, send, upload, move, photos, album, rows, files } = await twoAlbums(t);
  const own = await upload(ada, "a");
  const shared = crypto.randomUUID();
  const first = await upload(bob, "a", shared, 0);
  const second = await upload(bob, "a", shared, 1);
  const stays = await upload(bob, "a");
  await upload(ada, "b");
  const before = await photos("a");
  assert.equal((await send(bob, "PUT", "a", "photos", { recordId: first.id, variant: "description",
    body: { caption: "На језеру", tags: ["lake", "boat"], version: 0 } })).status, 200);
  assert.equal((await send(ada, "PATCH", "a", "photos", { body: { photoIds: [first.id], date: "2019-07-05" } })).status, 200);
  await send(ada, "PUT", "a", "cover", { body: { photoId: own.id } });
  await send(carol, "PUT", "a", "photos", { recordId: first.id, variant: "favorite" });
  await send(carol, "PUT", "a", "reactions", { recordId: first.id, body: { reaction: "❤️" } });
  await send(carol, "POST", "a", "comments", { recordId: first.id, body: { text: "Lovely", requestId: crypto.randomUUID() } });
  assert.equal((await rows(({ rowKey }) => /^[rcf]!/.test(rowKey))).length, 3, "there are responses to leave behind");
  const described = (await photos("a")).find(({ id }: { id: string }) => id === first.id);

  // The order of the request does not matter; the album order does.
  const result = await move(ada, [second.id, own.id, first.id]);
  assert.equal(result.status, 201, JSON.stringify(result.jsonBody));
  assert.deepEqual(result.jsonBody.items.map(({ id, status }: any) => [id, status]),
    [[second.id, "moved"], [own.id, "moved"], [first.id, "moved"]]);
  assert.equal(result.jsonBody.cleanupPending, false);
  assert.deepEqual([result.jsonBody.album.photoCount, result.jsonBody.target.photoCount], [1, 4]);
  const newId = Object.fromEntries(result.jsonBody.items.map((item: any) => [item.id, item.newId]));

  assert.deepEqual((await photos("a")).map(({ id }: any) => id), [stays.id]);
  const arrived = await photos("b");
  assert.deepEqual(arrived.slice(1).map(({ id }: any) => id), [own, first, second].map(({ id }) => newId[id]));
  const { id, uploader, favorite, ...details } = arrived[2];
  const { id: _, uploader: uploaderBefore, favorite: __, ...detailsBefore } = described;
  assert.deepEqual([detailsBefore.reactionCount, detailsBefore.commentCount], [1, 1]);
  assert.deepEqual(details, { ...detailsBefore, reactionCount: 0, commentCount: 0 },
    "file name, size, dates, caption, tags and rights are the same");
  assert.equal(details.caption, "На језеру");
  assert.equal(uploader.id, uploaderBefore.id);
  assert.equal(uploader.name, "Bob");
  assert.equal(favorite, false);
  assert.equal(details.uploadedAt, before.find((photo: any) => photo.id === first.id).uploadedAt);
  for (const [photo, target] of [[own, newId[own.id]], [first, newId[first.id]], [second, newId[second.id]]] as const) {
    const { url } = (await send(ada, "GET", "b", "photos", { recordId: target, variant: "original" })).jsonBody;
    const response = await fetch(url);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), photo.file);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }

  // The album they left forgets them, apart from where they went.
  assert.equal((await album("a")).coverPhotoId, stays.id);
  assert.deepEqual(await rows(({ rowKey }) => /^[rcf]!/.test(rowKey)), []);
  assert.equal((await files("a/")).length, 3);
  assert.equal((await files("b/")).length, 12);
  const usage = await measureStorage({ table, media });
  assert.ok(usage.albums.find(({ id }: any) => id === "b").original > usage.albums.find(({ id }: any) => id === "a").original);
  const { etag, timestamp, ...tombstone } = await table.getEntity(partitionKey, photoKey("a", first.id));
  delete tombstone["odata.metadata"];
  assert.deepEqual(tombstone, { partitionKey, rowKey: photoKey("a", first.id), albumId: "a", id: first.id, kind: "photo",
    state: "deleted", movedTo: "b", movedId: newId[first.id] });

  // Uploaders keep their rights, and only over their own photos.
  assert.deepEqual((await photos("b", bob)).map(({ canDelete }: any) => canDelete), [false, false, true, true]);
  assert.equal((await send(bob, "DELETE", "b", "photos", { recordId: newId[own.id] })).status, 403);
  assert.equal((await send(bob, "DELETE", "b", "photos", { recordId: newId[first.id] })).status, 200);

  // A repeated upload of the moved file must not bring it back.
  const replay = await upload(bob, "a", shared, 0);
  assert.equal(replay.status, 410);
  assert.match(replay.error, /moved/);
  await sweep(table, media, later());
  assert.equal((await photos("b")).length, 3);
  assert.equal((await files("b/")).length, 12, "a binned photo keeps its files");
});

test("the names of people stay behind, also when the move is interrupted", { timeout: 60_000 }, async (t) => {
  const { table, media, send, upload, move, photos, rows } = await twoAlbums(t);
  const [first, second, stays] = [await upload(ada, "a"), await upload(ada, "a"), await upload(ada, "a")];
  const tag = async (recordId: string, name: string) => assert.equal((await send(ada, "POST", "a", "face-tags",
    { recordId, body: { name, area: { x: 0.1, y: 0.2, width: 0.3, height: 0.3 }, requestId: crypto.randomUUID() } })).status, 201);
  await tag(first.id, "Nora");
  await tag(first.id, "Luka");
  await tag(second.id, "Nora");
  await tag(stays.id, "Nora");
  const people = async (albumId: string) => (await send(ada, "GET", albumId, "faces")).jsonBody.items
    .map(({ name, photoCount }: any) => `${name} ${photoCount}`);

  assert.equal((await move(ada, [first.id])).jsonBody.cleanupPending, false);
  assert.deepEqual([await people("a"), await people("b")], [["Nora 2"], []]);
  const [arrived] = await photos("b");
  assert.deepEqual((await send(ada, "GET", "b", "face-tags", { recordId: arrived.id })).jsonBody.items, []);

  const remove = table.deleteEntity.bind(table);
  table.deleteEntity = async (partition: string, rowKey: string, options: unknown) => {
    if (rowKey.startsWith("t!")) throw new Error("Storage offline");
    return remove(partition, rowKey, options);
  };
  assert.equal((await move(ada, [second.id])).jsonBody.cleanupPending, true);
  table.deleteEntity = remove;
  assert.deepEqual([await people("a"), await people("b")], [["Nora 1"], []], "a tag that is left is not counted");
  await sweep(table, media, later());
  assert.deepEqual((await rows(({ rowKey }) => /^[nt]!/.test(rowKey))).map(({ name, photoId }) => name ?? photoId), ["Nora", stays.id]);
});

test("every move checks both albums", { timeout: 60_000 }, async (t) => {
  const { addMember, send, upload, move, photos, rows, files } = await twoAlbums(t);
  const adas = await upload(ada, "a");
  const bobs = await upload(bob, "a");
  const binned = await upload(bob, "a");
  await send(bob, "DELETE", "a", "photos", { recordId: binned.id });
  const untouched = await rows();
  const both = [adas.id, bobs.id];
  assert.equal((await move(carol, both)).status, 403, "a Reader");
  assert.equal((await move(person("Eve"), both)).status, 403, "an outsider");
  const denied = await move(dora, both);
  assert.equal(denied.status, 403, "an Admin of the source who is no member of the target");
  assert.match(denied.jsonBody.error, /Admin or a Contributor/);
  await addMember("b", dora, "Reader");
  assert.equal((await move(dora, both)).status, 403, "an Admin of the source who only reads the target");
  assert.equal((await move(ada, both, "missing")).status, 404);
  assert.equal((await move(ada, both, "a")).status, 400);
  assert.equal((await move(ada, both, "b!")).status, 400);
  assert.equal((await move(ada, [])).status, 400);
  assert.equal((await move(ada, [adas.id, adas.id])).status, 400);
  assert.equal((await move(ada, Array.from({ length: 21 }, (_, index) => `p${index}`))).status, 400);
  assert.equal((await send(ada, "POST", "a", "move", { body: { photoIds: both, targetAlbumId: "b", extra: 1 } })).status, 400);
  assert.equal((await rows()).length, untouched.length + 1, "only Dora's membership was added");
  assert.equal((await files("b/")).length, 0);

  const result = await move(bob, [adas.id, bobs.id, binned.id, "unknown"]);
  assert.equal(result.status, 201);
  assert.deepEqual(result.jsonBody.items.map(({ status, reason }: any) => [status, reason]),
    [["skipped", "forbidden"], ["moved", undefined], ["skipped", "gone"], ["skipped", "gone"]]);
  assert.deepEqual((await photos("a")).map(({ id }: any) => id), [adas.id]);
  assert.equal((await photos("b")).length, 1);
  assert.equal((await send(ada, "GET", "a", "bin")).jsonBody.items.length, 1);

  assert.equal((await send(ada, "GET", "a")).jsonBody.movePhotos, 20);
});

test("a photo is in exactly one album, wherever a move is interrupted", { timeout: 60_000 }, async (t) => {
  const { table, media, upload, move, photos, album, files, rows } = await twoAlbums(t);
  const batch = crypto.randomUUID();
  const uploads = [await upload(bob, "a", batch, 0), await upload(bob, "a", batch, 1), await upload(bob, "a", batch, 2)];
  const ids = uploads.map(({ id }) => id);
  const { copy, remove } = media;
  const { submitTransaction } = table;
  const together = async () => {
    const [left, right] = [await photos("a"), await photos("b")];
    assert.deepEqual([(await album("a")).photoCount, (await album("b")).photoCount], [left.length, right.length]);
    assert.equal(left.length + right.length, 3, "no photo is lost or shown twice");
    return right.length;
  };

  // One file cannot be copied: the others move, and this one can be tried again.
  const prefix = (await table.getEntity(partitionKey, photoKey("a", ids[1]))).blobPrefix;
  media.copy = async (from: string, to: string) => {
    await copy.call(media, from, to);
    if (from === prefix) throw new Error("Storage offline");
  };
  const partly = await move(bob, ids);
  assert.deepEqual(partly.jsonBody.items.map(({ status, reason }: any) => [status, reason]),
    [["moved", undefined], ["failed", "retry"], ["moved", undefined]]);
  assert.equal(await together(), 2);
  assert.equal((await files("b/")).length, 6, "the unused copy is removed");

  // Nothing can be copied, and the copies cannot be removed either.
  media.copy = async (from: string, to: string) => { await copy.call(media, from, to); throw new Error("Storage offline"); };
  media.remove = async () => { throw new Error("Storage offline"); };
  assert.equal((await move(bob, ids)).jsonBody.items[1].status, "failed");
  assert.equal((await move(bob, [ids[1]])).status, 503);
  assert.equal(await together(), 2);
  assert.equal((await files("b/")).length, 12);

  // The connection breaks before the albums change.
  media.copy = copy;
  table.submitTransaction = async (operations: any[]) => {
    if (operations.some(([, row]) => row.movedTo)) throw Object.assign(new Error("Offline"), { statusCode: 500 });
    return submitTransaction.call(table, operations);
  };
  assert.equal((await move(bob, [ids[1]])).status, 503);
  assert.equal(await together(), 2);

  // The albums change, but the answer is lost, and the files stay behind.
  table.submitTransaction = async (operations: any[]) => {
    const result = await submitTransaction.call(table, operations);
    if (operations.some(([, row]) => row.movedTo)) throw Object.assign(new Error("Offline"), { statusCode: 500 });
    return result;
  };
  const unsure = await move(bob, [ids[1]]);
  assert.equal(unsure.jsonBody.items[0].status, "moved", JSON.stringify(unsure.jsonBody));
  assert.equal(unsure.jsonBody.cleanupPending, true);
  assert.equal(await together(), 3);
  table.submitTransaction = submitTransaction;

  // Repeating the request finds everything done, and finishes the cleanup.
  media.remove = remove;
  const again = await move(bob, ids);
  assert.deepEqual(again.jsonBody.items.map(({ status }: any) => status), ["moved", "moved", "moved"]);
  assert.equal(again.jsonBody.items[1].newId, unsure.jsonBody.items[0].newId);
  assert.equal(again.jsonBody.cleanupPending, false);
  assert.equal(await together(), 3);
  assert.deepEqual(await files("a/"), []);

  // The hourly cleanup removes the copies that nobody published, and nothing else.
  await sweep(table, media, later());
  assert.equal((await files("b/")).length, 9);
  assert.deepEqual(await rows(({ kind, state }) => kind === "photo" && !["ready", "deleted"].includes(state)), []);
  for (const { id } of await photos("b")) {
    const { url } = (await media.link((await table.getEntity(partitionKey, photoKey("b", id))).blobPrefix, "original"));
    assert.equal((await fetch(url)).status, 200);
  }
});

test("changes made during a move win, and simultaneous moves publish one copy", { timeout: 60_000 }, async (t) => {
  const { table, media, addMember, send, upload, move, photos, album, files } = await twoAlbums(t);
  const { copy } = media;
  const during = async (id: string, action: () => Promise<unknown>) => {
    media.copy = async (from: string, to: string) => { await copy.call(media, from, to); await action(); };
    const result = await move(bob, [id]);
    media.copy = copy;
    return result;
  };
  const edited = await upload(bob, "a");
  const latest = await during(edited.id, () => send(bob, "PUT", "a", "photos",
    { recordId: edited.id, variant: "description", body: { caption: "Just now", tags: [], version: 0 } }));
  assert.equal(latest.jsonBody.items[0].status, "moved");
  assert.equal((await photos("b"))[0].caption, "Just now");

  const binned = await upload(bob, "a");
  assert.equal((await during(binned.id, () => send(bob, "DELETE", "a", "photos", { recordId: binned.id }))).jsonBody.items[0].reason, "gone");
  assert.equal((await photos("b")).length, 1);

  const kept = await upload(bob, "a");
  assert.equal((await during(kept.id, () => addMember("b", bob, "Reader"))).status, 403);
  assert.deepEqual((await photos("a")).map(({ id }: any) => id), [kept.id]);
  assert.equal((await files("b/")).length, 3, "the copies of failed moves are gone");
  await addMember("b", bob, "Contributor");

  const results = await Promise.all([move(bob, [kept.id]), move(ada, [kept.id]), move(ada, [kept.id])]);
  const answers = results.map(({ jsonBody }) => jsonBody.items[0]);
  assert.deepEqual(answers.map(({ status }) => status), ["moved", "moved", "moved"]);
  assert.equal(new Set(answers.map(({ newId }) => newId)).size, 1);
  assert.equal((await photos("b")).length, 2);
  assert.deepEqual([(await album("a")).photoCount, (await album("b")).photoCount], [0, 2]);
  assert.equal((await files("b/")).length, 6);
});

test("deleting either album does not harm the photos of the other", { timeout: 60_000 }, async (t) => {
  const { table, media, send, upload, move, photos, album, files, rows } = await twoAlbums(t);
  const [first, second] = [await upload(ada, "a"), await upload(ada, "a")];
  const { remove } = media;
  media.remove = async () => { throw new Error("Storage offline"); };
  const moved = await move(ada, [first.id]);
  assert.equal(moved.jsonBody.cleanupPending, true);
  media.remove = remove;
  // The source goes while its half-finished cleanup still waits.
  const source = await send(ada, "DELETE", "a", undefined, { etag: (await album("a")).etag });
  assert.ok([200, 204].includes(source.status), JSON.stringify(source.jsonBody));
  assert.deepEqual(await files("a/"), []);
  assert.deepEqual(await rows(({ rowKey }) => rowKey.startsWith("p!a!") || rowKey.startsWith("e!a!") || rowKey.startsWith("b!a!")), []);
  const [photo] = await photos("b");
  assert.equal(photo.id, moved.jsonBody.items[0].newId);
  const { url } = (await send(ada, "GET", "b", "photos", { recordId: photo.id, variant: "original" })).jsonBody;
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), first.file);
  assert.equal((await move(ada, [second.id])).status, 404);
  await sweep(table, media, later());
  assert.equal((await files("b/")).length, 3);

  // Permanent deletion removes a photo that arrived by a move like any other.
  await send(ada, "DELETE", "b", "photos", { recordId: photo.id });
  assert.equal((await send(ada, "DELETE", "b", "bin", { recordId: photo.id })).status, 200);
  assert.deepEqual(await files(), []);
  assert.deepEqual(await rows(({ rowKey }) => rowKey.startsWith("e!b!")), [], "its activity goes with it");
});

test("the activity of both albums tells of the move without naming an album the reader cannot see", { timeout: 60_000 }, async (t) => {
  const { table, addMember, send, upload, move, photos } = await twoAlbums(t);
  await addMember("b", person("Eve"), "Reader");
  const batch = crypto.randomUUID();
  const ids = [];
  for (let index = 0; index < 3; index++) ids.push((await upload(bob, "a", batch, index)).id);
  await move(bob, ids.slice(0, 2));
  await move(bob, ids.slice(2));
  const activity = async (identity: Person, albumId: string) => (await send(identity, "GET", albumId, "activity")).jsonBody.items;
  const [out, ...rest] = await activity(carol, "a");
  assert.equal(rest.length, 0, "the upload that left is not listed any more");
  assert.deepEqual([out.type, out.count, out.photoIds, out.album, out.actor.name],
    ["photos-moved-out", 3, [], { id: "b", title: "Family secrets" }, "Bob"]);
  const [arrived] = await activity(carol, "b");
  assert.deepEqual([arrived.type, arrived.count, arrived.album], ["photos-moved-in", 3, { id: "a", title: "Lake house" }]);
  assert.deepEqual([...arrived.photoIds].sort(), (await photos("b")).map(({ id }: any) => id));

  const hidden = await activity(dora, "a");
  assert.equal(hidden[0].album, null);
  assert.ok(!JSON.stringify(hidden).includes("secrets"));
  assert.equal((await activity(person("Eve"), "b"))[0].album, null);
  assert.equal((await send(carol, "GET", "b")).jsonBody.newActivity ?? true, true);

  // Without room for the entries, the move itself still succeeds.
  const { submitTransaction } = table;
  table.submitTransaction = async (operations: any[]) => {
    if (operations.some(([, row]) => row.rowKey.startsWith("e!"))) throw Object.assign(new Error("Full"), { statusCode: 500 });
    return submitTransaction.call(table, operations);
  };
  const last = await upload(bob, "a");
  assert.equal((await move(bob, [last.id])).jsonBody.items[0].status, "moved");
  table.submitTransaction = submitTransaction;
  assert.equal((await photos("b")).length, 4);
});

test("a link to a moved photo leads members of its new album there", { timeout: 60_000 }, async (t) => {
  const { table, send, upload, move } = await twoAlbums(t);
  const { id } = await upload(ada, "a");
  const { newId } = (await move(ada, [id])).jsonBody.items[0];
  const found = await send(carol, "GET", "a", "photos", { recordId: id });
  assert.equal(found.status, 404);
  assert.equal(found.jsonBody.code, "photo_moved");
  assert.deepEqual(found.jsonBody.movedTo, { albumId: "b", photoId: newId });
  const hidden = await send(dora, "GET", "a", "photos", { recordId: id });
  assert.equal(hidden.jsonBody.code, "photo_moved");
  assert.equal("movedTo" in hidden.jsonBody, false);

  // Back again: the photo is new in its old album, and the old link follows it.
  const back = (await move(ada, [newId], "a", "b")).jsonBody.items[0];
  assert.notEqual(back.newId, id);
  assert.deepEqual((await send(carol, "GET", "a", "photos", { recordId: id })).jsonBody.movedTo, { albumId: "a", photoId: back.newId });
  assert.equal((await table.getEntity(partitionKey, batchKey("a", back.newId.slice(22)))).subject, ada.subject);
});
