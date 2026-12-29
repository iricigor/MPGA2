import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { TableClient } = require("@azure/data-tables");
const { createGalleryApi, partitionKey, albumKey, memberKey, photoKey, faceTagPrefix, personPrefix } = require("./gallery");
const { addToAlbum, removeFromAlbum } = require("./photos");

test("cover framing is additive, permission checked, transactional and independent of the upload marker", { timeout: 60_000 }, async (t) => {
  const connection = await azurite(t, "table");
  const table = TableClient.fromConnectionString(connection, "Framing", { allowInsecureConnection: true, retryOptions: { maxRetries: 0 } });
  await table.createTable();
  const identities = ["Admin", "Contributor", "Reader", "Outsider"].map((role) =>
    ({ subject: role, name: role, emails: [`${role.toLowerCase()}@example.com`] }));
  const [admin, contributor, reader, outsider] = identities;
  for (const identity of identities.slice(0, 3)) {
    await table.createEntity({ partitionKey, rowKey: memberKey("a", identity.emails[0]), kind: "membership",
      id: identity.subject, albumId: "a", subject: identity.subject, email: identity.emails[0], role: identity.subject });
  }
  const first = "000000000000000000001-00000000-0000-0000-0000-000000000001";
  const second = "000000000000000000002-00000000-0000-0000-0000-000000000002";
  await table.createEntity({ partitionKey, rowKey: albumKey("a"), id: "a", kind: "album", title: "Test", photoCount: 2,
    coverPhotoId: first, coverPosition: "upload-order", revision: 0 });
  for (const id of [first, second]) {
    await table.createEntity({ partitionKey, rowKey: photoKey("a", id), kind: "photo", albumId: "a", id,
      state: "ready", blobPrefix: `a/${id}`, uprightWidth: 800, uprightHeight: 600 });
  }
  const send = (identity: typeof admin, method: string, resource = "cover-framing", body?: unknown, etag?: string) =>
    createGalleryApi({ table, authenticate: async () => identity })({
      method, params: { albumId: "a", resource }, url: `http://localhost/api/albums/a/${resource}`,
      headers: new Headers(etag ? { "If-Match": etag } : {}), text: async () => JSON.stringify(body),
    }, { error: () => {} });
  const snapshot = async () => {
    const result = await send(admin, "GET");
    assert.equal(result.status, 200, JSON.stringify(result.jsonBody));
    return result.jsonBody;
  };
  const input = (base: Awaited<ReturnType<typeof snapshot>>, focus: unknown = { x: 0.2, y: 0.1 }) =>
    ({ photoId: base.photoId, editVersion: base.editVersion, focus,
      ...(focus === null && { automatic: { x: base.automatic.x, y: base.automatic.y } }) });
  const base = await snapshot();
  assert.deepEqual(base.framing, { x: 0.5, y: 0.5, mode: "automatic" });
  assert.equal((await send(reader, "GET")).status, 403);
  assert.equal((await send(outsider, "GET")).status, 403);
  assert.equal((await send(reader, "PUT", "cover-framing", input(base), base.etag)).status, 403);
  assert.equal((await send(admin, "PUT", "cover-framing", input(base))).status, 428);
  for (const focus of [{ x: -1.1, y: 0 }, { x: 0, y: 2.1 }, { x: "0", y: 0 }, { x: 0 }, [0, 0], {}, { x: 0, y: 0, z: 0 },
    ...[0, 0.24, 3.01, "2", null].map((zoom) => ({ x: 0, y: 0, zoom }))]) {
    assert.equal((await send(admin, "PUT", "cover-framing", input(base, focus), base.etag)).status, 400);
  }
  const saved = await send(contributor, "PUT", "cover-framing", input(base), base.etag);
  assert.equal(saved.status, 200, JSON.stringify(saved.jsonBody));
  assert.deepEqual(saved.jsonBody.coverFraming, { x: 0.2, y: 0.1, mode: "manual" });
  assert.equal((await table.getEntity(partitionKey, albumKey("a"))).coverPosition, "upload-order");
  assert.deepEqual((await send(reader, "GET", "")).jsonBody.coverFraming, saved.jsonBody.coverFraming);
  assert.equal((await send(admin, "PUT", "cover-framing", input(base), base.etag)).status, 412);
  const fresh = await snapshot();
  assert.equal((await send(admin, "PUT", "cover-framing", { ...input(fresh), photoId: second }, fresh.etag)).status, 412);
  assert.equal((await send(admin, "PUT", "cover-framing", { ...input(fresh), editVersion: 1 }, fresh.etag)).status, 412);
  const outcomes = await Promise.all([0.3, 0.7].map((x) =>
    send(admin, "PUT", "cover-framing", input(fresh, { x, y: 0.8 }), fresh.etag)));
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), [200, 412]);
  for (const zoom of [0.25, 1, 3]) {
    const current = await snapshot();
    const focus = { x: -1, y: 2, zoom };
    const result = await send(admin, "PUT", "cover-framing", input(current, focus), current.etag);
    assert.equal(result.status, 200);
    assert.deepEqual(result.jsonBody.coverFraming, { ...focus, mode: "manual" });
    assert.deepEqual((await snapshot()).framing, result.jsonBody.coverFraming);
  }
  // Choosing another cover does not carry a manual position to it.
  assert.equal((await send(contributor, "PUT", "cover", { photoId: second })).status, 200);
  assert.deepEqual((await snapshot()).framing, base.framing);
  assert.equal((await send(admin, "PUT", "cover-framing", input(fresh), fresh.etag)).status, 412);

  // Confirmed, visible face boxes give a group hint. No recognition results or identities are returned.
  const personId = crypto.randomUUID();
  await table.createEntity({ partitionKey, rowKey: personPrefix("a") + personId, kind: "person", id: personId, albumId: "a", name: "Private name" });
  for (const [at, area] of [{ x: 0.1, y: 0.1, width: 0.1, height: 0.1 }, { x: 0.5, y: 0.2, width: 0.1, height: 0.1 }].entries()) {
    const id = crypto.randomUUID();
    await table.createEntity({ partitionKey, rowKey: faceTagPrefix("a", second) + id, kind: "face-tag", id,
      personId, albumId: "a", photoId: second, state: "confirmed", createdAt: `${at}`, ...area });
  }
  const tagged = await snapshot();
  assert.ok(Math.abs(tagged.automatic.x - 0.35) < 0.00001);
  assert.ok(Math.abs(tagged.automatic.y - 0.2) < 0.00001);
  assert.equal(JSON.stringify(tagged).includes("Private name"), false);
  assert.deepEqual(tagged.framing, base.framing, "tagging alone never moves a previously painted cover");
  const reset = await send(admin, "PUT", "cover-framing", input(tagged, null), tagged.etag);
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.jsonBody.coverFraming, tagged.automatic);
  assert.deepEqual((await snapshot()).framing, tagged.automatic, "automatic snapshot survives reload");
  const beforeTagChange = await snapshot();
  const newTag = crypto.randomUUID();
  await table.createEntity({ partitionKey, rowKey: faceTagPrefix("a", second) + newTag, kind: "face-tag", id: newTag,
    personId, albumId: "a", photoId: second, state: "confirmed", createdAt: "3", x: 0.8, y: 0.8, width: 0.1, height: 0.1 });
  assert.equal((await send(admin, "PUT", "cover-framing", input(beforeTagChange, null), beforeTagChange.etag)).status, 412,
    "Reset cannot silently save a different automatic crop than the preview");

  const removed = await table.getEntity(partitionKey, albumKey("a"));
  await removeFromAlbum(table, removed, [second]);
  assert.equal(removed.coverFraming, "");
  const empty = { coverPhotoId: "", photoCount: 0, coverFraming: "old" };
  addToAlbum(empty, first);
  assert.equal(empty.coverFraming, "");
});
