import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createRequire } from "node:module";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { TableClient } = require("@azure/data-tables");
const { createGalleryApi, partitionKey, albumKey, memberKey, photoKey } = require("./gallery");
const { sweep } = require("./photos");
const { createPeople } = require("./uploaders");

const ada = { subject: "user_ada", name: "Ada", emails: ["ada@example.com"] };
const bob = { subject: "user_bob", name: "Bob", emails: ["bob@example.com"] };
const carol = { subject: "user_carol", name: "Carol", emails: ["carol@example.com"] };
/** Uses the gallery, but only an album of their own. */
const outsider = { subject: "user_outsider", name: "Outsider", emails: ["outsider@example.com"] };
type Identity = typeof ada;
const photoIds = [1, 2, 3].map((index) => `${String(index).padStart(12, "0")}000000000-${crypto.randomUUID()}`);
const [photo, other, untouched] = photoIds;

async function gallery(t: TestContext) {
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "Gallery", { allowInsecureConnection: true });
  await table.createTable();
  const media = { remove: async (_prefix: string) => {} };
  const members: [string, Identity, string][] = [["a", ada, "Admin"], ["a", bob, "Contributor"], ["a", carol, "Reader"], ["b", outsider, "Admin"]];
  for (const id of ["a", "b"]) {
    await table.createEntity({ partitionKey, rowKey: albumKey(id), id, kind: "album", title: id, photoCount: id === "a" ? 3 : 0, coverPhotoId: "", revision: 0 });
  }
  for (const [albumId, { subject, name, emails: [email] }, role] of members) {
    await table.createEntity({ partitionKey, rowKey: memberKey(albumId, email), kind: "membership", id: `${albumId}-${name}`, albumId, subject, name, email, role });
  }
  for (const id of photoIds) {
    await table.createEntity({ partitionKey, rowKey: photoKey("a", id), albumId: "a", id, kind: "photo", state: "ready",
      name: "photo.jpg", blobPrefix: `a/${id}/x`, uploadedBy: ada.subject, uploaderName: "Ada" });
  }
  type Options = { recordId?: string; variant?: string; body?: unknown; query?: string; store?: unknown };
  const send = async (identity: Identity, method: string, resource: string, { recordId, variant, body, query = "", store = table }: Options = {}) =>
    createGalleryApi({ table: store, media, authenticate: async () => identity })({
      method, params: { albumId: "a", resource, recordId, variant }, headers: new Headers(),
      url: `http://localhost/api/albums/a/${resource}${query}`, text: async () => JSON.stringify(body),
    });
  const react = (identity: Identity, reaction: string, recordId = photo) => send(identity, "PUT", "reactions", { recordId, body: { reaction } });
  const comment = (identity: Identity, text: unknown, recordId = photo, requestId: unknown = crypto.randomUUID()) =>
    send(identity, "POST", "comments", { recordId, body: { text, requestId } });
  const comments = async (identity: Identity, recordId = photo, query = "") =>
    (await send(identity, "GET", "comments", { recordId, query })).jsonBody;
  const responseRows = async () => {
    const rows = [];
    for await (const row of table.listEntities()) if (/^[rc]!/.test(row.rowKey)) rows.push(row);
    return rows;
  };
  const etags = async () => [(await table.getEntity(partitionKey, albumKey("a"))).etag, (await table.getEntity(partitionKey, photoKey("a", photo))).etag];
  return { table, media, send, react, comment, comments, responseRows, etags };
}

test("every member has one reaction per photo, and members see who reacted", { timeout: 60_000 }, async (t) => {
  const { send, react, etags } = await gallery(t);
  const before = await etags();
  const album = (await send(carol, "GET", "photos")).jsonBody;
  assert.equal(album.items[0].reactionCount, 0);

  // At the same moment, by an Admin, a Contributor and a Reader.
  for (const { status } of await Promise.all([react(ada, "❤️"), react(bob, "❤️"), react(carol, "🎉")])) assert.equal(status, 200);
  const seen = (await send(bob, "GET", "reactions", { recordId: photo })).jsonBody;
  assert.equal(seen.mine, "❤️");
  assert.deepEqual(seen.items.map((item: any) => `${item.reaction} ${item.person.name} ${item.person.isSelf}`).sort(),
    ["❤️ Ada false", "❤️ Bob true", "🎉 Carol false"]);
  assert.doesNotMatch(JSON.stringify(seen), /user_|@/, "account IDs and email addresses stay private");

  const replaced = (await react(carol, "❤️")).jsonBody;
  assert.equal(replaced.mine, "❤️");
  assert.deepEqual(replaced.items.map((item: any) => item.reaction), ["❤️", "❤️", "❤️"]);
  await react(ada, "😂", other);
  const removed = await send(carol, "DELETE", "reactions", { recordId: photo });
  assert.equal(removed.jsonBody.mine, null);
  assert.equal(removed.jsonBody.items.length, 2);
  assert.equal((await send(carol, "DELETE", "reactions", { recordId: photo })).status, 200, "a repeated request changes nothing");

  const listed = (await send(carol, "GET", "photos")).jsonBody.items;
  assert.deepEqual(listed.map((item: any) => [item.id, item.reactionCount, item.commentCount]), [[photo, 2, 0], [other, 1, 0], [untouched, 0, 0]]);
  assert.equal((await send(carol, "GET", "photos", { recordId: photo })).jsonBody.reactionCount, 2);
  assert.deepEqual(await etags(), before, "responding must not make other people's edits fail");

  for (const body of [{ reaction: "💩" }, { reaction: "" }, {}, { reaction: "❤️", extra: 1 }]) {
    assert.equal((await send(ada, "PUT", "reactions", { recordId: photo, body })).status, 400);
  }
  assert.equal((await react(ada, "❤️", "missing")).status, 404);
});

test("comments are listed oldest first, and only their authors edit them", { timeout: 60_000 }, async (t) => {
  const { table, send, comment, comments, etags } = await gallery(t);
  const before = await etags();
  const requestId = crypto.randomUUID();
  const first = await comment(carol, "  <b>Nice</b>\r\nview  ", photo, requestId);
  assert.equal(first.status, 201);
  assert.equal(first.jsonBody.text, "<b>Nice</b>\nview", "the text is kept as it was written");
  assert.deepEqual([first.jsonBody.author.name, first.jsonBody.author.isSelf, first.jsonBody.canEdit, first.jsonBody.canDelete], ["Carol", true, true, true]);
  assert.equal((await comment(carol, "Nice", photo, requestId)).jsonBody.id, first.jsonBody.id, "a repeated request does not post twice");

  await Promise.all([comment(ada, "Second"), comment(bob, "Third")]);
  const all = await comments(ada);
  assert.equal(all.items.length, 3);
  assert.equal(all.items[0].id, first.jsonBody.id);
  assert.deepEqual(all.items.map((item: any) => item.createdAt), all.items.map((item: any) => item.createdAt).sort());
  assert.doesNotMatch(JSON.stringify(all), /user_|@/);
  const paged = await comments(ada, photo, "?limit=2");
  const rest = await comments(ada, photo, `?limit=2&cursor=${paged.cursor}`);
  assert.deepEqual([...paged.items, ...rest.items], all.items);
  assert.equal(rest.cursor, null);
  assert.equal((await send(ada, "GET", "comments", { recordId: other, query: `?cursor=${paged.cursor}` })).status, 400);

  const edit = (identity: Identity, variant: string, text: unknown) => send(identity, "PATCH", "comments", { recordId: photo, variant, body: { text } });
  for (const identity of [ada, bob]) assert.equal((await edit(identity, first.jsonBody.id, "Changed")).status, 403);
  assert.equal((await edit(carol, first.jsonBody.id, first.jsonBody.text)).jsonBody.editedAt, "", "saving the same text is no edit");
  const edited = (await edit(carol, first.jsonBody.id, "Lovely view")).jsonBody;
  assert.equal(edited.text, "Lovely view");
  assert.ok(edited.editedAt);
  assert.equal((await comments(bob)).items[0].editedAt, edited.editedAt);

  for (const text of ["", " \n ", "x".repeat(1001), 5, undefined]) {
    assert.equal((await comment(ada, text)).status, 400);
    assert.equal((await edit(carol, first.jsonBody.id, text)).status, 400);
  }
  assert.equal((await comment(ada, "x", photo, "not-a-uuid")).status, 400);

  const [, second, third] = all.items.map((item: any) => item.author.name === "Bob" ? { ...item, bob: true } : item);
  const bobs = second.bob ? second : third;
  const adas = second.bob ? third : second;
  const remove = (identity: Identity, variant: string) => send(identity, "DELETE", "comments", { recordId: photo, variant });
  assert.equal((await remove(bob, adas.id)).status, 403);
  assert.equal((await remove(carol, bobs.id)).status, 403);
  assert.equal((await remove(ada, bobs.id)).status, 204, "an Admin may delete any comment");
  assert.equal((await remove(ada, bobs.id)).status, 204, "a repeated request changes nothing");
  assert.equal((await edit(bob, bobs.id, "Again")).status, 404);
  assert.equal((await send(ada, "GET", "photos", { recordId: photo })).jsonBody.commentCount, 2);
  assert.deepEqual(await etags(), before, "responding must not make other people's edits fail");

  // Carol leaves: her words and her name stay.
  await table.deleteEntity(partitionKey, memberKey("a", carol.emails[0]));
  const left = (await comments(ada)).items[0];
  assert.deepEqual([left.author.name, left.author.imageUrl, left.text, left.canEdit, left.canDelete], ["Carol", "", "Lovely view", false, true]);
  assert.equal((await edit(carol, first.jsonBody.id, "Still me")).status, 403);
  assert.equal((await remove(carol, first.jsonBody.id)).status, 403);
});

test("people outside the album cannot read, count or add responses", { timeout: 60_000 }, async (t) => {
  const { table, send, react, comment, responseRows } = await gallery(t);
  await react(ada, "❤️");
  const { id } = (await comment(ada, "Hello")).jsonBody;
  const rows = await responseRows();
  for (const [method, resource, options] of [
    ["GET", "reactions", {}], ["PUT", "reactions", { body: { reaction: "❤️" } }], ["DELETE", "reactions", {}],
    ["GET", "comments", {}], ["POST", "comments", { body: { text: "Hi", requestId: crypto.randomUUID() } }],
    ["PATCH", "comments", { variant: id, body: { text: "Hi" } }], ["DELETE", "comments", { variant: id }],
  ] as const) {
    const answer = await send(outsider, method, resource, { recordId: photo, ...options });
    assert.equal(answer.status, 403, `${method} ${resource}`);
    assert.deepEqual(Object.keys(answer.jsonBody).filter((key) => answer.jsonBody[key] !== undefined), ["error"]);
  }
  assert.deepEqual(await responseRows(), rows);
  const album = await createGalleryApi({ table, authenticate: async () => outsider })({
    method: "GET", params: { albumId: "a" }, headers: new Headers(), url: "http://localhost/api/albums/a",
  });
  assert.deepEqual(album.jsonBody, { id: "a", title: "a", role: null });
});

test("responses follow their photo into the recycle bin and end with it", { timeout: 60_000 }, async (t) => {
  const { table, media, send, react, comment, comments, responseRows } = await gallery(t);
  const fill = async (id: string) => {
    await react(carol, "👏", id);
    await comment(bob, "Kept", id);
  };
  await fill(photo);
  await fill(other);
  const { id: commentId } = (await comments(bob)).items[0];
  const bin = () => send(ada, "DELETE", "photos", { recordId: photo });
  const purge = () => send(ada, "DELETE", "bin", { recordId: photo });

  await bin();
  for (const [method, resource, options] of [
    ["GET", "reactions", {}], ["PUT", "reactions", { body: { reaction: "❤️" } }], ["DELETE", "reactions", {}],
    ["GET", "comments", {}], ["POST", "comments", { body: { text: "Hi", requestId: crypto.randomUUID() } }],
    ["PATCH", "comments", { variant: commentId, body: { text: "Hi" } }], ["DELETE", "comments", { variant: commentId }],
  ] as const) assert.equal((await send(bob, method, resource, { recordId: photo, ...options })).status, 404, `${method} ${resource}`);
  const restored = (await send(ada, "POST", "bin", { recordId: photo, variant: "restore" })).jsonBody.photo;
  assert.deepEqual([restored.reactionCount, restored.commentCount], [1, 1]);
  assert.equal((await comments(carol)).items[0].text, "Kept");

  // The storage fails halfway: the hourly cleanup finishes the job.
  await bin();
  const remove = table.deleteEntity.bind(table);
  table.deleteEntity = async (partition: string, rowKey: string, options: unknown) => {
    if (rowKey.startsWith("c!")) throw new Error("Storage offline");
    return remove(partition, rowKey, options);
  };
  assert.equal((await purge()).jsonBody.cleanupPending, true);
  table.deleteEntity = remove;
  await sweep(table, media, Date.now() + 2 * 3600_000);
  assert.deepEqual((await responseRows()).map((row: any) => row.photoId), [other, other], "other photos keep theirs");
  assert.equal((await table.getEntity(partitionKey, photoKey("a", photo))).state, "deleted");

  // Expiry after 30 days uses the same cleanup.
  await send(ada, "DELETE", "photos", { recordId: other });
  await sweep(table, media, Date.now() + 31 * 86_400_000);
  assert.deepEqual(await responseRows(), []);
});

test("a response sent while its photo is permanently deleted leaves nothing behind", { timeout: 60_000 }, async (t) => {
  const { table, send, responseRows } = await gallery(t);
  const racing = (method: "upsertEntity" | "createEntity", recordId: string) => new Proxy(table, {
    get(target, key) {
      if (key !== method) return typeof target[key] === "function" ? target[key].bind(target) : target[key];
      return async (...args: unknown[]) => {
        await send(ada, "DELETE", "photos", { recordId });
        await send(ada, "DELETE", "bin", { recordId });
        return target[method](...args);
      };
    },
  });
  const reaction = await send(bob, "PUT", "reactions", { recordId: photo, body: { reaction: "❤️" }, store: racing("upsertEntity", photo) });
  assert.equal(reaction.status, 404);
  const comment = await send(bob, "POST", "comments",
    { recordId: other, body: { text: "Too late", requestId: crypto.randomUUID() }, store: racing("createEntity", other) });
  assert.equal(comment.status, 404);
  assert.deepEqual(await responseRows(), []);
});

test("deleting an album deletes its reactions and comments", { timeout: 60_000 }, async (t) => {
  const { table, media, react, comment, responseRows } = await gallery(t);
  await react(bob, "😮");
  await comment(carol, "Soon gone", other);
  const { etag } = await table.getEntity(partitionKey, albumKey("a"));
  const deleted = await createGalleryApi({ table, media, authenticate: async () => ada })({
    method: "DELETE", params: { albumId: "a" }, headers: new Headers({ "If-Match": etag }), url: "http://localhost/api/albums/a",
  });
  assert.equal(deleted.status, 204);
  assert.deepEqual(await responseRows(), []);
});

test("many people are looked up in groups that the account service accepts", async () => {
  const sizes: number[] = [];
  const people = createPeople({ users: { getUserList: async ({ userId, limit }: { userId: string[]; limit: number }) => {
    sizes.push(limit);
    return { data: userId.map((id) => ({ id, firstName: id, lastName: "", hasImage: false })) };
  } } });
  const found = await people(Array.from({ length: 150 }, (_, index) => `user_${index}`));
  assert.deepEqual(sizes, [100, 50]);
  assert.equal(found.get("user_149").name, "user_149");
});
