import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createRequire } from "node:module";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { TableClient } = require("@azure/data-tables");
const { createGalleryApi, partitionKey, albumKey, batchKey, memberKey, photoKey, personPrefix } = require("./gallery");
const { sweep } = require("./photos");

const ada = { subject: "user_ada", name: "Ada", emails: ["ada@example.com"] };
const bob = { subject: "user_bob", name: "Bob", emails: ["bob@example.com"] };
const carol = { subject: "user_carol", name: "Carol", emails: ["carol@example.com"] };
/** Uses the gallery, but only an album of their own. */
const outsider = { subject: "user_outsider", name: "Outsider", emails: ["outsider@example.com"] };
type Identity = typeof ada;
type Area = { x: number; y: number; width: number; height: number };
const batches = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
/** Ada uploaded the first and the last photo, Bob the second one. */
const photoIds = batches.map((batch, index) => `${String(index + 1).padStart(12, "0")}000000000-${batch}`);
const [photo, bobs, third] = photoIds;
const face: Area = { x: 0.1, y: 0.2, width: 0.25, height: 0.3 };

async function gallery(t: TestContext, more: [string, Identity, string][] = []) {
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "Gallery", { allowInsecureConnection: true });
  await table.createTable();
  const media = { remove: async (_prefix: string) => {} };
  const members: [string, Identity, string][] = [["a", ada, "Admin"], ["a", bob, "Contributor"], ["a", carol, "Reader"], ["b", outsider, "Admin"], ["b", ada, "Admin"], ...more];
  const albums = [...new Set(members.map(([id]) => id))];
  for (const id of albums) {
    await table.createEntity({ partitionKey, rowKey: albumKey(id), id, kind: "album", title: id, photoCount: 3, coverPhotoId: "", revision: 0 });
  }
  for (const [albumId, { subject, name, emails: [email] }, role] of members) {
    await table.createEntity({ partitionKey, rowKey: memberKey(albumId, email), kind: "membership", id: `${albumId}-${name}`, albumId, subject, name, email, role });
  }
  for (const [index, id] of photoIds.entries()) {
    const { subject } = index === 1 ? bob : ada;
    await table.createEntity({ partitionKey, rowKey: batchKey("a", batches[index]), kind: "batch", subject });
    for (const albumId of albums) {
      await table.createEntity({ partitionKey, rowKey: photoKey(albumId, id), albumId, id, kind: "photo", state: "ready",
        name: "photo.jpg", blobPrefix: `${albumId}/${id}/x`, uploadedBy: subject, uploaderName: "Someone" });
    }
  }
  type Options = { recordId?: string; variant?: string; body?: unknown; albumId?: string; store?: unknown; query?: string };
  const send = async (identity: Identity, method: string, resource: string, { recordId, variant, body, albumId = "a", store = table, query = "" }: Options = {}) =>
    createGalleryApi({ table: store, media, authenticate: async () => identity })({
      method, params: { albumId, resource, recordId, variant }, headers: new Headers(),
      url: `http://localhost/api/albums/${albumId}/${resource}${query}`, text: async () => JSON.stringify(body),
    });
  const tag = (identity: Identity, recordId: string, name: unknown, area?: unknown, options: Options & { requestId?: string } = {}) =>
    send(identity, "POST", "face-tags", { recordId, body: { name, area, requestId: options.requestId ?? crypto.randomUUID() }, ...options });
  /** What a member sees: names with their number of photos. */
  const people = async (identity: Identity = ada, albumId = "a") =>
    (await send(identity, "GET", "faces", { albumId })).jsonBody.items.map((person: any) => `${person.name} ${person.photoCount}`);
  const person = async (name: string) => (await send(ada, "GET", "faces")).jsonBody.items.find((item: any) => item.name === name);
  const tags = async (recordId: string) => (await send(carol, "GET", "face-tags", { recordId })).jsonBody.items
    .map((item: any) => `${item.person.name}${item.area ? " marked" : ""}`);
  const rows = async (pattern = /^[nt]!/) => {
    const found = [];
    for await (const row of table.listEntities()) if (pattern.test(row.rowKey)) found.push(row);
    return found;
  };
  const etags = async () => [(await table.getEntity(partitionKey, albumKey("a"))).etag, (await table.getEntity(partitionKey, photoKey("a", photo))).etag];
  return { table, media, send, tag, people, person, tags, rows, etags };
}

test("people are tagged with or without an area and listed with their photos", { timeout: 60_000 }, async (t) => {
  const { table, send, tag, people, person, tags, rows, etags } = await gallery(t);
  assert.deepEqual((await send(carol, "GET", "faces")).jsonBody, { items: [] });

  const requestId = crypto.randomUUID();
  const first = await tag(ada, photo, "  Nora \n Sample ", face, { requestId });
  assert.equal(first.status, 201);
  assert.deepEqual(first.jsonBody.items.map(({ id, area, person }: any) => ({ id, area, name: person.name })), [{ id: requestId, area: face, name: "Nora Sample" }]);
  assert.equal(first.jsonBody.album.faces.nameLength, 80);
  assert.equal((await tag(ada, photo, "Nora Sample", face, { requestId })).jsonBody.items.length, 1, "a repeated request does not tag twice");
  assert.equal((await rows()).length, 2);
  const stored = (await rows(/^t!/))[0];
  assert.deepEqual([stored.source, stored.state], ["manual", "confirmed"]);
  assert.doesNotMatch(JSON.stringify(await rows()), /user_|@/, "nothing links a tagged person to an account");

  // An existing person does not change the album, so that simultaneous tags and edits do not collide.
  const before = await etags();
  const again = await Promise.all([tag(bob, bobs, "nora SAMPLE"), tag(ada, third, "Nora Sample", { ...face, width: 0.5 })]);
  assert.deepEqual(again.map(({ status }) => status), [201, 201]);
  assert.deepEqual(await etags(), before);
  assert.deepEqual(await people(carol), ["Nora Sample 3"]);
  const { id, face: crop } = await person("Nora Sample");
  assert.deepEqual(crop, { photoId: third, area: { ...face, width: 0.5 } }, "the largest area makes the best picture");
  assert.deepEqual((await send(carol, "GET", "faces", { recordId: id })).jsonBody.photoIds.sort(), photoIds);

  // Marking someone who was only mentioned adds the area to the same tag.
  assert.deepEqual(await tags(bobs), ["Nora Sample"]);
  await tag(bob, bobs, "Nora Sample", face);
  assert.deepEqual(await tags(bobs), ["Nora Sample marked"]);
  await tag(bob, bobs, "Nora Sample");
  assert.deepEqual(await tags(bobs), ["Nora Sample marked"], "a marked person needs no second mention");
  assert.equal((await rows(/^t!/)).length, 3);

  const [{ id: tagId }] = (await send(bob, "GET", "face-tags", { recordId: bobs })).jsonBody.items;
  const moved = await send(bob, "PATCH", "face-tags", { recordId: bobs, variant: tagId, body: { area: { x: 0.9, y: 0.9, width: 0.1000004, height: 0.1 } } });
  assert.deepEqual(moved.jsonBody.items[0].area, { x: 0.9, y: 0.9, width: 0.1, height: 0.1 });
  const renamed = await send(bob, "PATCH", "face-tags", { recordId: bobs, variant: tagId, body: { name: "Luka" } });
  assert.deepEqual(renamed.jsonBody.items.map((item: any) => [item.id, item.person.name, item.area.x]), [[tagId, "Luka", 0.9]], "only this tag gets another person");
  assert.deepEqual(await people(), ["Nora Sample 2", "Luka 1"]);

  // Nobody is tagged as Luka any more, so the name goes too.
  const removed = await send(bob, "DELETE", "face-tags", { recordId: bobs, variant: tagId });
  assert.deepEqual([removed.status, removed.jsonBody.items], [200, []]);
  assert.equal((await send(bob, "DELETE", "face-tags", { recordId: bobs, variant: tagId })).status, 200, "a repeated request changes nothing");
  assert.equal((await send(bob, "PATCH", "face-tags", { recordId: bobs, variant: tagId, body: { area: face } })).status, 404);
  assert.deepEqual(await people(), ["Nora Sample 2"]);
  assert.doesNotMatch(JSON.stringify(await rows()), /Luka/);
  assert.equal((await table.getEntity(partitionKey, albumKey("a"))).photoCount, 3);
});

test("simultaneous tags with a new name create one person", { timeout: 60_000 }, async (t) => {
  const { tag, people, rows } = await gallery(t);
  const answers = await Promise.all([tag(ada, photo, "Mira"), tag(bob, bobs, "mira"), tag(ada, third, "MIRA"), tag(ada, photo, "Mira", face)]);
  assert.deepEqual(answers.map(({ status }) => status), [201, 201, 201, 201]);
  assert.match((await people())[0], /^mira 3$/i);
  assert.equal((await rows(/^n!/)).length, 1);
});

test("roles decide who tags and who changes people, and outsiders learn nothing", { timeout: 60_000 }, async (t) => {
  const { send, tag, people, person, rows } = await gallery(t);
  await tag(ada, photo, "Nora", face);
  await tag(ada, photo, "Luka");
  // The same name in another album is another person.
  await tag(outsider, photo, "Nora", face, { albumId: "b" });
  const [nora, luka] = [await person("Nora"), await person("Luka")];
  const [{ id: tagId }] = (await send(carol, "GET", "face-tags", { recordId: photo })).jsonBody.items;
  const before = await rows();

  const attempts = [
    ["POST", "face-tags", { recordId: photo, body: { name: "Nora", requestId: crypto.randomUUID() } }],
    ["PATCH", "face-tags", { recordId: photo, variant: tagId, body: { area: face } }],
    ["DELETE", "face-tags", { recordId: photo, variant: tagId }],
    ["PATCH", "faces", { recordId: nora.id, body: { name: "Changed" } }],
    ["POST", "faces", { recordId: nora.id, variant: "merge", body: { into: luka.id } }],
    ["DELETE", "faces", { recordId: nora.id }],
  ] as const;
  for (const identity of [bob, carol, outsider]) {
    // Contributors do everything but rename and delete people.
    for (const [method, resource, options] of identity === bob ? [attempts[3], attempts[5]] : attempts) {
      assert.equal((await send(identity, method, resource, options)).status, 403, `${identity.name}: ${method} ${resource}`);
    }
  }
  for (const [resource, options] of [["faces", {}], ["faces", { recordId: nora.id }], ["face-tags", { recordId: photo }]] as const) {
    assert.equal((await send(carol, "GET", resource, options)).status, 200);
    const answer = await send(outsider, "GET", resource, options);
    assert.equal(answer.status, 403);
    assert.doesNotMatch(JSON.stringify(answer.jsonBody), /Nora|Luka|photoCount/);
  }
  assert.deepEqual(await rows(), before);
  assert.deepEqual(await people(outsider, "b"), ["Nora 1"]);
  // A person of one album cannot be reached or merged through another one, even by an Admin of both.
  const other = (await send(ada, "GET", "faces", { albumId: "b" })).jsonBody.items[0];
  assert.notEqual(other.id, nora.id);
  assert.equal((await send(ada, "GET", "faces", { recordId: other.id })).status, 404);
  assert.equal((await send(ada, "POST", "faces", { recordId: nora.id, variant: "merge", body: { into: other.id } })).status, 404);
  const album = await send(outsider, "GET", "");
  assert.deepEqual(album.jsonBody, { id: "a", title: "a", role: null });
});

test("unusable names and areas are refused", { timeout: 60_000 }, async (t) => {
  const { send, tag, rows } = await gallery(t);
  for (const name of ["", "  ", "x".repeat(81), 5, undefined, "a\u0000b", "a\u202eb"]) {
    const { status, jsonBody } = await tag(ada, photo, name);
    assert.deepEqual([status, jsonBody.field], [400, "name"]);
  }
  for (const area of [{ ...face, width: 0 }, { ...face, x: -0.1 }, { ...face, x: 0.9 }, { ...face, height: Number.NaN }, { ...face, y: "0.2" },
    { x: 0, y: 0, width: 1 }, { ...face, angle: 3 }, [0, 0, 1, 1], "all"]) {
    assert.equal((await tag(ada, photo, "Nora", area)).status, 400, JSON.stringify(area));
  }
  assert.equal((await tag(ada, photo, "Nora", face, { requestId: "not-a-uuid" })).status, 400);
  assert.equal((await tag(ada, "missing", "Nora")).status, 404);
  assert.deepEqual(await rows(), []);
  await tag(ada, photo, "Nora");
  const [{ id }] = (await send(ada, "GET", "face-tags", { recordId: photo })).jsonBody.items;
  for (const body of [{}, { area: null }, { name: "Nora", personId: "x" }]) {
    assert.equal((await send(ada, "PATCH", "face-tags", { recordId: photo, variant: id, body })).status, 400);
  }
});

test("Admins rename and merge people in all their photos at once", { timeout: 60_000 }, async (t) => {
  const { send, tag, people, person, tags, rows } = await gallery(t);
  await tag(ada, photo, "Nora", face);
  await tag(bob, bobs, "Nora", face);
  await tag(ada, photo, "Norah", { ...face, x: 0.6 });
  await tag(ada, third, "Norah");
  await tag(bob, bobs, "Norah");
  await tag(ada, third, "Luka");
  const [nora, norah, luka] = [await person("Nora"), await person("Norah"), await person("Luka")];
  const rename = (recordId: string, name: string) => send(ada, "PATCH", "faces", { recordId, body: { name } });
  const merge = (recordId: string, into: string) => send(ada, "POST", "faces", { recordId, variant: "merge", body: { into } });

  const renamed = await rename(luka.id, "Luka  Sample");
  assert.deepEqual([renamed.status, renamed.jsonBody.person.name, renamed.jsonBody.person.photoCount], [200, "Luka Sample", 1]);
  assert.equal((await rename(luka.id, "LUKA sample")).jsonBody.person.name, "LUKA sample", "only the case changes");
  const taken = await rename(luka.id, "nora");
  assert.deepEqual([taken.status, taken.jsonBody.field, taken.jsonBody.code], [409, "name", "name_taken"]);

  assert.equal((await merge(nora.id, nora.id)).status, 400);
  const merged = await merge(norah.id, nora.id);
  assert.equal(merged.status, 201);
  assert.deepEqual([merged.jsonBody.person.name, merged.jsonBody.person.photoCount], ["Nora", 3]);
  assert.equal((await merge(norah.id, nora.id)).jsonBody.person.photoCount, 3, "a repeated request changes nothing");
  assert.deepEqual(await people(carol), ["Nora 3", "LUKA sample 1"]);
  assert.deepEqual(await tags(photo), ["Nora marked", "Nora marked"], "both areas stay");
  assert.deepEqual(await tags(bobs), ["Nora marked"], "the mention without an area is covered by the marked face");
  assert.doesNotMatch(JSON.stringify(await rows()), /Norah/);
  for (const answer of [await rename(norah.id, "Back"), await send(ada, "GET", "faces", { recordId: norah.id }), await merge(luka.id, norah.id)]) {
    assert.equal(answer.status, 404);
  }

  // The name is free again, and merging a merged person takes everything along.
  await tag(ada, third, "Norah");
  assert.deepEqual(await people(), ["Nora 3", "LUKA sample 1", "Norah 1"]);
  await merge(nora.id, luka.id);
  assert.deepEqual(await people(), ["LUKA sample 3", "Norah 1"]);

  // Removing the marked face in a photo does not bring the hidden mention back.
  const [{ id }] = (await send(bob, "GET", "face-tags", { recordId: bobs })).jsonBody.items;
  assert.deepEqual((await send(bob, "DELETE", "face-tags", { recordId: bobs, variant: id })).jsonBody.items, []);
  assert.deepEqual(await people(), ["LUKA sample 2", "Norah 1"]);
});

test("deleting a person hides the name at once and finishes later if interrupted", { timeout: 60_000 }, async (t) => {
  const { table, media, send, tag, people, person, tags, rows } = await gallery(t);
  for (const id of photoIds) await tag(ada, id, "Nora", face);
  await tag(ada, photo, "Nina");
  await tag(ada, photo, "Luka");
  const [nora, nina] = [await person("Nora"), await person("Nina")];
  await send(ada, "POST", "faces", { recordId: nina.id, variant: "merge", body: { into: nora.id } });

  const remove = table.deleteEntity.bind(table);
  let left = 1;
  table.deleteEntity = async (partition: string, rowKey: string, options: unknown) => {
    if (!left--) throw new Error("Storage offline");
    return remove(partition, rowKey, options);
  };
  const interrupted = await send(ada, "DELETE", "faces", { recordId: nora.id });
  assert.deepEqual([interrupted.status, interrupted.jsonBody.cleanupPending], [200, true]);
  table.deleteEntity = remove;
  assert.deepEqual(await people(), ["Luka 1"]);
  assert.deepEqual(await tags(photo), ["Luka"]);
  assert.doesNotMatch(JSON.stringify(await rows()), /Nora|Nina/);

  // Someone with this name can be tagged again before the rest is gone, and stays.
  await tag(ada, photo, "Nora");
  await sweep(table, media, Date.now());
  assert.equal((await rows()).length, 4, "two people with one tag each");
  assert.deepEqual(await people(), ["Luka 1", "Nora 1"]);
  const again = await person("Nora");
  assert.equal((await send(ada, "DELETE", "faces", { recordId: again.id })).jsonBody.cleanupPending, false);
  assert.equal((await rows()).length, 2);
  assert.equal((await send(ada, "DELETE", "faces", { recordId: again.id })).status, 404);
});

test("tags follow their photo into the recycle bin and end with it", { timeout: 60_000 }, async (t) => {
  const { table, media, send, tag, people, person, tags, rows } = await gallery(t);
  await tag(ada, photo, "Nora", { x: 0, y: 0, width: 1, height: 1 });
  await tag(ada, third, "Nora", face);
  await tag(ada, photo, "Luka");
  const { id } = await person("Luka");
  const bin = () => send(ada, "DELETE", "photos", { recordId: photo });
  await bin();
  assert.deepEqual(await people(carol), ["Nora 1"], "names of invisible photos are only for those who can remove them");
  assert.deepEqual(await people(ada), ["Nora 1", "Luka 0"]);
  assert.equal((await person("Nora")).face.photoId, third);
  assert.equal((await send(carol, "GET", "faces", { recordId: id })).status, 404);
  for (const [method, options] of [["GET", {}], ["POST", { body: { name: "Nora", requestId: crypto.randomUUID() } }]] as const) {
    assert.equal((await send(ada, method, "face-tags", { recordId: photo, ...options })).status, 404);
  }
  await send(ada, "POST", "bin", { recordId: photo, variant: "restore" });
  assert.deepEqual(await people(carol), ["Nora 2", "Luka 1"]);
  assert.deepEqual(await tags(photo), ["Nora marked", "Luka"]);

  // The storage fails halfway: the hourly cleanup finishes the job, and removes people without a photo.
  await bin();
  const remove = table.deleteEntity.bind(table);
  table.deleteEntity = async (partition: string, rowKey: string, options: unknown) => {
    if (rowKey.startsWith("t!")) throw new Error("Storage offline");
    return remove(partition, rowKey, options);
  };
  assert.equal((await send(ada, "DELETE", "bin", { recordId: photo })).jsonBody.cleanupPending, true);
  table.deleteEntity = remove;
  await sweep(table, media, Date.now() + 2 * 3600_000);
  assert.deepEqual((await rows()).map((row: any) => row.name ?? row.photoId), ["Nora", third]);

  // Nobody is listed any more once their last photo is gone for good.
  await tag(bob, bobs, "Ida");
  await send(ada, "DELETE", "photos", { recordId: bobs });
  assert.equal((await send(ada, "DELETE", "bin", { recordId: bobs })).jsonBody.cleanupPending, false);
  assert.deepEqual((await rows()).map((row: any) => row.name ?? row.photoId), ["Nora", third]);

  await send(ada, "DELETE", "photos", { recordId: third });
  await sweep(table, media, Date.now() + 31 * 86_400_000);
  assert.deepEqual(await rows(), []);
});

test("a tag added while its photo or person is removed leaves nothing behind", { timeout: 60_000 }, async (t) => {
  const { table, send, tag, people, person, rows } = await gallery(t);
  /** Runs an action just before the tag is written. */
  const racing = (action: () => Promise<unknown>) => {
    let done = false;
    return new Proxy(table, { get(target, key) {
      if (key !== "submitTransaction") return typeof target[key] === "function" ? target[key].bind(target) : target[key];
      return async (changes: any[]) => {
        if (!done && changes.some(([, entity]) => entity.kind === "face")) { done = true; await action(); }
        return target.submitTransaction(changes);
      };
    } });
  };
  await tag(ada, third, "Nora");
  const late = await tag(bob, bobs, "Nora", face, { store: racing(async () => {
    await send(ada, "DELETE", "photos", { recordId: bobs });
    await send(ada, "DELETE", "bin", { recordId: bobs });
  }) });
  assert.equal(late.status, 404);
  assert.deepEqual((await rows(/^t!/)).map((row: any) => row.photoId), [third]);

  // The person disappears together with the last tag, and the new tag brings the name back.
  const [{ id: tagId }] = (await send(ada, "GET", "face-tags", { recordId: third })).jsonBody.items;
  const revived = await tag(ada, photo, "Nora", face, { store: racing(() => send(ada, "DELETE", "face-tags", { recordId: third, variant: tagId })) });
  assert.equal(revived.status, 201);
  assert.deepEqual(await people(), ["Nora 1"]);
  assert.equal((await rows()).length, 2);

  // The same when an Admin deletes the person at this moment.
  const { id } = await person("Nora");
  const kept = await tag(ada, third, "Nora", face, { store: racing(() => send(ada, "DELETE", "faces", { recordId: id })) });
  assert.equal(kept.status, 201);
  assert.deepEqual(await people(), ["Nora 1"]);
  assert.deepEqual((await rows(/^t!/)).map((row: any) => row.photoId), [third]);
});

test("the cleanup removes leftovers and keeps faces that wait for a name", { timeout: 60_000 }, async (t) => {
  const { table, media, tag, people, tags, rows } = await gallery(t);
  await tag(ada, photo, "Nora");
  const loose = { partitionKey, kind: "face", albumId: "a", photoId: photo, ...face, createdAt: new Date().toISOString() };
  await table.createEntity({ ...loose, rowKey: `t!a!${photo}!orphan`, id: "orphan", personId: "gone", source: "manual", state: "confirmed" });
  // Written by a later version that finds faces automatically.
  await table.createEntity({ ...loose, rowKey: `t!a!${photo}!found`, id: "found", source: "automatic", state: "suggested" });
  await table.createEntity({ partitionKey, rowKey: `${personPrefix("a")}unused`, kind: "person", albumId: "a", id: "unused", name: "Unused" });
  assert.deepEqual(await tags(photo), ["Nora"]);
  await sweep(table, media, Date.now());
  assert.deepEqual(await people(), ["Nora 1", "Unused 0"], "somebody could be adding the first tag right now");
  await sweep(table, media, Date.now() + 2 * 3600_000);
  assert.deepEqual(await people(), ["Nora 1"]);
  assert.deepEqual((await rows(/^t!/)).map((row: any) => row.id === "found" || row.state).sort(), ["confirmed", true]);
});

test("deleting an album deletes its people and tags", { timeout: 60_000 }, async (t) => {
  const { table, media, tag, rows } = await gallery(t);
  await tag(ada, photo, "Nora", face);
  await tag(ada, photo, "Nora", undefined, { albumId: "b" });
  const { etag } = await table.getEntity(partitionKey, albumKey("a"));
  const deleted = await createGalleryApi({ table, media, authenticate: async () => ada })({
    method: "DELETE", params: { albumId: "a" }, headers: new Headers({ "If-Match": etag }), url: "http://localhost/api/albums/a",
  });
  assert.equal(deleted.status, 204);
  assert.deepEqual((await rows()).map((row: any) => row.albumId), ["b", "b"]);
});

/** Tags one photo and returns the person's ID. */
type Tagger = Awaited<ReturnType<typeof gallery>>["tag"];
async function tagged(tag: Tagger, identity: Identity, albumId: string, recordId: string, name: string, area?: Area): Promise<string> {
  const { jsonBody } = await tag(identity, recordId, name, area, { albumId });
  return jsonBody.items.find((item: any) => item.person.name === name).person.id;
}
const names = ({ jsonBody }: any) => jsonBody.person.connected.people.map((item: any) => `${item.name} in ${item.albumTitle} ${item.photoCount}`);

test("Contributors tag, correct and merge in photos of others", { timeout: 60_000 }, async (t) => {
  const { send, tag, people, person, tags } = await gallery(t);
  await tag(ada, photo, "Nora", face);
  assert.equal((await tag(bob, photo, "Norah")).status, 201);
  const [nora, norah] = [await person("Nora"), await person("Norah")];
  assert.equal((await send(bob, "POST", "faces", { recordId: norah.id, variant: "merge", body: { into: nora.id } })).status, 201);
  assert.deepEqual(await people(), ["Nora 1"]);
  const [{ id }] = (await send(bob, "GET", "face-tags", { recordId: photo })).jsonBody.items;
  assert.equal((await send(bob, "PATCH", "face-tags", { recordId: photo, variant: id, body: { name: "Luka" } })).status, 200);
  assert.deepEqual(await tags(photo), ["Luka marked", "Nora"]);
});

test("people of several albums are joined in all three ways, and separated again", { timeout: 60_000 }, async (t) => {
  const { send, tag, rows } = await gallery(t, [["c", ada, "Contributor"], ["d", ada, "Contributor"]]);
  const a = await tagged(tag, ada, "a", photo, "Mum", face);
  const b = await tagged(tag, ada, "b", photo, "Anna");
  await tag(ada, bobs, "Anna", face, { albumId: "b" });
  const c = await tagged(tag, ada, "c", photo, "Anna");
  const d = await tagged(tag, ada, "d", photo, "Anna B");
  const plain = (row: any) => { const { etag, timestamp, ...rest } = row; return rest; };
  const before = (await rows()).map(plain);
  const join = (albumId: string, recordId: string, other: string, personId: string) =>
    send(ada, "POST", "faces", { albumId, recordId, variant: "join", body: { albumId: other, personId } });
  const shared = async () => Object.fromEntries((await rows(/^n!/)).map((row: any) => [row.albumId, row.sharedId]));

  const alone = await send(ada, "GET", "faces", { recordId: a });
  assert.deepEqual([alone.jsonBody.name, alone.jsonBody.connected.name, alone.jsonBody.connected.people.length], ["Mum", "Mum", 1]);

  // Neither, one and both of them are connected already.
  const first = await join("a", a, "b", b);
  assert.equal(first.status, 201);
  assert.deepEqual(names(first), ["Mum in a 1", "Anna in b 2"]);
  assert.deepEqual([first.jsonBody.person.name, first.jsonBody.person.connected.name, first.jsonBody.person.connected.photoCount], ["Mum", "Anna", 3],
    "the name on most photos is the title");
  assert.deepEqual(first.jsonBody.person.connected.face, { albumId: "a", photoId: photo, area: face });
  await join("c", c, "d", d);
  let ids = await shared();
  assert.ok(ids.a && ids.a === ids.b && ids.c && ids.c === ids.d && ids.a !== ids.c);
  assert.deepEqual(names(await join("c", c, "a", a)), ["Anna in c 1", "Mum in a 1", "Anna in b 2", "Anna B in d 1"]);
  assert.equal(new Set(Object.values(await shared())).size, 1);
  assert.equal((await join("d", d, "b", b)).status, 201, "a repeated join changes nothing");

  const separated = await send(ada, "POST", "faces", { albumId: "d", recordId: d, variant: "separate" });
  assert.deepEqual(names(separated), ["Anna B in d 1"]);
  assert.equal((await send(ada, "POST", "faces", { albumId: "d", recordId: d, variant: "separate" })).status, 201);
  assert.equal((await shared()).d, undefined);
  assert.deepEqual(names(await join("d", d, "a", a)), ["Anna B in d 1", "Mum in a 1", "Anna in b 2", "Anna in c 1"], "one has the ID");
  for (const [albumId, recordId] of [["a", a], ["b", b], ["c", c]]) await send(ada, "POST", "faces", { albumId, recordId, variant: "separate" });
  assert.deepEqual((await rows()).map(plain), before, "separating everybody restores what was there");
  assert.equal((await send(ada, "POST", "faces", { recordId: a, variant: "join", body: { albumId: "a", personId: b } })).status, 400);
});

test("a join is refused for two people of one album and without rights in every album", { timeout: 60_000 }, async (t) => {
  const { table, send, tag, rows } = await gallery(t, [["c", bob, "Contributor"], ["c", ada, "Reader"], ["d", bob, "Admin"], ["d", ada, "Admin"]]);
  const a = await tagged(tag, ada, "a", photo, "Nora");
  const second = await tagged(tag, ada, "a", photo, "Norah");
  const b = await tagged(tag, ada, "b", photo, "Nora");
  const c = await tagged(tag, bob, "c", photo, "Nora");
  const d = await tagged(tag, bob, "d", photo, "Nora");
  const join = (identity: Identity, recordId: string, albumId: string, personId: string, own = "a") =>
    send(identity, "POST", "faces", { albumId: own, recordId, variant: "join", body: { albumId, personId } });
  await join(ada, a, "b", b);

  const twice = await join(ada, second, "b", b);
  assert.deepEqual([twice.status, twice.jsonBody.code], [409, "connect_conflict"]);
  assert.match(twice.jsonBody.error, /“Norah” and “Nora”.*“a”.*merge/);

  const before = await rows(/^n!/);
  // Bob cannot open b. An album he cannot open, one that does not exist and a hidden connection look the same.
  const refusals = [await join(bob, a, "b", b), await join(bob, a, "b", crypto.randomUUID()), await join(bob, a, "nowhere", b),
    await join(bob, a, "c", c), await join(bob, c, "a", a, "c")];
  for (const { status, jsonBody } of refusals) assert.deepEqual([status, jsonBody], [403, refusals[0].jsonBody]);
  assert.equal((await join(ada, a, "c", c)).status, 403, "a Reader cannot join");
  assert.equal((await join(carol, a, "b", b)).status, 403);
  assert.equal((await join(ada, a, "d", crypto.randomUUID())).status, 404);
  assert.deepEqual(await rows(/^n!/), before);

  // Merging would connect the people of a and b with the one of d.
  const joined = await join(bob, second, "d", d);
  assert.equal(joined.status, 201);
  const merge = (identity: Identity) => send(identity, "POST", "faces", { recordId: second, variant: "merge", body: { into: a } });
  const refused = await merge(bob);
  assert.equal(refused.status, 403);
  assert.doesNotMatch(JSON.stringify(refused.jsonBody), /album|connect/);
  assert.equal((await merge(ada)).status, 201);
  const page = await send(ada, "GET", "faces", { recordId: a });
  assert.deepEqual(names({ jsonBody: { person: page.jsonBody } }), ["Nora in a 1", "Nora in b 1", "Nora in d 1"]);

  // Losing access to one album hides its people at once.
  await table.deleteEntity(partitionKey, memberKey("b", ada.emails[0]));
  const less = await send(ada, "GET", "faces", { recordId: a });
  assert.deepEqual(names({ jsonBody: { person: less.jsonBody } }), ["Nora in a 1", "Nora in d 1"]);
  assert.doesNotMatch(JSON.stringify(less.jsonBody), /"b"/);
  assert.equal((await send(ada, "POST", "faces", { recordId: a, variant: "separate" })).status, 403);
});

test("a merged person keeps the connection of either", { timeout: 60_000 }, async (t) => {
  const { send, tag } = await gallery(t);
  const a = await tagged(tag, ada, "a", photo, "Nora");
  const second = await tagged(tag, ada, "a", third, "Norah");
  const b = await tagged(tag, ada, "b", photo, "Nora");
  await send(ada, "POST", "faces", { recordId: second, variant: "join", body: { albumId: "b", personId: b } });
  // Bob does not see the other album, and learns nothing about it.
  const merged = await send(bob, "POST", "faces", { recordId: second, variant: "merge", body: { into: a } });
  assert.equal(merged.status, 201);
  const page = await send(ada, "GET", "faces", { recordId: a });
  assert.deepEqual(names({ jsonBody: { person: page.jsonBody } }), ["Nora in a 2", "Nora in b 1"]);
});

test("a member of only one album sees no sign of a connection", { timeout: 60_000 }, async (t) => {
  const { send, tag, person } = await gallery(t, [["c", bob, "Contributor"]]);
  const a = await tagged(tag, ada, "a", photo, "Nora");
  const b = await tagged(tag, ada, "b", photo, "Nora");
  const lone = await tagged(tag, bob, "c", photo, "Nora");
  const answers = async (identity: Identity) => {
    const list = [
      await send(identity, "GET", "faces"), await send(identity, "GET", "faces", { recordId: a }),
      await send(identity, "GET", "face-tags", { recordId: photo }),
    ];
    // Bob's own separation of a person whose connection he does not see does nothing.
    if (identity === bob) list.push(await send(bob, "POST", "faces", { recordId: a, variant: "separate" }));
    return list.map(({ status, jsonBody }) => ({ status, jsonBody: { ...jsonBody, album: undefined } }));
  };
  const before = [await answers(bob), await answers(carol)];
  const joined = await send(ada, "POST", "faces", { recordId: a, variant: "join", body: { albumId: "b", personId: b } });
  assert.equal(joined.status, 201);
  assert.deepEqual([await answers(bob), await answers(carol)], before);
  assert.equal((await send(ada, "GET", "faces", { recordId: a })).jsonBody.connected.people.length, 2, "Bob did not separate them");
  assert.equal((await person("Nora")).sharedId, undefined);
  // A join that must fail is not offered.
  assert.deepEqual((await send(bob, "GET", "people", { query: `?person=${a}` })).jsonBody, { items: [] });
  assert.deepEqual((await send(bob, "GET", "people", { albumId: "c", query: `?person=${lone}` })).jsonBody, { items: [] });
});

test("tagging with somebody of another album tags and joins in one go", { timeout: 60_000 }, async (t) => {
  const { send, tag, tags, rows } = await gallery(t);
  const b = await tagged(tag, ada, "b", photo, "Igor", face);
  const offers = await send(ada, "GET", "people");
  assert.deepEqual(offers.jsonBody.items, [{ albumId: "b", personId: b, name: "Igor", albums: ["b"], face: { photoId: photo, area: face } }]);
  assert.equal((await send(carol, "GET", "people")).status, 403);

  // Typing the same name does not join.
  await tag(ada, photo, "Igor");
  assert.equal((await rows(/^n!/)).filter((row: any) => row.sharedId).length, 0);
  assert.equal((await send(ada, "GET", "people")).jsonBody.items.length, 1, "an unconnected namesake can still be joined");
  const join = { albumId: "b", personId: b };
  const body = { name: "Igor", requestId: crypto.randomUUID(), join };
  assert.equal((await send(bob, "POST", "face-tags", { recordId: third, body })).status, 403);
  assert.equal((await send(ada, "POST", "face-tags", { recordId: third, body })).status, 201);
  const found = await rows(/^n!/);
  assert.ok(found.length === 2 && found[0].sharedId && found[0].sharedId === found[1].sharedId);
  assert.deepEqual((await send(ada, "GET", "people")).jsonBody.items, []);

  // Whoever is connected already is meant, no matter what they are called here.
  await send(ada, "POST", "face-tags", { recordId: bobs, body: { ...body, name: "Uncle", requestId: crypto.randomUUID() } });
  assert.deepEqual(await tags(bobs), ["Igor"]);

  // Correcting a tag can join, too, also with a person who is new in the album.
  const eva = await tagged(tag, ada, "b", photo, "Eva");
  const [{ id }] = (await send(ada, "GET", "face-tags", { recordId: bobs })).jsonBody.items;
  await send(ada, "PATCH", "face-tags", { recordId: bobs, variant: id, body: { name: "Eva", join: { albumId: "b", personId: eva } } });
  assert.deepEqual(await tags(bobs), ["Eva"]);
  const evas = (await rows(/^n!/)).filter((row: any) => row.name === "Eva");
  assert.ok(evas.length === 2 && evas[0].sharedId && evas[0].sharedId === evas[1].sharedId);
});

test("several photos are corrected at once and say what was skipped", { timeout: 60_000 }, async (t) => {
  const { send, tag, tags, people } = await gallery(t);
  const nora = await tagged(tag, ada, "a", photo, "Nora", face);
  await tag(ada, bobs, "Nora", face);
  const luka = await tagged(tag, ada, "a", third, "Luka");
  const correct = (body: unknown, identity = bob) => send(identity, "POST", "faces", { recordId: nora, variant: "correct", body });
  assert.equal((await correct({ photoIds: [photo] }, carol)).status, 403);
  assert.equal((await correct({ photoIds: [] })).status, 400);
  assert.equal((await correct({ photoIds: [photo], to: { name: "nora" } })).status, 400);

  const changed = await correct({ photoIds: [photo, third, "missing"], to: { name: "Luka" } });
  assert.deepEqual([changed.status, changed.jsonBody.items], [201, [{ photoId: photo, status: "changed" },
    { photoId: third, status: "skipped", reason: "untagged" }, { photoId: "missing", status: "skipped", reason: "gone" }]]);
  assert.deepEqual(await tags(photo), ["Luka marked"], "the marked face stays");
  assert.deepEqual(await people(), ["Luka 2", "Nora 1"]);

  assert.deepEqual((await correct({ photoIds: [bobs] })).jsonBody.items, [{ photoId: bobs, status: "changed" }]);
  assert.deepEqual(await people(), ["Luka 2"], "nobody is left as Nora");
  assert.equal((await correct({ photoIds: [bobs] })).status, 404);
  const fresh = await send(ada, "POST", "faces", { recordId: luka, variant: "correct", body: { photoIds: [photo, third], to: { name: "Mira" } } });
  assert.equal(fresh.status, 201);
  assert.deepEqual(await people(), ["Mira 2"]);
});

test("devices compare only people of albums whose every connection the caller may change", { timeout: 60_000 }, async (t) => {
  const { send, tag } = await gallery(t, [["c", ada, "Contributor"], ["c", bob, "Reader"], ["d", ada, "Reader"], ["d", bob, "Admin"]]);
  const a = await tagged(tag, ada, "a", photo, "Mum", face);
  const b = await tagged(tag, ada, "b", photo, "Anna");
  const c = await tagged(tag, ada, "c", photo, "Nora");
  await tagged(tag, bob, "d", photo, "Secret");
  const list = async (identity: Identity) => {
    const { status, jsonBody } = await send(identity, "GET", "people", { albumId: "" });
    assert.equal(status, 200);
    return jsonBody;
  };
  const summary = (items: any[]) => items.map(({ albumIds, people }) => [albumIds.join(), ...people.map((item: any) => item.name)]).sort();
  const { items, different } = await list(ada);
  assert.deepEqual(items.find(({ albumIds }: any) => albumIds[0] === "a"), { albumIds: ["a"], people: [
    { albumId: "a", albumTitle: "a", id: a, name: "Mum", photoCount: 1, face: { photoId: photo, area: face } }] });
  assert.deepEqual([summary(items), different], [[["a", "Mum"], ["b", "Anna"], ["c", "Nora"]], []]);
  assert.deepEqual(summary((await list(bob)).items), [["a", "Mum"], ["d", "Secret"]], "not the albums he only reads");
  assert.deepEqual(await list(carol), { items: [], different: [] });

  // Bob learns nothing from the connection with an album he cannot open, except that he gets no suggestion.
  await send(ada, "POST", "faces", { recordId: a, variant: "join", body: { albumId: "b", personId: b } });
  assert.deepEqual(summary((await list(ada)).items), [["a,b", "Mum", "Anna"], ["c", "Nora"]]);
  assert.deepEqual(summary((await list(bob)).items), [["d", "Secret"]]);
  assert.doesNotMatch(JSON.stringify(await list(ada)), /sharedId/);

  // The answer holds for everybody who is connected to one of the two.
  const refuse = (identity: Identity, albumId: string, recordId: string, body: unknown) =>
    send(identity, "POST", "faces", { albumId, recordId, variant: "different", body });
  assert.equal((await refuse(ada, "b", b, { albumId: "c", personId: c })).status, 204);
  assert.equal((await refuse(ada, "c", c, { albumId: "a", personId: a })).status, 204);
  const answered = await list(ada);
  assert.deepEqual(answered.different, [[0, 1]]);
  assert.deepEqual((await list(bob)).different, []);
  for (const [identity, albumId, recordId, body, status] of [
    [bob, "a", a, { albumId: "c", personId: c }, 403], [bob, "a", a, { albumId: "nowhere", personId: c }, 403],
    [carol, "a", a, { albumId: "c", personId: c }, 403], [ada, "a", a, { albumId: "a", personId: b }, 400],
    [ada, "a", a, null, 400], [ada, "a", crypto.randomUUID(), { albumId: "c", personId: c }, 404],
  ] as const) assert.equal((await refuse(identity, albumId, recordId, body)).status, status);

  // It does not keep anybody from connecting them by hand.
  assert.equal((await send(ada, "POST", "faces", { recordId: a, variant: "join", body: { albumId: "c", personId: c } })).status, 201);
  assert.deepEqual((await list(ada)).different, []);
});

test("“not the same person” ends with either person and moves along with a merge", { timeout: 60_000 }, async (t) => {
  const { table, media, send, tag, rows } = await gallery(t, [["c", ada, "Admin"]]);
  const a = await tagged(tag, ada, "a", photo, "Nora");
  const target = await tagged(tag, ada, "a", third, "Norah");
  const b = await tagged(tag, ada, "b", photo, "Nora");
  const c = await tagged(tag, ada, "c", photo, "Nora");
  const refuse = (recordId: string, albumId: string, personId: string) =>
    send(ada, "POST", "faces", { recordId, variant: "different", body: { albumId, personId } });
  const answers = async () => (await rows(/^x!/)).map((row: any) => [row.personA, row.personB].sort());
  const pair = (...ids: string[]) => ids.sort();
  await Promise.all([refuse(a, "b", b), refuse(a, "c", c), refuse(a, "b", b)]);
  assert.equal((await answers()).length, 2);

  await send(ada, "POST", "faces", { recordId: a, variant: "merge", body: { into: target } });
  const { items, different } = (await send(ada, "GET", "people", { albumId: "" })).jsonBody;
  assert.deepEqual([items.length, different.length], [3, 2], "found through the merged person");
  await sweep(table, media, Date.now() + 2 * 3600_000);
  assert.deepEqual(new Set((await answers()).map(String)), new Set([pair(target, b), pair(target, c)].map(String)));

  assert.equal((await send(ada, "DELETE", "faces", { albumId: "c", recordId: c })).status, 200);
  assert.deepEqual(await answers(), [pair(target, b)]);
  // Without the last tag, the person is gone as well.
  const [{ id }] = (await send(ada, "GET", "face-tags", { albumId: "b", recordId: photo })).jsonBody.items;
  await send(ada, "DELETE", "face-tags", { albumId: "b", recordId: photo, variant: id });
  assert.deepEqual(await answers(), []);

  await refuse(target, "b", await tagged(tag, ada, "b", photo, "Nora"));
  const { etag } = await table.getEntity(partitionKey, albumKey("a"));
  await createGalleryApi({ table, media, authenticate: async () => ada })({
    method: "DELETE", params: { albumId: "a" }, headers: new Headers({ "If-Match": etag }), url: "http://localhost/api/albums/a",
  });
  assert.deepEqual(await answers(), []);
});

test("separated people are not suggested again", { timeout: 60_000 }, async (t) => {
  const { send, tag } = await gallery(t, [["c", ada, "Admin"]]);
  const a = await tagged(tag, ada, "a", photo, "Nora");
  for (const albumId of ["b", "c"]) {
    await send(ada, "POST", "faces", { recordId: a, variant: "join", body: { albumId, personId: await tagged(tag, ada, albumId, photo, "Nora") } });
  }
  await send(ada, "POST", "faces", { recordId: a, variant: "separate" });
  const { items, different } = (await send(ada, "GET", "people", { albumId: "" })).jsonBody;
  assert.deepEqual([items.map(({ albumIds }: any) => albumIds.join()).sort(), different], [["a", "b,c"], [[0, 1]]]);
});