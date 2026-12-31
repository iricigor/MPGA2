import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { TableClient } = require("@azure/data-tables");
const { createGalleryApi, partitionKey, albumKey, memberKey, photoPrefix } = require("./gallery");
const { configuration, createAuthentication } = require("./gallery-runtime");
const ada = { subject: "user_ada", name: "Ada", emails: ["ada@example.com"] };
const bob = { subject: "user_bob", name: "Bob", emails: ["bob@example.com"] };
const carol = { subject: "user_carol", name: "Carol", emails: ["carol@example.com"] };
const outsider = { subject: "user_outsider", name: "Outsider", emails: ["outsider@example.com"] };
// Generated red/blue halves, 90-degree container rotation, EXIF 6 and fictional tags.
const heic = readFileSync(new URL("./synthetic.heic", import.meta.url));

async function checkAlbumAliases(connection: string) {
  const table = TableClient.fromConnectionString(connection, "Mpga2AliasTest", { allowInsecureConnection: true });
  await table.createTable();
  for (const [id, identity] of [["legacy", ada], ["other", bob]] as const) {
    await table.submitTransaction([
      ["create", { partitionKey, rowKey: albumKey(id), kind: "album", id, title: id, description: "", location: "",
        date: "", photoCount: 0, coverPhotoId: "", revision: 0 }],
      ["create", { partitionKey, rowKey: memberKey(id, identity.emails[0]), kind: "membership",
        albumId: id, id: `member-${id}`, email: identity.emails[0], subject: identity.subject, role: "Admin" }],
    ]);
  }
  function call(method: string, params = {}, aliasRandom = () => 0, identity = ada, etag?: string) {
    return createGalleryApi({ table, authenticate: async () => identity, aliasRandom })({
      method, params, url: "http://localhost/api/albums", text: async () => '{"title":"New title"}',
      headers: new Headers(etag ? { "If-Match": etag } : {}),
    }, { error: (...args: unknown[]) => assert.fail(JSON.stringify(args)) });
  }
  const legacy = { albumId: "legacy" };
  const existing = await Promise.all([call("GET", legacy), call("GET", legacy, () => 1)]);
  const alias = existing[0].jsonBody.alias;
  assert.ok(alias === "2222" || alias === "3333");
  assert.deepEqual(existing.map((result) => [result.status, result.jsonBody.alias]), [[200, alias], [200, alias]]);
  const count = (await table.getEntity(partitionKey, "alias-count!4")).count;
  assert.equal(count, "1", "concurrent backfill must not leave an extra reservation");

  const lookup = { alias };
  const denied = await call("GET", lookup, undefined, bob);
  assert.equal(denied.status, 403);
  assert.equal(denied.jsonBody.id, undefined);
  assert.equal((await call("GET", lookup, undefined, outsider)).jsonBody.code, "no_membership");
  assert.equal((await call("GET", { alias: "k0m4" })).status, 404);
  assert.deepEqual((await call("GET", lookup)).jsonBody, { id: "legacy" });

  const renamed = await call("PATCH", legacy, undefined, ada, existing[0].jsonBody.etag);
  assert.equal(renamed.jsonBody.title, "New title");
  assert.equal(renamed.jsonBody.alias, alias);
  assert.equal((await call("DELETE", legacy, undefined, ada, renamed.jsonBody.etag)).status, 204);
  assert.equal((await call("GET", lookup, undefined, bob)).status, 404);
  assert.equal((await table.getEntity(partitionKey, `alias!${alias}`)).albumId, "legacy");

  let draws = 0;
  const replacement = await call("POST", {}, () => draws++ < 4 ? Number(alias[0]) - 2 : 2, bob);
  assert.equal(replacement.status, 201);
  assert.equal(replacement.jsonBody.alias, "4444");
  assert.equal(draws, 8, "one full code was retried after colliding with the deleted album");
  assert.equal((await call("GET", lookup, undefined, bob)).status, 404);

  for (const [length, threshold] of [[4, 9_236], [5, 286_292]]) {
    await table.upsertEntity({ partitionKey, rowKey: `alias-count!${length}`, kind: "album-alias-count",
      count: String(threshold - 1) }, "Replace");
    const last = await call("POST", {}, () => 3, bob);
    const next = await call("POST", {}, () => 4, bob);
    assert.equal(last.jsonBody.alias, "5".repeat(length));
    assert.equal(next.jsonBody.alias, "6".repeat(length + 1));
  }
  assert.deepEqual((await call("GET", { alias: "4444" }, undefined, bob)).jsonBody, { id: replacement.jsonBody.id });
}

const exifPrefix = Buffer.from("Exif\0\0", "latin1");

/** Replaces the EXIF chunk of a WebP file. */
function webpWithExif(webp: Buffer, exif: Buffer) {
  const chunks = [];
  for (let offset = 12; offset < webp.length;) {
    const size = webp.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (webp.toString("latin1", offset, offset + 4) !== "EXIF") chunks.push(webp.subarray(offset, end));
    offset = end;
  }
  const header = Buffer.from("EXIF\0\0\0\0", "latin1");
  header.writeUInt32LE(exif.length, 4);
  const file = Buffer.concat([webp.subarray(0, 12), ...chunks, header, exif, Buffer.alloc(exif.length % 2)]);
  file.writeUInt32LE(file.length - 8, 4);
  return file;
}

test("Table APIs preserve access, transactions, pagination and ready-only metadata in Azurite", { timeout: 60_000 }, async (t) => {
  const connection = await azurite(t, "table");
  await t.test("short album aliases reserve atomically, survive deletion and grow by length", () => checkAlbumAliases(connection));
  const table = TableClient.fromConnectionString(connection, "Mpga2LocalTest", {
    allowInsecureConnection: true, retryOptions: { maxRetries: 0 },
  });
  await table.createTable();
  const { bootstrap, seedDeployment } = require("./bootstrap");
  const bootstrapTable = TableClient.fromConnectionString(connection, "Mpga2LocalBootstrapTest", {
    allowInsecureConnection: true, retryOptions: { maxRetries: 0 },
  });
  await bootstrapTable.createTable();
  const bootstrapEnv = {
    GALLERY_ENVIRONMENT: "local",
    MPGA2_BOOTSTRAP_CONFIRM: "yes", BOOTSTRAP_USER_ID: "user_first",
    BOOTSTRAP_EMAIL: "FIRST@example.com", BOOTSTRAP_NAME: "First user", BOOTSTRAP_ALBUM_TITLE: "Initial album",
  };
  await assert.rejects(bootstrap({ ...bootstrapEnv, MPGA2_BOOTSTRAP_CONFIRM: "" }), /CONFIRM/);
  await bootstrap(bootstrapEnv, () => bootstrapTable);
  const initial = [];
  for await (const entity of bootstrapTable.listEntities()) initial.push(entity);
  assert.equal(initial.length, 5);
  assert.equal(initial.find((entity) => entity.kind === "album-alias").rowKey,
    `alias!${initial.find((entity) => entity.kind === "album").alias}`);
  assert.equal(initial.find((entity) => entity.kind === "membership").role, "Admin");
  assert.equal(initial.find((entity) => entity.kind === "membership").email, "first@example.com");
  await assert.rejects(bootstrap(bootstrapEnv, () => bootstrapTable), /already has an album/);
  const deploymentTable = TableClient.fromConnectionString(connection, "Mpga2Production", {
    allowInsecureConnection: true, retryOptions: { maxRetries: 0 },
  });
  await deploymentTable.createTable();
  const deploy = {
    BOOTSTRAP_EMAIL: "ADA@example.com",
    GALLERY_ENVIRONMENT: "production",
  };
  const connect = (_env: unknown, operator: boolean) => {
    assert.equal(operator, true);
    return deploymentTable;
  };
  await assert.rejects(seedDeployment({ ...deploy, BOOTSTRAP_EMAIL: "" }, connect), /requires/);
  assert.equal(await seedDeployment(deploy, connect), true);
  assert.equal(await seedDeployment({ ...deploy, BOOTSTRAP_EMAIL: bob.emails[0] }, connect), false);
  const reset = { ...deploy, RESET_CONFIRMATION: "RESET DEVELOPMENT" };
  await assert.rejects(seedDeployment(reset, connect), /restricted/);
  await assert.rejects(seedDeployment({ ...reset, GALLERY_ENVIRONMENT: "development" }, connect), /restricted/);
  const dev = TableClient.fromConnectionString(connection, "Mpga2Development", { allowInsecureConnection: true });
  await dev.createTable();
  const devEnv = { ...deploy, GALLERY_ENVIRONMENT: "development" };
  assert.equal(await seedDeployment(devEnv, () => dev), true);
  for (let i = 0; i < 2; i++) {
    await dev.submitTransaction(Array.from({ length: 60 }, (_, j) => ["create", { partitionKey, rowKey: `sample${i}-${j}` }]));
  }
  assert.equal(await seedDeployment(devEnv, () => dev), false);
  await assert.rejects(seedDeployment({ ...devEnv, RESET_CONFIRMATION: "yes" }, () => dev), /restricted/);
  assert.ok(await dev.getEntity(partitionKey, "sample1-59"));
  await dev.createEntity({ partitionKey, rowKey: "p!old!01!photo", kind: "photo", state: "ready", blobPrefix: "old/photo", name: "private.jpg" });
  assert.equal(await seedDeployment({ ...devEnv, RESET_CONFIRMATION: "RESET DEVELOPMENT" }, () => dev), true);
  const pointer = await dev.getEntity(partitionKey, "p!old!01!photo");
  assert.equal(pointer.state, "cleaning");
  assert.equal(pointer.name, undefined);
  const removed: string[] = [];
  await require("./photos").sweep(dev, { remove: async (prefix: string) => removed.push(prefix) }, Date.now() + 7200_000);
  assert.deepEqual(removed, ["old/photo"]);
  const remaining = [];
  for await (const row of dev.listEntities()) remaining.push(row.kind);
  assert.deepEqual(remaining.sort(), ["album", "album-alias", "album-alias", "album-alias-count", "bootstrap", "membership"]);
  const load = (identity: typeof ada) => createGalleryApi({
    table: deploymentTable, authenticate: async () => identity,
  })({ method: "GET", params: {}, url: "http://localhost/api/albums" });
  assert.equal((await load(bob)).status, 403);
  const owner = await load(ada);
  assert.equal(owner.jsonBody.items.length, 1);
  assert.equal(owner.jsonBody.items[0].role, "Admin");
  assert.equal((await load({ ...ada, subject: "user_other" })).status, 403);
  const seedAlbum = (id: string, title = "Private title") => ({
    partitionKey, rowKey: albumKey(id), kind: "album", id, title,
    description: "private description", location: "private location", date: "2026-12-26",
    photoCount: 0, coverPhotoId: "", revision: 0,
  });
  const seedMember = (albumId: string, identity: typeof ada, role: string, subject = identity.subject) => ({
    partitionKey, rowKey: memberKey(albumId, identity.emails[0]), kind: "membership",
    id: `member-${identity.subject}-${albumId}`, albumId, email: identity.emails[0], name: identity.name, role, subject,
  });
  await table.submitTransaction([
    ["create", seedAlbum("first")], ["create", seedMember("first", ada, "Admin")],
    ["create", seedMember("first", bob, "Reader", "")],
    ["create", seedAlbum("second")], ["create", seedMember("second", bob, "Contributor")],
    ["create", seedAlbum("third")], ["create", seedMember("third", carol, "Reader")],
  ]);
  const context = { error: (...args: unknown[]) => assert.fail(`Unexpected server failure: ${JSON.stringify(args)}`) };
  function call(identity: typeof ada, method: string, params = {}, input?: unknown, etag?: string, query = "") {
    const api = createGalleryApi({ table, authenticate: async () => identity });
    return api({
      url: `http://localhost/api/albums${query}`, method, params,
      headers: new Headers(etag ? { "If-Match": etag } : {}),
      text: async () => typeof input === "string" ? input : JSON.stringify(input),
    }, context);
  }

  // Without any membership every route is closed, before IDs or input are examined.
  for (const [method, params] of [
    ["GET", {}], ["POST", {}], ["GET", { albumId: "first" }], ["PATCH", { albumId: "first" }],
    ["GET", { albumId: "missing" }], ["GET", { albumId: "bad id" }],
    ["GET", { albumId: "first", resource: "photos" }], ["GET", { albumId: "first", resource: "photos", recordId: "photo0" }],
    ["GET", { albumId: "first", resource: "users" }], ["POST", { albumId: "first", resource: "users" }],
    ["PATCH", { albumId: "first", resource: "users", recordId: "any" }],
    ["DELETE", { albumId: "first", resource: "users", recordId: "any" }],
  ] as const) {
    const denied = await call(outsider, method, params, {});
    assert.equal(denied.status, 403, `${method} ${JSON.stringify(params)}`);
    assert.equal(denied.jsonBody.code, "no_membership");
    assert.doesNotMatch(JSON.stringify(denied), /first|Private title/);
  }

  const listed = await call(carol, "GET", {}, undefined, undefined, "?limit=1");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.jsonBody.items[0], { id: "first", title: "Private title", role: null });
  assert.equal(listed.jsonBody.canCreate, false);
  assert.ok(listed.jsonBody.cursor);
  const continued = await call(carol, "GET", {}, undefined, undefined, `?limit=2&cursor=${listed.jsonBody.cursor}`);
  assert.equal(continued.jsonBody.items[0].id, "second");
  assert.equal(continued.jsonBody.cursor, null);
  const forbidden = await call(carol, "GET", { albumId: "first", resource: "photos" });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.jsonBody.code, undefined, "an album-role denial is not a loss of application access");
  assert.equal((await call(carol, "GET", { albumId: "first", resource: "users" })).status, 403);
  assert.equal((await call(carol, "POST", {}, { title: "Denied" })).status, 403);
  assert.equal((await call(carol, "GET", {}, undefined, undefined, "?limit=0")).status, 400);
  const malformed = Buffer.from(JSON.stringify({ scope: "albums", token: "not-an-azure-cursor" })).toString("base64url");
  assert.equal((await call(carol, "GET", {}, undefined, undefined, `?cursor=${malformed}`)).status, 400);
  assert.equal((await call(ada, "GET", { albumId: "first", resource: "photos" }, undefined, undefined, `?cursor=${listed.jsonBody.cursor}`)).status, 400);

  const bound = await call(bob, "GET", { albumId: "first" });
  assert.equal(bound.jsonBody.role, "Reader");
  assert.equal((await table.getEntity(partitionKey, memberKey("first", bob.emails[0]))).subject, bob.subject);
  const impostor = { ...bob, subject: "user_impostor" };
  assert.equal((await call(impostor, "GET", { albumId: "second" })).jsonBody.code, "no_membership");
  assert.equal((await call(bob, "PATCH", { albumId: "first" }, { title: "Denied" }, bound.jsonBody.etag)).status, 403);
  const changedEmail = { ...bob, emails: ["new@example.com"] };
  assert.equal((await call(changedEmail, "GET", { albumId: "first" })).jsonBody.role, "Reader");

  const created = await call(bob, "POST", {}, { title: "  Created  " });
  assert.equal(created.status, 201);
  assert.equal(created.jsonBody.title, "Created");
  assert.equal(created.jsonBody.role, "Admin");
  assert.equal(created.jsonBody.photoCount, 0);
  assert.equal((await call(ada, "POST", {}, { title: " ", date: "" })).status, 400);
  assert.equal((await call(ada, "POST", {}, { title: "Invalid", date: "2026-02-30" })).status, 400);
  assert.equal((await call(ada, "POST", {}, { title: "Invalid", role: "Admin" })).status, 400);

  const first = (await call(ada, "GET", { albumId: "first" })).jsonBody;
  assert.equal((await call(ada, "PATCH", { albumId: "first" }, { title: "New" })).status, 428);
  const writes = await Promise.all([
    call(ada, "PATCH", { albumId: "first" }, { title: "One" }, first.etag),
    call(ada, "PATCH", { albumId: "first" }, { title: "Two" }, first.etag),
  ]);
  assert.deepEqual(writes.map((result) => result.status).sort(), [200, 412]);

  const add = { name: "New", email: "NEW@example.com", role: "Reader" };
  const added = await call(ada, "POST", { albumId: "first", resource: "users" }, add);
  assert.equal(added.status, 201);
  assert.equal(added.jsonBody.email, "new@example.com");
  // Adding by verified email admits a person who has not signed in before.
  const newcomer = { subject: "user_new", name: "New", emails: ["other@example.com", "new@example.com"] };
  assert.equal((await call(newcomer, "GET", { albumId: "missing" })).status, 404);
  assert.equal((await call(ada, "POST", { albumId: "first", resource: "users" }, { ...add, email: "new@EXAMPLE.com" })).status, 409);
  assert.equal((await call(ada, "POST", { albumId: "first", resource: "users" }, { ...add, email: "bad" })).status, 400);
  assert.equal((await call(ada, "POST", { albumId: "first", resource: "users" }, { ...add, role: "Owner" })).status, 400);
  const users = await call(ada, "GET", { albumId: "first", resource: "users" });
  const self = users.jsonBody.items.find((user: { isSelf: boolean }) => user.isSelf);
  assert.equal((await call(ada, "DELETE", { albumId: "first", resource: "users", recordId: self.id }, undefined, self.etag)).status, 400);
  assert.equal((await call(ada, "PATCH", { albumId: "first", resource: "users", recordId: self.id }, { role: "Reader" }, self.etag)).status, 400);
  const patched = await call(ada, "PATCH", { albumId: "first", resource: "users", recordId: added.jsonBody.id }, { role: "Contributor" }, added.jsonBody.etag);
  assert.equal(patched.status, 200);
  assert.equal((await call(ada, "DELETE", { albumId: "first", resource: "users", recordId: added.jsonBody.id }, undefined, added.jsonBody.etag)).status, 412);
  assert.equal((await call(ada, "DELETE", { albumId: "first", resource: "users", recordId: added.jsonBody.id }, undefined, patched.jsonBody.etag)).status, 204);
  assert.equal((await call(newcomer, "GET")).jsonBody.code, "no_membership", "losing the last membership closes the application");
  const bobMember = users.jsonBody.items.find((user: { email: string }) => user.email === bob.emails[0]);
  assert.equal((await call(ada, "DELETE", { albumId: "first", resource: "users", recordId: bobMember.id }, undefined, bobMember.etag)).status, 204);
  assert.equal((await call(bob, "GET")).status, 200, "another membership keeps the application open");
  assert.equal((await call(bob, "GET", { albumId: "first", resource: "photos" })).status, 403);

  for (const [index, state] of ["ready", "pending", "ready"].entries()) {
    await table.createEntity({
      partitionKey, rowKey: `${photoPrefix("first")}${index}!photo${index}`, kind: "photo", albumId: "first",
      id: `photo${index}`, name: `${index}.jpg`, state, contentType: "image/jpeg", size: 100, width: 10, height: 20,
      properties: JSON.stringify([["Location", "1, 2"]]),
    });
  }
  const photos = await call(ada, "GET", { albumId: "first", resource: "photos" }, undefined, undefined, "?limit=1");
  assert.equal(photos.jsonBody.items[0].id, "photo0");
  const next = await call(ada, "GET", { albumId: "first", resource: "photos" }, undefined, undefined, `?limit=1&cursor=${photos.jsonBody.cursor}`);
  assert.equal(next.jsonBody.items[0].id, "photo2");
  assert.equal((await call(ada, "GET", { albumId: "first", resource: "photos", recordId: "photo1" })).status, 404);
  assert.deepEqual((await call(ada, "GET", { albumId: "first", resource: "photos", recordId: "photo0" })).jsonBody.properties, [["Location", "1, 2"]]);
  assert.equal((await call(ada, "GET", { albumId: "first", resource: "original", recordId: "photo0" })).status, 405);

  // Revoke the creator's qualifying membership after authorization but before
  // commit: no album or creator membership may escape the failed transaction.
  const before = [];
  for await (const entity of table.listEntities()) before.push(entity.rowKey);
  const guarded = {
    getEntity: (...args: unknown[]) => table.getEntity(...args),
    listEntities: (...args: unknown[]) => table.listEntities(...args),
    submitTransaction: async (operations: unknown[]) => {
      const album = await table.getEntity(partitionKey, albumKey("first"));
      const member = await table.getEntity(partitionKey, memberKey("first", ada.emails[0]));
      await table.submitTransaction([
        ["update", { ...album, revision: album.revision + 1 }, "Replace", { etag: album.etag }],
        ["update", { ...member, role: "Reader" }, "Replace", { etag: member.etag }],
      ]);
      return table.submitTransaction(operations);
    },
  };
  const racing = createGalleryApi({ table: guarded, authenticate: async () => ada });
  const failed = await racing({
    url: "http://localhost/api/albums", method: "POST", params: {}, headers: new Headers(),
    text: async () => JSON.stringify({ title: "Must not exist" }),
  }, context);
  assert.equal(failed.status, 412);
  const after = [];
  for await (const entity of table.listEntities()) after.push(entity.rowKey);
  assert.deepEqual(after, before);
  assert.equal((await call(ada, "POST", {}, { title: "Still denied" })).status, 403);
});

test("Blob uploads publish once in selection order and protect ready media during recovery", { timeout: 60_000 }, async (t) => {
  const { BlobServiceClient } = require("@azure/storage-blob");
  const { mediaStore } = require("./media");
  const { sweep } = require("./photos");
  const sharp = require("sharp");
  const [tables, blobs] = await Promise.all([azurite(t, "table"), azurite(t, "blob")]);
  const table = TableClient.fromConnectionString(tables, "Gallery", { allowInsecureConnection: true });
  await table.createTable();
  const service = BlobServiceClient.fromConnectionString(blobs);
  const container = service.getContainerClient("photos");
  await container.create();
  const media = mediaStore(service, true);
  await table.createEntity({ partitionKey, rowKey: albumKey("a"), id: "a", kind: "album", photoCount: 0, revision: 0 });
  for (const [identity, role, albumId] of [[ada, "Admin", "a"], [bob, "Contributor", "a"], [carol, "Reader", "a"], [outsider, "Admin", "b"]] as const) {
    await table.createEntity({ partitionKey, rowKey: memberKey(albumId, identity.emails[0]), kind: "membership",
      subject: identity.subject, email: identity.emails[0], albumId, role });
  }
  const data = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "blue" } })
    .withExif({ IFD0: { Make: "Acme" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "1/1 30/1 0/1" } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const batch = crypto.randomUUID();
  const api = (identity: typeof ada) => createGalleryApi({ table, media, authenticate: async () => identity });
  const upload = (index: number, identity = bob, selection = batch, body = data) => api(identity)({
    method: "POST", params: { albumId: "a", resource: "photos" },
    headers: new Headers({ "X-Photo-Name": encodeURIComponent(`${index} café.jpg`) }),
    url: `http://localhost/api/albums/a/photos?batch=${selection}&index=${index}`, arrayBuffer: async () => body,
  });
  const read = (recordId?: string, variant?: string, identity = carol) => api(identity)({
    method: "GET", params: { albumId: "a", resource: "photos", recordId, variant }, url: "http://localhost/api/albums/a/photos",
  });
  const album = () => table.getEntity(partitionKey, albumKey("a"));
  const choose = (photoId: unknown, identity = bob) => api(identity)({
    method: "PUT", params: { albumId: "a", resource: "cover" }, headers: new Headers(),
    url: "http://localhost/api/albums/a/cover", text: async () => JSON.stringify({ photoId }),
  });
  const names = async () => {
    const result = [];
    for await (const blob of container.listBlobsFlat()) result.push(blob.name);
    return result;
  };
  assert.equal((await upload(0, carol)).status, 403);
  assert.equal((await upload(0, outsider)).status, 403);
  const second = await upload(1);
  assert.equal(second.status, 201, JSON.stringify(second.jsonBody));
  assert.equal((await album()).coverPhotoId, second.jsonBody.id);
  const [first, third] = await Promise.all([upload(0), upload(2)]);
  assert.equal(first.status, 201, JSON.stringify(first.jsonBody));
  assert.equal(third.status, 201, JSON.stringify(third.jsonBody));
  const id = first.jsonBody.id;
  assert.equal((await upload(0)).jsonBody.id, id);
  assert.equal((await album()).photoCount, 3);
  assert.equal((await album()).coverPhotoId, id);
  assert.deepEqual((await read()).jsonBody.items.map((p: { name: string }) => p.name), ["0 café.jpg", "1 café.jpg", "2 café.jpg"]);
  assert.deepEqual((await read(id)).jsonBody.properties, [["Camera", "Acme"], ["Location", "51.50000, 1.50000"]]);
  assert.equal((await read(id, "original", outsider)).status, 403);
  assert.equal((await read(id, "unknown")).status, 404);
  for (const variant of ["thumbnail", "preview", "original"]) {
    const url = new URL((await read(id, variant)).jsonBody.url);
    assert.equal(url.searchParams.get("sp"), "r");
    assert.equal(url.searchParams.get("sr"), "b");
    const ttl = Date.parse(url.searchParams.get("se")!) - Date.now();
    assert.ok(ttl > 290_000 && ttl <= 300_000);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (variant === "original") assert.deepEqual(bytes, data);
    else {
      const info = await sharp(bytes).metadata();
      assert.deepEqual([info.format, info.width, info.height, info.exif],
        variant === "thumbnail" ? ["webp", 256, 512, undefined] : ["webp", 1024, 2048, undefined]);
    }
    url.search = "";
    assert.ok(!(await fetch(url)).ok);
  }
  const write = media.write;
  media.write = async (...args: unknown[]) => {
    if (args[1] === "preview") throw new Error("Interrupted");
    await write(...args);
  };
  assert.equal((await upload(3)).status, 503);
  assert.equal((await names()).length, 9);
  const remove = media.remove;
  media.remove = async () => { throw new Error("Cleanup offline"); };
  assert.equal((await upload(3)).status, 503);
  assert.equal((await names()).length, 10);
  assert.equal((await read()).jsonBody.items.length, 3);
  const failedId = `${id.slice(0, 12)}000000003-${batch}`;
  assert.equal((await read(failedId)).status, 404);
  assert.equal((await read(failedId, "thumbnail")).status, 404);
  assert.equal((await choose(failedId)).status, 404, "an incomplete photo cannot be the cover");
  media.remove = remove;
  media.write = write;
  await sweep(table, media, Date.now() + 7200_000);
  assert.equal((await names()).length, 9);
  const transaction = table.submitTransaction.bind(table);
  table.submitTransaction = async () => { throw new Error("Commit failed"); };
  assert.equal((await upload(3)).status, 503);
  assert.equal((await names()).length, 9);
  table.submitTransaction = async (ops: unknown[]) => { await transaction(ops); throw new Error("Lost response"); };
  assert.equal((await upload(3)).status, 201);
  table.submitTransaction = transaction;
  assert.equal((await upload(3)).status, 201);
  assert.equal((await upload(0, ada, crypto.randomUUID())).status, 201);
  assert.equal((await album()).photoCount, 5);
  assert.equal((await album()).coverPhotoId, id);
  assert.equal((await names()).length, 15);
  const { exif } = await sharp(data).metadata();
  const webp = webpWithExif(await sharp(data).keepExif().webp().toBuffer(), exif.subarray(exifPrefix.length));
  const uploaded = await upload(4, bob, batch, webp);
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.jsonBody));
  const webpId = uploaded.jsonBody.id;
  assert.deepEqual((await read(webpId)).jsonBody.properties, [["Camera", "Acme"], ["Location", "51.50000, 1.50000"]]);
  const original = await fetch((await read(webpId, "original")).jsonBody.url);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), webp);

  await table.createEntity({ partitionKey, rowKey: `${photoPrefix("b")}other`, kind: "photo", albumId: "b", id: "other", state: "ready", blobPrefix: "b/other" });
  const order = async () => (await read()).jsonBody.items.map((p: { id: string }) => p.id);
  const before = await order();
  for (const [photoId, identity, status] of [
    [before[1], carol, 403], [before[1], outsider, 403], ["other", bob, 404], ["missing", bob, 404], ["", bob, 400], [5, bob, 400],
  ] as const) assert.equal((await choose(photoId, identity)).status, status, `${photoId} by ${identity.name}`);
  assert.equal((await album()).coverPhotoId, id, "rejected choices keep the cover");

  // Choosing the last photo of a batch, then completing its earlier photos, must keep the choice.
  const late = crypto.randomUUID();
  const chosen = (await upload(2, bob, late)).jsonBody.id;
  const [choice, ...uploads] = await Promise.all([choose(chosen), upload(0, bob, late), upload(1, bob, late)]);
  assert.equal(choice.status, 200, JSON.stringify(choice.jsonBody));
  assert.equal(choice.jsonBody.coverPhotoId, chosen);
  assert.deepEqual(uploads.map(({ status }) => status), [201, 201]);
  assert.equal((await upload(3, bob, late)).status, 201);
  assert.equal((await album()).coverPhotoId, chosen);
  assert.equal((await album()).photoCount, 10);
  assert.deepEqual((await order()).slice(0, before.length), before);

  const { etag } = await album();
  assert.equal((await choose(chosen, ada)).status, 200);
  assert.equal((await album()).etag, etag, "repeating a choice writes nothing");

  // Pinning the photo that is already the automatic cover makes it an explicit choice.
  assert.equal((await choose(id, ada)).jsonBody.coverPhotoId, id);
  assert.equal((await album()).coverPosition, "");
  const beforeInvalid = await names();
  assert.equal((await upload(5, bob, batch, heic.subarray(0, 600))).status, 400);
  assert.deepEqual(await names(), beforeInvalid);
  assert.equal((await album()).photoCount, 10);
  const still = await upload(5, bob, batch, heic); // Deliberately named .jpg.
  assert.equal(still.status, 201, JSON.stringify(still.jsonBody));
  assert.equal((await upload(5, bob, batch, heic)).jsonBody.id, still.jsonBody.id);
  const saved = await fetch((await read(still.jsonBody.id, "original")).jsonBody.url);
  assert.equal(saved.headers.get("content-type"), "image/heic");
  assert.match(saved.headers.get("content-disposition")!, /^attachment/);
  assert.deepEqual(Buffer.from(await saved.arrayBuffer()), heic);
  await table.deleteEntity(partitionKey, memberKey("a", carol.emails[0]));
  assert.equal((await read(id, "preview")).status, 403);
});

async function deletionGallery(t: TestContext) {
  const { BlobServiceClient } = require("@azure/storage-blob");
  const { mediaStore } = require("./media");
  const { sweep } = require("./photos");
  const data = await require("sharp")({ create: { width: 8, height: 8, channels: 3, background: "blue" } }).jpeg().toBuffer();
  const [tables, blobs] = await Promise.all([azurite(t, "table"), azurite(t, "blob")]);
  const table = TableClient.fromConnectionString(tables, "Gallery", { allowInsecureConnection: true });
  await table.createTable();
  const service = BlobServiceClient.fromConnectionString(blobs);
  const container = service.getContainerClient("photos");
  await container.create();
  const media = mediaStore(service, true);
  const addAlbum = async (id: string, members: [typeof ada, string][]) => {
    await table.createEntity({ partitionKey, rowKey: albumKey(id), id, kind: "album", title: id, photoCount: 0, coverPhotoId: "", revision: 0 });
    for (const [identity, role] of members) {
      await table.createEntity({ partitionKey, rowKey: memberKey(id, identity.emails[0]), kind: "membership", id: `${id}-${role}`,
        subject: identity.subject, email: identity.emails[0], albumId: id, role });
    }
  };
  const call = (identity: typeof ada, method: string, albumId: string, recordId?: string, etag?: string) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { albumId, resource: recordId === undefined ? undefined : "photos", recordId: recordId || undefined },
      headers: new Headers(etag ? { "If-Match": etag } : {}), url: "http://localhost/api/albums",
    });
  const send = async (identity: typeof ada, method: string, albumId: string, resource: string,
    { recordId, variant, query = "", body }: { recordId?: string; variant?: string; query?: string; body?: unknown } = {}) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { albumId, resource, recordId, variant }, headers: new Headers(),
      url: `http://localhost/api/albums/${albumId}/${resource}${query}`, text: async () => JSON.stringify(body),
    });
  const upload = (identity: typeof ada, albumId: string, batch: string, index = 0, query = "", file = data) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method: "POST", params: { albumId, resource: "photos" }, headers: new Headers({ "X-Photo-Name": `${index}.jpg` }),
      url: `http://localhost/api/albums/${albumId}/photos?batch=${batch}&index=${index}${query}`, arrayBuffer: async () => file,
    });
  const choose = (identity: typeof ada, albumId: string, photoId: string) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method: "PUT", params: { albumId, resource: "cover" }, headers: new Headers(),
      url: `http://localhost/api/albums/${albumId}/cover`, text: async () => JSON.stringify({ photoId }),
    });
  const album = (id: string) => table.getEntity(partitionKey, albumKey(id));
  const rows = async () => {
    const result = [];
    for await (const row of table.listEntities()) result.push(row);
    return result;
  };
  const blobCount = async () => {
    let result = 0;
    for await (const _ of container.listBlobsFlat()) result++;
    return result;
  };
  return { table, media, sweep, addAlbum, call, send, upload, choose, album, rows, blobCount };
}

test("storage usage is measured per album for the global administrator only", { timeout: 60_000 }, async (t) => {
  const { table, media, addAlbum, call, upload } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[ada, "Admin"]]);
  await addAlbum("empty", [[carol, "Reader"]]);
  const get = (identity: typeof ada, globalAdminEmail?: string, resource?: string, method = "GET") =>
    createGalleryApi({ table, media, globalAdminEmail, authenticate: async () => identity })({
      method, params: { resource }, headers: new Headers(), url: "http://localhost/api/storage",
    });
  const setting = " Carol@Example.com ";

  const none = (await get(carol, setting, "storage")).jsonBody;
  assert.deepEqual(none.blobs, { original: 0, preview: 0, thumbnail: 0, total: 0 });
  assert.ok(none.tableEstimate > 0, "albums and memberships are records too");

  await upload(ada, "a", crypto.randomUUID());
  const binned = (await upload(bob, "a", crypto.randomUUID())).jsonBody.id;
  await upload(ada, "b", crypto.randomUUID());
  const expected: Record<string, Record<string, number>> = {};
  for await (const { name, size } of media.files()) {
    const [album, , , variant] = name.split("/");
    expected[album] ??= { original: 0, preview: 0, thumbnail: 0, total: 0 };
    expected[album][variant] += size;
    expected[album].total += size;
  }
  assert.ok(expected.a.original > 0 && expected.a.preview > 0 && expected.a.thumbnail > 0);

  // Being an Admin of every album, or having no configured administrator, grants nothing.
  for (const [identity, email] of [[ada, setting], [bob, setting], [outsider, setting], [carol, undefined], [carol, " "]] as const) {
    const denied = await get(identity, email, "storage");
    assert.equal(denied.status, 403);
    assert.equal(denied.jsonBody.blobs, undefined);
  }
  assert.equal((await get(outsider, outsider.emails[0], "storage")).status, 403, "the administrator must also be a member");
  assert.equal((await get({ ...carol, emails: [] }, setting, "storage")).status, 403, "only a verified email counts");
  assert.equal((await get(carol, setting)).jsonBody.canViewStorage, true);
  assert.equal((await get(ada, setting)).jsonBody.canViewStorage, false);
  assert.notEqual((await get(carol, setting, "storage", "POST")).status, 200);

  const measured = (await get(carol, setting, "storage")).jsonBody;
  const row = (id: string) => measured.albums.find((album: { id: string }) => album.id === id);
  assert.deepEqual(row("a"), { id: "a", title: "a", photoCount: 2, ...expected.a });
  assert.deepEqual(row("b"), { id: "b", title: "b", photoCount: 1, ...expected.b });
  assert.equal(row("empty").total, 0);
  assert.equal(row("empty").photoCount, 0);
  assert.equal(measured.unassigned.total, 0);
  assert.equal(measured.blobs.total, expected.a.total + expected.b.total);
  assert.ok(measured.tableEstimate > none.tableEstimate);
  assert.equal((await call(bob, "DELETE", "a", binned)).status, 200);
  const recycled = (await get(carol, setting, "storage")).jsonBody;
  assert.equal(recycled.albums.find(({ id }: { id: string }) => id === "a").photoCount, 1);
  assert.deepEqual(recycled.blobs, measured.blobs, "recycled photos still occupy storage but are not current photos");

  // A deleted album's files still use storage until they are cleaned up.
  media.remove = async () => { throw new Error("Storage offline"); };
  const { etag } = (await call(ada, "GET", "b")).jsonBody;
  assert.equal((await call(ada, "DELETE", "b", undefined, etag)).status, 200);
  const after = (await get(carol, setting, "storage")).jsonBody;
  assert.deepEqual(after.albums.map(({ id }: { id: string }) => id).sort(), ["a", "empty"]);
  assert.deepEqual(after.unassigned, expected.b);
  assert.equal(after.blobs.total, measured.blobs.total);

  media.files = async function* () { throw new Error("Storage offline"); };
  const failed = await createGalleryApi({ table, media, globalAdminEmail: setting, authenticate: async () => carol })({
    method: "GET", params: { resource: "storage" }, headers: new Headers(), url: "http://localhost/api/storage",
  }, { error: () => {} });
  assert.equal(failed.status, 503, "a partial measurement is never returned");
});

test("the Table estimate follows Azure's published record size formula", async () => {
  const { measureStorage } = require("./storage-usage");
  const table = { async *listEntities() {
    yield { partitionKey: "ab", rowKey: "c", etag: "ignored", timestamp: "ignored", s: "hi", b: true, i: 5, big: 5n, d: new Date(), none: null };
  } };
  const media = { async *files() { yield { name: "unexpected", size: 7 }; } };
  const result = await measureStorage({ table, media });
  // 4 + keys 6; then 8 + name + value for each property.
  assert.equal(result.tableEstimate, 10 + (8 + 2 + 8) + (8 + 2 + 1) + (8 + 2 + 4) + (8 + 6 + 8) + (8 + 2 + 8));
  assert.deepEqual(result.unassigned, { original: 0, preview: 0, thumbnail: 0, total: 7 });
});

test("photo deletion checks ownership, keeps count and cover correct, and leaves the files in the bin", { timeout: 60_000 }, async (t) => {
  const { addAlbum, call, send, upload, album, blobCount } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[outsider, "Admin"]]);
  const batch = crypto.randomUUID();
  const ids: string[] = [];
  for (const index of [0, 1, 2]) ids.push((await upload(bob, "a", batch, index)).jsonBody.id);
  const adas = (await upload(ada, "a", crypto.randomUUID())).jsonBody.id;
  const canDelete = async (identity: typeof ada) =>
    (await call(identity, "GET", "a", "")).jsonBody.items.map((photo: { canDelete: boolean }) => photo.canDelete);
  assert.deepEqual(await canDelete(ada), [true, true, true, true]);
  assert.deepEqual(await canDelete(bob), [true, true, true, false]);
  assert.deepEqual(await canDelete(carol), [false, false, false, false]);

  assert.equal((await call(carol, "DELETE", "a", ids[0])).status, 403);
  assert.equal((await call(outsider, "DELETE", "a", ids[0])).status, 403);
  assert.equal((await call(bob, "DELETE", "a", adas)).status, 403);
  assert.equal((await call(outsider, "DELETE", "b", ids[0])).status, 404, "an ID from another album is unknown");
  assert.equal((await album("a")).photoCount, 4);

  const middle = await call(bob, "DELETE", "a", ids[1]);
  assert.equal(middle.status, 200, JSON.stringify(middle.jsonBody));
  assert.equal(middle.jsonBody.cleanupPending, false);
  assert.equal(middle.jsonBody.album.photoCount, 3);
  assert.equal(middle.jsonBody.album.coverPhotoId, ids[0], "deleting another photo keeps the cover");
  assert.equal(middle.jsonBody.album.etag, (await album("a")).etag);
  assert.equal((await call(bob, "GET", "a", ids[1])).status, 404);
  assert.equal((await send(bob, "GET", "a", "photos", { recordId: ids[1], variant: "original" })).status, 404, "no new link opens it");

  assert.equal((await call(ada, "DELETE", "a", ids[0])).jsonBody.album.coverPhotoId, ids[2]);
  const repeat = await call(ada, "DELETE", "a", ids[0]);
  assert.deepEqual([repeat.status, repeat.jsonBody.cleanupPending, repeat.jsonBody.album.photoCount], [200, false, 2], "a repeat must not count twice");
  assert.equal((await send(ada, "GET", "a", "bin")).jsonBody.items.length, 2, "a repeat must not delete the photo permanently");
  assert.equal((await upload(bob, "a", batch, 0)).status, 410, "a late upload retry must not restore the photo");
  // Simultaneous deletions must count both and leave no dangling cover.
  const both = await Promise.all([call(ada, "DELETE", "a", ids[2]), call(ada, "DELETE", "a", adas)]);
  assert.deepEqual(both.map(({ status }) => status), [200, 200]);
  assert.deepEqual([(await album("a")).photoCount, (await album("a")).coverPhotoId], [0, ""]);
  assert.equal(await blobCount(), 12);
  const next = await upload(bob, "a", crypto.randomUUID());
  assert.equal((await album("a")).coverPhotoId, next.jsonBody.id);
});

test("binned photos are visible only to people who may restore them, and return with every detail", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, call, send, upload, choose, album } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[outsider, "Admin"]]);
  const batch = crypto.randomUUID();
  const [first, second] = [(await upload(bob, "a", batch, 0)).jsonBody.id, (await upload(bob, "a", batch, 1)).jsonBody.id];
  const adas = (await upload(ada, "a", crypto.randomUUID())).jsonBody.id;
  const list = async (identity: typeof ada) => (await call(identity, "GET", "a", "")).jsonBody.items;
  const bin = async (identity: typeof ada) => (await send(identity, "GET", "a", "bin")).jsonBody.items.map(({ id }: { id: string }) => id);
  const restore = (identity: typeof ada, recordId: string, albumId = "a") => send(identity, "POST", albumId, "bin", { recordId, variant: "restore" });
  const thumbnail = async (identity: typeof ada, recordId: string) => (await send(identity, "GET", "a", "bin", { recordId, variant: "thumbnail" })).status;

  // An older row without a recorded upload date, carrying a field this code does not know.
  const rowKey = `${photoPrefix("a")}${first.slice(0, 21)}!${first}`;
  const { uploadedAt: _, ...older } = await table.getEntity(partitionKey, rowKey);
  await table.updateEntity({ ...older, date: "2001-07", addedLater: "kept" }, "Replace");
  const before = await list(bob);
  const row = await table.getEntity(partitionKey, rowKey);

  await call(ada, "DELETE", "a", first);
  await call(ada, "DELETE", "a", adas);
  assert.deepEqual(await bin(ada), [first, adas]);
  assert.deepEqual(await bin(bob), [first], "a Contributor sees only photos they uploaded");
  for (const identity of [carol, outsider]) assert.equal((await send(identity, "GET", "a", "bin")).status, 403);
  const [binned] = (await send(bob, "GET", "a", "bin")).jsonBody.items;
  assert.equal(binned.deletedBy, "Ada");
  assert.ok(Math.abs(Date.parse(binned.deletedAt) - Date.now()) < 60_000);
  assert.equal(Date.parse(binned.expiresAt) - Date.parse(binned.deletedAt), 30 * 86_400_000);
  assert.deepEqual([await thumbnail(ada, adas), await thumbnail(bob, first)], [200, 200]);
  assert.deepEqual([await thumbnail(bob, adas), await thumbnail(carol, first), await thumbnail(ada, second)], [404, 403, 404]);
  assert.equal((await choose(ada, "a", first)).status, 404);

  assert.equal((await restore(carol, first)).status, 403);
  assert.equal((await restore(bob, adas)).status, 403);
  assert.equal((await restore(outsider, first, "b")).status, 404);
  const restored = await restore(bob, first);
  assert.equal(restored.status, 201, JSON.stringify(restored.jsonBody));
  assert.deepEqual(restored.jsonBody.photo, before[0]);
  assert.deepEqual([restored.jsonBody.album.photoCount, restored.jsonBody.album.coverPhotoId], [2, first], "the first photo is the automatic cover again");
  assert.equal(restored.jsonBody.album.etag, (await album("a")).etag);
  assert.equal((await restore(bob, first)).jsonBody.album.photoCount, 2, "a repeat must not count twice");
  const { etag: _e, timestamp: rowTime, ...was } = row;
  const { etag: _f, timestamp: _g, ...is } = await table.getEntity(partitionKey, rowKey);
  assert.deepEqual(is, { ...was, uploadedAt: rowTime });
  // A chosen cover stays when photos return, and restoring at the same time counts each photo once.
  await choose(ada, "a", second);
  await call(ada, "DELETE", "a", first);
  await Promise.all([restore(ada, first), restore(ada, adas), restore(bob, first)]);
  assert.deepEqual([(await album("a")).photoCount, (await album("a")).coverPhotoId], [3, second]);
  assert.deepEqual(await list(bob), before);
  assert.deepEqual(await bin(ada), []);
});

test("binned photos are deleted completely on request, when the bin is emptied and after 30 days", { timeout: 60_000 }, async (t) => {
  const { table, media, sweep, addAlbum, call, send, upload, album, rows, blobCount } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[ada, "Admin"]]);
  const batch = crypto.randomUUID();
  const ids: string[] = [];
  for (let index = 0; index < 6; index++) ids.push((await upload(index === 5 ? ada : bob, "a", index === 5 ? crypto.randomUUID() : batch, index)).jsonBody.id);
  const elsewhere = (await upload(ada, "b", crypto.randomUUID())).jsonBody.id;
  await call(ada, "DELETE", "b", elsewhere);
  const erase = (identity: typeof ada, recordId: string) => send(identity, "DELETE", "a", "bin", { recordId });
  const empty = (identity: typeof ada, until?: string) => send(identity, "DELETE", "a", "bin", { query: until ? `?until=${until}` : "" });
  const bin = async () => (await send(ada, "GET", "a", "bin")).jsonBody.items;
  const left = async (id: string) => (await rows()).find((row) => row.id === id);
  const tombstone = async (id: string) => {
    const { partitionKey: _, rowKey: __, etag: ___, timestamp: ____, ...rest } = await left(id);
    assert.deepEqual(rest, { albumId: "a", id, kind: "photo", state: "deleted" }, "nothing about the photo is kept");
  };
  const day = 86_400_000;

  assert.equal((await erase(ada, ids[0])).status, 404, "only a binned photo can be deleted permanently");
  for (const id of ids) await call(ada, "DELETE", "a", id);
  assert.equal((await erase(carol, ids[0])).status, 403);
  assert.equal((await erase(bob, ids[5])).status, 403);
  const own = await erase(bob, ids[0]);
  assert.deepEqual([own.status, own.jsonBody.cleanupPending, own.jsonBody.album.photoCount], [200, false, 0]);
  await tombstone(ids[0]);
  assert.equal(await blobCount(), 18);
  assert.equal((await erase(bob, ids[0])).jsonBody.cleanupPending, false, "a repeat is harmless");
  assert.equal((await send(ada, "POST", "a", "bin", { recordId: ids[0], variant: "restore" })).status, 404);
  assert.equal((await upload(bob, "a", batch, 0)).status, 410);

  // Once deletion has started the photo cannot come back, even while its files cannot be removed.
  const remove = media.remove;
  media.remove = async () => { throw new Error("Storage offline"); };
  assert.equal((await erase(ada, ids[1])).jsonBody.cleanupPending, true);
  assert.equal((await send(ada, "POST", "a", "bin", { recordId: ids[1], variant: "restore" })).status, 404);
  await assert.rejects(sweep(table, media, Date.now() + 2 * day), /offline/);
  media.remove = remove;
  await sweep(table, media, Date.now() + 29 * day);
  await tombstone(ids[1]);
  assert.deepEqual((await bin()).map(({ id }: { id: string }) => id), ids.slice(2), "photos stay for 30 days");

  // Expiry can be interrupted and resumed as well, and leaves restored photos alone.
  await send(ada, "POST", "a", "bin", { recordId: ids[2], variant: "restore" });
  const expired = await left(ids[3]);
  await table.updateEntity({ ...expired, deletedAt: new Date(Date.now() - 30 * day - 1000).toISOString() }, "Replace");
  media.remove = async () => { throw new Error("Storage offline"); };
  await assert.rejects(sweep(table, media), /offline/);
  assert.equal((await left(ids[3])).state, "deleting");
  media.remove = remove;
  await sweep(table, media, Date.now() + 2 * day);
  await tombstone(ids[3]);
  assert.equal((await upload(bob, "a", batch, 3)).status, 410);
  assert.equal(await blobCount(), 12);

  // Emptying removes what the person saw, not a photo deleted by someone else since.
  const until = (await bin()).map(({ deletedAt }: { deletedAt: string }) => deletedAt).sort().at(-1);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await call(bob, "DELETE", "a", ids[2]);
  for (const identity of [bob, carol, outsider]) assert.equal((await empty(identity, until)).status, 403);
  assert.equal((await empty(ada)).status, 400);
  const emptied = await empty(ada, until);
  assert.deepEqual([emptied.status, emptied.jsonBody.cleanupPending, emptied.jsonBody.remaining], [200, false, false]);
  assert.equal(emptied.jsonBody.album.etag, (await album("a")).etag);
  for (const id of ids.slice(4)) await tombstone(id);
  assert.deepEqual((await bin()).map(({ id }: { id: string }) => id), [ids[2]]);
  assert.equal(await blobCount(), 6, "another album's bin is untouched");
});

test("duplicates are found within one album, and in its bin only for people who may restore them", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, call, send, upload } = await deletionGallery(t);
  const picture = async (background: string) =>
    await require("sharp")({ create: { width: 8, height: 8, channels: 3, background } }).jpeg().toBuffer();
  const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  const [red, green, white] = [await picture("red"), await picture("green"), await picture("white")];
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[ada, "Admin"], [bob, "Contributor"]]);
  const bobs = (await upload(bob, "a", crypto.randomUUID(), 0, "", red)).jsonBody.id;
  const adas = (await upload(ada, "a", crypto.randomUUID(), 1, "", green)).jsonBody.id;
  await upload(ada, "b", crypto.randomUUID(), 0, "", white);
  assert.equal((await call(carol, "GET", "a", bobs)).jsonBody.digest, digest(red));

  const digests = [red, green, white].map(digest);
  const find = (identity: typeof ada, body: unknown = { digests }) => send(identity, "POST", "a", "duplicates", { body });
  const found = async (identity: typeof ada) => (await find(identity)).jsonBody.items.map(({ id, inBin }: { id: string; inBin: boolean }) => [id, inBin]);
  assert.deepEqual(await found(bob), [[bobs, false], [adas, false]], "another album's photo is never mentioned");
  for (const identity of [carol, outsider]) assert.equal((await find(identity)).status, 403);
  for (const body of [{}, { digests: [] }, { digests: ["x"] }, { digests, albumId: "b" }, { digests: Array(201).fill(digests[0]) }]) {
    assert.equal((await find(ada, body)).status, 400);
  }
  await call(bob, "DELETE", "a", bobs);
  await call(ada, "DELETE", "a", adas);
  assert.deepEqual(await found(ada), [[bobs, true], [adas, true]]);
  assert.deepEqual(await found(bob), [[bobs, true]]);
  // The hourly cleanup may remove this one at any time, and does not change the album.
  const expired = await table.getEntity(partitionKey, `${photoPrefix("a")}${adas.slice(0, 21)}!${adas}`);
  await table.updateEntity({ ...expired, deletedAt: new Date(Date.now() - 31 * 86_400_000).toISOString() }, "Replace");
  const again = (await upload(ada, "a", crypto.randomUUID(), 0, "", red)).jsonBody.id;
  assert.deepEqual(await found(bob), [[again, false]], "a photo in the album is preferred over one in the bin");
  assert.deepEqual(await found(ada), [[again, false]], "what was in the bin for too long cannot be restored");
});

test("an import checked in small groups reads the photos of the album once, and then only what changed", { timeout: 90_000 }, async (t) => {
  const { table, media, addAlbum, call, send, upload, album } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"]]);
  await addAlbum("b", [[ada, "Admin"]]);
  const digest = (name: string) => createHash("sha256").update(name).digest("hex");
  const batch = crypto.randomUUID();
  const photo = (name: string, index: number) => {
    const position = String(index).padStart(21, "0");
    const id = `${position}-${batch}`;
    return { partitionKey, rowKey: `${photoPrefix("a")}${position}!${id}`, albumId: "a", id, kind: "photo", state: "ready", name, digest: digest(name) };
  };
  /** Like an upload, this changes the album in the same transaction. */
  const publish = async (...photos: ReturnType<typeof photo>[]) => {
    const { etag, ...row } = await album("a");
    await table.submitTransaction([["update", { ...row, photoCount: row.photoCount + photos.length }, "Replace", { etag }],
      ...photos.map((added) => ["create", added])]);
  };
  const old = Array.from({ length: 1000 }, (_, index) => photo(`old ${index}`, index));
  for (let start = 0; start < old.length; start += 99) await publish(...old.slice(start, start + 99));
  // The photos were not added just now, which the service would read again to be on the safe side.
  await new Promise((resolve) => setTimeout(resolve, 2100));
  await publish(photo("latest", 1000));

  const reads = new Map<string, number>();
  async function* counted(rows: AsyncIterable<{ rowKey: string }>) {
    for await (const row of rows) {
      reads.set(row.rowKey, (reads.get(row.rowKey) ?? 0) + 1);
      yield row;
    }
  }
  const counting = new Proxy(table, { get(target, name) {
    if (name === "listEntities") return (options: unknown) => counted(target.listEntities(options));
    return typeof target[name] === "function" ? target[name].bind(target) : target[name];
  } });
  const find = async (digests: string[], albumId = "a") => (await createGalleryApi({ table: counting, media, authenticate: async () => ada })({
    method: "POST", params: { albumId, resource: "duplicates" }, headers: new Headers(),
    url: `http://localhost/api/albums/${albumId}/duplicates`, text: async () => JSON.stringify({ digests }),
  })).jsonBody.items as { id: string; name: string; inBin: boolean }[];

  // Every second of 1,000 selected files is in the album. The album gets a new photo after each group.
  const selected = Array.from({ length: 1000 }, (_, index) => `${index % 2 ? "old" : "new"} ${index}`);
  const isOld = (name: string) => name.startsWith("old");
  const uploaded: string[] = [];
  for (let start = 0; start < selected.length; start += 5) {
    const group = selected.slice(start, start + 5);
    assert.deepEqual((await find(group.map(digest))).map(({ name }) => name), group.filter(isOld));
    uploaded.push(group.find((name) => !isOld(name))!);
    await publish(photo(uploaded.at(-1)!, 2000 + start));
  }
  assert.deepEqual([...new Set(old.map(({ rowKey }) => reads.get(rowKey)))], [1], "each photo is read once for 200 groups");
  const known = await Promise.all(Array.from({ length: 5 }, (_, part) => find(selected.slice(part * 200, part * 200 + 200).map(digest))));
  assert.deepEqual(known.flat().map(({ name }) => name), selected.filter((name) => isOld(name) || uploaded.includes(name)));

  // Whatever others do with a photo is known at the next question.
  const { id } = (await upload(ada, "a", crypto.randomUUID())).jsonBody;
  const own = (await call(ada, "GET", "a", id)).jsonBody.digest;
  const copies = async (albumId?: string) => (await find([own], albumId)).map((found) => [found.id, found.inBin]);
  assert.deepEqual([await copies(), await copies("b")], [[[id, false]], []]);
  await call(ada, "DELETE", "a", id);
  assert.deepEqual(await copies(), [[id, true]]);
  await send(ada, "POST", "a", "bin", { recordId: id, variant: "restore" });
  assert.deepEqual(await copies(), [[id, false]]);
  const moved = (await send(ada, "POST", "a", "move", { body: { photoIds: [id], targetAlbumId: "b" } })).jsonBody.items[0].newId;
  assert.deepEqual([await copies(), await copies("b")], [[], [[moved, false]]]);
  await call(ada, "DELETE", "b", moved);
  await send(ada, "DELETE", "b", "bin", { recordId: moved });
  assert.deepEqual(await copies("b"), []);
});

test("photo dates are corrected together by editors without losing the upload date of older photos", { timeout: 60_000 }, async (t) => {
  const { table, media, addAlbum, call, upload, album } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[outsider, "Admin"]]);
  const batch = crypto.randomUUID();
  const dated = (await upload(bob, "a", batch, 0, "&modified=2019-05-06T07:08:09.000Z")).jsonBody.id;
  const unusable = (await upload(bob, "a", batch, 1, "&modified=2999-01-01T00:00:00.000Z")).jsonBody.id;
  const setDate = (identity: typeof ada, photoIds: unknown, date: unknown, albumId = "a") =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method: "PATCH", params: { albumId, resource: "photos" }, headers: new Headers(),
      url: `http://localhost/api/albums/${albumId}/photos`, text: async () => JSON.stringify({ photoIds, date }),
    });
  const photo = async (id: string) => (await call(carol, "GET", "a", id)).jsonBody;
  assert.equal((await photo(dated)).fileDate, "2019-05-06T07:08:09.000Z");
  assert.equal((await photo(unusable)).fileDate, "", "a file date in the future is ignored");
  assert.ok(Math.abs(Date.parse((await photo(dated)).uploadedAt) - Date.now()) < 60_000);

  // Rows written before upload dates were recorded have only the Table timestamp.
  const { uploadedAt: _, fileDate: __, ...older } = await table.getEntity(partitionKey, `${photoPrefix("a")}${dated.slice(0, 21)}!${dated}`);
  await table.updateEntity(older, "Replace");
  const { uploadedAt } = await photo(dated);
  assert.ok(uploadedAt, "the row timestamp stands for the upload date");

  assert.equal((await setDate(carol, [dated], "2001")).status, 403);
  assert.equal((await setDate(outsider, [dated], "2001", "b")).status, 404, "an ID from another album is unknown");
  for (const date of ["2001-13", "2001-02-30", "01.02.2001", "2999", "0001", 2001, undefined]) {
    assert.equal((await setDate(bob, [dated], date)).status, 400, String(date));
  }
  for (const ids of [[], [dated, dated], ["bad id"], "x", Array.from({ length: 51 }, (_, i) => `p${i}`)]) {
    assert.equal((await setDate(bob, ids, "2001")).status, 400);
  }
  const missing = `${"0".repeat(21)}-${batch}`;
  assert.equal((await setDate(bob, [dated, missing], "2001")).status, 404);
  assert.equal((await photo(dated)).date, "", "one unknown photo leaves the others unchanged");

  const changed = await setDate(bob, [dated, unusable], "2001-07");
  assert.equal(changed.status, 200, JSON.stringify(changed.jsonBody));
  assert.deepEqual(changed.jsonBody.items.map((item: { id: string; date: string }) => [item.id, item.date]),
    [[dated, "2001-07"], [unusable, "2001-07"]]);
  assert.equal(changed.jsonBody.album.etag, (await album("a")).etag, "the client can keep editing the album");
  assert.equal((await photo(dated)).uploadedAt, uploadedAt);
  assert.equal((await setDate(ada, [dated], "")).jsonBody.items[0].date, "");
  assert.equal((await photo(dated)).uploadedAt, uploadedAt);
});

test("captions and tags are shared, tidied, limited by role and never overwritten unseen", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, call, send, upload, album } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[outsider, "Admin"]]);
  const adas = (await upload(ada, "a", crypto.randomUUID())).jsonBody.id;
  const bobs = (await upload(bob, "a", crypto.randomUUID())).jsonBody.id;
  const describe = (identity: typeof ada, recordId: string, body: unknown, albumId = "a") =>
    send(identity, "PUT", albumId, "photos", { recordId, variant: "description", body });
  const photo = async (id: string) => (await call(carol, "GET", "a", id)).jsonBody;

  // Rows written before this feature have no caption, tags or recorded upload date.
  const { uploadedAt: _, ...older } = await table.getEntity(partitionKey, `${photoPrefix("a")}${bobs.slice(0, 21)}!${bobs}`);
  await table.updateEntity(older, "Replace");
  const before = await photo(bobs);
  assert.deepEqual([before.caption, before.tags, before.descriptionVersion, before.canDescribe], ["", [], 0, false]);
  const may = async (identity: typeof ada) => (await call(identity, "GET", "a", "")).jsonBody.items
    .map((item: { id: string; canDescribe: boolean }) => [item.id, item.canDescribe]);
  assert.deepEqual(Object.fromEntries(await may(ada)), { [adas]: true, [bobs]: true });
  assert.deepEqual(Object.fromEntries(await may(bob)), { [adas]: false, [bobs]: true });

  const text = { caption: "Hello", tags: [], version: 0 };
  for (const [identity, id] of [[carol, bobs], [outsider, bobs], [bob, adas]] as const) {
    assert.equal((await describe(identity, id, text)).status, 403);
  }
  assert.equal((await describe(outsider, bobs, text, "b")).status, 404, "an ID from another album is unknown");
  for (const [body, field] of [
    [{ ...text, caption: "x".repeat(501) }, "caption"], [{ ...text, caption: 1 }, "caption"],
    [{ ...text, tags: "sea" }, "tags"], [{ ...text, tags: ["sea", 1] }, "tags"], [{ ...text, tags: [" "] }, "tags"],
    [{ ...text, tags: ["x".repeat(51)] }, "tags"], [{ ...text, tags: ["a,b"] }, "tags"],
    [{ ...text, tags: Array.from({ length: 21 }, (_, i) => `tag ${i}`) }, "tags"],
    [{ caption: "", tags: [] }, undefined], [{ ...text, version: -1 }, undefined], [{ ...text, name: "x" }, undefined],
  ] as const) {
    const refused = await describe(ada, bobs, body);
    assert.deepEqual([refused.status, refused.jsonBody.field], [400, field], JSON.stringify(body));
  }

  const input = { caption: "  <b>Boat</b>\r\nat\u0007 sea \ud83d\ude00 ", tags: ["  Summer   trip ", "summer TRIP", "CAFÉ", "cafe\u0301"], version: 0 };
  const saved = await describe(bob, bobs, input);
  assert.equal(saved.status, 200, JSON.stringify(saved.jsonBody));
  assert.deepEqual([saved.jsonBody.photo.caption, saved.jsonBody.photo.tags, saved.jsonBody.photo.descriptionVersion],
    ["<b>Boat</b>\nat  sea \ud83d\ude00", ["Summer trip", "CAFÉ"], 1]);
  assert.equal(saved.jsonBody.album.etag, (await album("a")).etag, "the client can keep editing the album");
  assert.deepEqual([(await photo(bobs)).tags, (await photo(bobs)).uploadedAt], [["Summer trip", "CAFÉ"], before.uploadedAt]);
  assert.equal((await describe(bob, bobs, input)).jsonBody.photo.descriptionVersion, 1, "a repeat after a lost response succeeds");

  const late = await describe(ada, bobs, { caption: "Mine", tags: [], version: 0 });
  assert.deepEqual([late.status, late.jsonBody.code], [412, "description_changed"]);
  assert.equal((await photo(bobs)).tags.length, 2, "the earlier text is still there");

  // A corrected date, a favorite and a visit to the bin are not somebody else's caption.
  await send(ada, "PATCH", "a", "photos", { body: { photoIds: [bobs], date: "2001" } });
  await send(carol, "PUT", "a", "photos", { recordId: bobs, variant: "favorite" });
  await call(ada, "DELETE", "a", bobs);
  assert.equal((await describe(ada, bobs, { ...text, version: 1 })).status, 404, "a binned photo cannot be described");
  assert.equal((await send(ada, "GET", "a", "bin")).jsonBody.items[0].tags.length, 2);
  await send(ada, "POST", "a", "bin", { recordId: bobs, variant: "restore" });
  assert.deepEqual((await photo(bobs)).tags, ["Summer trip", "CAFÉ"]);
  const both = await Promise.all([
    describe(ada, bobs, { caption: "Ada", tags: [], version: 1 }), describe(bob, bobs, { caption: "Bob", tags: [], version: 1 }),
  ]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 412], "only one of two simultaneous edits is saved");
  assert.deepEqual([(await photo(bobs)).date, (await photo(bobs)).uploadedAt], ["2001", before.uploadedAt]);
});

test("favorites are private, follow the account, need current access and leave with the photo", { timeout: 60_000 }, async (t) => {
  const { table, media, sweep, addAlbum, call, send, upload, album, rows } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[ada, "Admin"], [carol, "Reader"]]);
  await addAlbum("c", [[outsider, "Admin"]]);
  const batch = crypto.randomUUID();
  const ids: string[] = [];
  for (const index of [0, 1, 2]) ids.push((await upload(ada, "a", batch, index)).jsonBody.id);
  const other = (await upload(ada, "b", crypto.randomUUID())).jsonBody.id;
  const mark = (identity: typeof ada, albumId: string, recordId: string, method = "PUT") =>
    send(identity, method, albumId, "photos", { recordId, variant: "favorite" });
  const page = (identity: typeof ada, query = "") => createGalleryApi({ table, media, authenticate: async () => identity })({
    method: "GET", params: { resource: "favorites" }, headers: new Headers(), url: `http://localhost/api/favorites${query}`,
  });
  const favorites = async (identity: typeof ada) => (await page(identity)).jsonBody.items
    .map((item: { albumTitle: string; id: string }) => [item.albumTitle, item.id]).sort();
  const stored = async () => (await rows()).filter(({ rowKey }) => rowKey.startsWith("f!"));

  const { uploadedAt: _, ...older } = await table.getEntity(partitionKey, `${photoPrefix("a")}${ids[0].slice(0, 21)}!${ids[0]}`);
  await table.updateEntity(older, "Replace");
  const uploadedAt = (await call(ada, "GET", "a", ids[0])).jsonBody.uploadedAt;
  const { etag } = await album("a");
  assert.deepEqual([(await mark(carol, "a", ids[0])).status, (await mark(carol, "a", ids[0])).jsonBody], [200, { favorite: true }]);
  await mark(carol, "a", ids[2]);
  await mark(carol, "b", other);
  await mark(bob, "a", ids[0]);
  assert.equal((await album("a")).etag, etag, "nobody can tell from the album that a photo was marked");
  assert.equal((await call(ada, "GET", "a", ids[0])).jsonBody.uploadedAt, uploadedAt);
  assert.deepEqual(await favorites(carol), [["a", ids[0]], ["a", ids[2]], ["b", other]]);
  assert.deepEqual(await favorites(bob), [["a", ids[0]]]);
  assert.deepEqual(await favorites(ada), [], "an Admin does not see what others marked");
  const flags = async (identity: typeof ada) => (await call(identity, "GET", "a", "")).jsonBody.items.map((item: { favorite: boolean }) => item.favorite);
  assert.deepEqual([await flags(carol), await flags(bob), await flags(ada)], [[true, false, true], [true, false, false], [false, false, false]]);
  const answer = JSON.stringify((await page(carol)).jsonBody);
  for (const secret of ["user_", "example.com"]) assert.ok(!answer.includes(secret));

  for (const method of ["PUT", "DELETE"]) assert.equal((await mark(outsider, "a", ids[0], method)).status, 403);
  assert.equal((await mark(outsider, "c", ids[0])).status, 404, "an ID from another album is unknown");
  await mark(bob, "a", ids[0], "DELETE");
  assert.deepEqual((await mark(bob, "a", ids[0], "DELETE")).jsonBody, { favorite: false });
  assert.deepEqual([(await favorites(bob)).length, (await favorites(carol)).length], [0, 3], "only the person's own mark is removed");

  // Pages can be shorter than asked for, but together they are complete.
  const seen: string[] = [];
  for (let query = "?limit=1"; query;) {
    const { items, cursor } = (await page(carol, query)).jsonBody;
    seen.push(...items.map(({ id }: { id: string }) => id));
    query = cursor ? `?limit=1&cursor=${encodeURIComponent(cursor)}` : "";
  }
  assert.deepEqual(seen.sort(), [ids[0], ids[2], other].sort());

  await call(ada, "DELETE", "a", ids[0]);
  assert.deepEqual(await favorites(carol), [["a", ids[2]], ["b", other]], "a binned photo is not a favorite");
  assert.equal((await mark(carol, "a", ids[0])).status, 404);
  await send(ada, "POST", "a", "bin", { recordId: ids[0], variant: "restore" });
  assert.equal((await favorites(carol)).length, 3, "it returns with the photo");
  const membership = await table.getEntity(partitionKey, memberKey("b", carol.emails[0]));
  await table.deleteEntity(partitionKey, membership.rowKey);
  assert.deepEqual(await favorites(carol), [["a", ids[0]], ["a", ids[2]]]);
  assert.equal((await mark(carol, "b", other)).status, 403);

  // Permanent deletion removes everybody's marks, also when it has to be finished later.
  await mark(bob, "a", ids[0]);
  await call(ada, "DELETE", "a", ids[0]);
  await call(ada, "DELETE", "a", ids[2]);
  await send(ada, "DELETE", "a", "bin", { recordId: ids[0] });
  assert.deepEqual((await stored()).map(({ photoId }) => photoId).sort(), [ids[2], other].sort());
  const remove = table.deleteEntity;
  table.deleteEntity = async (...args: [string, string]) => {
    if (args[1].startsWith("f!")) throw new Error("Storage offline");
    return remove.apply(table, args);
  };
  assert.equal((await send(ada, "DELETE", "a", "bin", { recordId: ids[2] })).jsonBody.cleanupPending, true);
  table.deleteEntity = remove;
  await sweep(table, media, Date.now() + 2 * 86_400_000);
  assert.deepEqual((await stored()).map(({ photoId }) => photoId), [other]);
  assert.equal((await call(ada, "DELETE", "b", undefined, (await album("b")).etag)).status, 204);
  assert.deepEqual(await stored(), []);
});

test("a featured album is private, single, needs current access and leaves with the album", { timeout: 60_000 }, async (t) => {
  const { table, media, addAlbum, call, album, rows } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[ada, "Admin"], [carol, "Reader"]]);
  await addAlbum("c", [[outsider, "Admin"]]);
  const api = (identity: typeof ada, method: string, resource?: string, body?: unknown, query = "") =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { resource }, headers: new Headers(), url: `http://localhost/api/${resource ?? "albums"}${query}`,
      text: async () => JSON.stringify(body),
    });
  const feature = (identity: typeof ada, albumId: unknown) => api(identity, "PUT", "featured", { albumId });
  const featured = async (identity: typeof ada) => {
    const alone = (await api(identity, "GET", "featured")).jsonBody;
    assert.deepEqual((await api(identity, "GET")).jsonBody.featured, alone, "the list of albums carries the same answer");
    return alone.albumId;
  };
  const stored = async () => (await rows()).filter(({ rowKey }) => rowKey.startsWith("h!"));

  assert.equal(await featured(carol), null, "nothing is chosen for anybody");
  const before = [(await album("a")).etag, (await album("b")).etag];
  const chosen = await feature(carol, "a");
  assert.deepEqual([chosen.status, chosen.jsonBody], [200, { albumId: "a" }], "a Reader may choose");
  assert.deepEqual([await featured(carol), await featured(ada), await featured(bob)], ["a", null, null]);
  await feature(bob, "a");
  await feature(carol, "b");
  assert.deepEqual([await featured(carol), await featured(bob), (await stored()).length], ["b", "a", 2], "another choice replaces the first");
  assert.deepEqual([(await album("a")).etag, (await album("b")).etag], before, "nobody can tell from the album that it was chosen");
  assert.ok(!JSON.stringify(await stored()).includes(carol.subject));
  assert.deepEqual((await api(carol, "GET")).jsonBody.items.map(({ id }: { id: string }) => id), ["a", "b", "c"], "the list stays as it is");
  const first = (await api(carol, "GET", undefined, undefined, "?limit=1")).jsonBody;
  assert.equal("featured" in (await api(carol, "GET", undefined, undefined, `?limit=1&cursor=${first.cursor}`)).jsonBody, false);
  assert.deepEqual(first.featured, { albumId: "b" });

  assert.equal((await feature(carol, "c")).status, 403);
  assert.equal((await feature(carol, "missing")).status, 404);
  for (const invalid of [undefined, null, 1, "a/b", ""]) assert.equal((await feature(carol, invalid)).status, 400);
  assert.equal((await api(carol, "PUT", "featured", { albumId: "a", subject: bob.subject })).status, 400);
  assert.equal(await featured(carol), "b", "a rejected choice changes nothing");

  for (const _ of [1, 2]) assert.equal((await api(bob, "DELETE", "featured")).status, 204);
  assert.deepEqual([await featured(bob), await featured(carol)], [null, "b"], "only the person's own choice is removed");

  // Without access the answer is the same as without a choice. With access, the choice is there again.
  const membership = await table.getEntity(partitionKey, memberKey("b", carol.emails[0]));
  await table.deleteEntity(partitionKey, membership.rowKey);
  assert.equal(await featured(carol), null);
  await addAlbum("d", [[ada, "Admin"]]);
  const { etag: _, ...again } = membership;
  await table.createEntity({ ...again, subject: "" });
  assert.equal(await featured(carol), "b");

  // The albums stay usable while the choice cannot be read, and the answer does not claim that there is none.
  const read = table.getEntity;
  table.getEntity = async (...args: [string, string]) => {
    if (args[1].startsWith("h!")) throw new Error("Storage offline");
    return read.apply(table, args);
  };
  const list = await api(carol, "GET");
  assert.deepEqual([list.status, list.jsonBody.items.length, list.jsonBody.featured], [200, 4, {}]);
  assert.equal((await api(carol, "GET", "featured")).status, 503);
  table.getEntity = read;

  await feature(ada, "b");
  await feature(bob, "a");
  assert.equal((await call(ada, "DELETE", "b", undefined, (await album("b")).etag)).status, 204);
  assert.deepEqual((await stored()).map(({ albumId }) => albumId), ["a"], "everybody's choice of the deleted album is gone");
  assert.equal(await featured(carol), null);

  // An album that is deleted while it is being chosen leaves nothing behind.
  const upsert = table.upsertEntity;
  table.upsertEntity = async (...args: unknown[]) => {
    assert.equal((await call(ada, "DELETE", "d", undefined, (await album("d")).etag)).status, 204);
    return upsert.apply(table, args);
  };
  assert.equal((await feature(ada, "d")).status, 404);
  table.upsertEntity = upsert;
  assert.equal((await stored()).length, 1);
});

test("the list of albums has 50 per page in a fixed order, and a first sign-in joins all of them", { timeout: 60_000 }, async (t) => {
  const { table, media } = await deletionGallery(t);
  const ids = Array.from({ length: 51 }, (_, index) => `album${String(index).padStart(2, "0")}`);
  await Promise.all(ids.map((id) => table.submitTransaction([
    ["create", { partitionKey, rowKey: albumKey(id), kind: "album", id, title: id, description: "", location: "", date: "", photoCount: 0, coverPhotoId: "", revision: 0 }],
    ["create", { partitionKey, rowKey: memberKey(id, bob.emails[0]), kind: "membership", albumId: id, id: `member-${id}`, email: bob.emails[0], role: "Reader" }],
  ])));
  const list = async (query = "") => (await createGalleryApi({ table, media, authenticate: async () => bob })({
    method: "GET", params: {}, headers: new Headers(), url: `http://localhost/api/albums${query}`,
  })).jsonBody as { items: { id: string; role: string; alias: string }[]; cursor: string | null };

  const first = await list();
  assert.deepEqual(first.items.map(({ id, role }) => [id, role]), ids.slice(0, 50).map((id) => [id, "Reader"]));
  const rest = await list(`?cursor=${first.cursor}`);
  assert.deepEqual([rest.items.map(({ id }) => id), rest.cursor], [["album50"], null]);
  assert.equal(new Set([...first.items, ...rest.items].map(({ alias }) => alias)).size, 51, "each album has a short address of its own");
  const members = await Promise.all(ids.map((id) => table.getEntity(partitionKey, memberKey(id, bob.emails[0]))));
  assert.ok(members.every(({ subject }) => subject === bob.subject));
});

test("photos name their uploader to members only, also after that person left the album", { timeout: 60_000 }, async (t) => {
  const { table, media, addAlbum, upload, call, send, rows } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[ada, "Admin"], [outsider, "Admin"]]);
  const rename = async (identity: typeof ada, name: string, albumId = "a") => table.updateEntity(
    { partitionKey, rowKey: memberKey(albumId, identity.emails[0]), name }, "Merge");
  await rename(ada, "Ada L.");
  await rename(bob, "Bob B.");

  const lookups: string[][] = [];
  let people = async (subjects: string[]) => {
    lookups.push(subjects);
    return new Map([ada, bob].map(({ subject }) => [subject, { name: "Account name", imageUrl: `https://img.example/${subject}` }]));
  };
  const get = (identity: typeof ada, albumId: string, recordId?: string) =>
    createGalleryApi({ table, media, people: (subjects: string[]) => people(subjects), authenticate: async () => identity })({
      method: "GET", params: { albumId, resource: "photos", recordId }, headers: new Headers(), url: "http://localhost/api/albums?limit=50",
    });
  const photo = async (identity: typeof ada, id: string, albumId = "a") => (await get(identity, albumId, id)).jsonBody.uploader;
  const key = (id: string) => `${photoPrefix("a")}${id.slice(0, 21)}!${id}`;

  const batch = crypto.randomUUID();
  const byAda = (await upload(ada, "a", crypto.randomUUID())).jsonBody.id;
  const byBob = (await upload(bob, "a", batch)).jsonBody.id;
  const older = (await upload(bob, "a", batch, 1)).jsonBody.id;
  const elsewhere = (await upload(ada, "b", crypto.randomUUID())).jsonBody.id;
  // Photos from before this feature have only their batch, and the oldest not even that.
  const { uploadedBy: _, uploaderName: __, ...row } = await table.getEntity(partitionKey, key(older));
  await table.updateEntity(row, "Replace");
  await table.createEntity({ partitionKey, rowKey: `${photoPrefix("a")}old!old`, kind: "photo", albumId: "a", id: "old", name: "Old.jpg", state: "ready" });

  const list = (await get(carol, "a")).jsonBody.items;
  assert.deepEqual(new Map(list.map((item: { id: string; uploader: { name: string } | null }) => [item.id, item.uploader?.name ?? null])),
    new Map([[byAda, "Ada L."], [byBob, "Bob B."], [older, "Bob B."], ["old", null]]));
  assert.equal(lookups.length, 1, "one lookup serves the whole page");
  assert.deepEqual([...lookups[0]!].sort(), [ada.subject, bob.subject].sort());

  const bobs = await photo(carol, byBob);
  assert.deepEqual(Object.keys(bobs).sort(), ["id", "imageUrl", "isSelf", "name"]);
  assert.equal(bobs.imageUrl, `https://img.example/${bob.subject}`);
  assert.equal(bobs.isSelf, false);
  assert.equal((await photo(bob, older)).isSelf, true);
  assert.ok(!bobs.id.includes(bob.subject) && !JSON.stringify(list).includes(bob.emails[0]!));
  assert.equal((await photo(ada, elsewhere, "b")).id, (await photo(carol, byAda)).id, "one person has one ID in every album");
  for (const denied of [await get(outsider, "a"), await get(outsider, "a", byBob)]) {
    assert.equal(denied.status, 403);
    assert.equal(denied.jsonBody.uploader, undefined);
  }

  await table.deleteEntity(partitionKey, memberKey("a", bob.emails[0]));
  assert.deepEqual(await photo(carol, byBob), { ...bobs, imageUrl: "" }, "the photo keeps the name, not the picture");
  assert.equal((await photo(carol, older)).name, "Account name");
  people = async () => { throw new Error("The account service is down."); };
  assert.equal((await photo(carol, byBob)).name, "Bob B.");
  assert.equal(await photo(carol, older), null, "an unknown name is not an error");

  // Accounts without a name use their email address as one. Members can see it, but it is not kept.
  await rename(ada, ada.emails[0]!);
  const unnamed = { ...ada, name: ada.emails[0]! };
  const anonymous = (await upload(unnamed, "a", crypto.randomUUID())).jsonBody.id;
  assert.equal((await photo(carol, anonymous)).name, ada.emails[0]);
  assert.equal((await table.getEntity(partitionKey, key(anonymous))).uploaderName, "");
  await table.deleteEntity(partitionKey, memberKey("a", ada.emails[0]));
  people = async (subjects) => new Map(subjects.map((subject) => [subject, { name: unnamed.name, imageUrl: "" }]));
  assert.equal(await photo(carol, anonymous), null);

  await rename(outsider, outsider.emails[0]!, "b");
  assert.equal((await call({ ...outsider, name: outsider.emails[0]! }, "DELETE", "b", elsewhere)).status, 200);
  assert.equal((await rows()).find((entry: { id?: string }) => entry.id === elsewhere).deletedBy, "", "nor is it kept with a deletion");
  assert.equal((await send(outsider, "DELETE", "b", "bin", { recordId: elsewhere })).status, 200);
  assert.ok(!(await rows()).some((entry: { id?: string; uploadedBy?: string }) => entry.id === elsewhere && entry.uploadedBy),
    "a deleted photo keeps nothing about its uploader");
});

test("activity lists each event once with its person and time, for members only", { timeout: 60_000 }, async (t) => {
  const { table, media, addAlbum, call, send, upload, album, rows } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"]]);
  await addAlbum("b", [[outsider, "Admin"]]);
  type Entry = { id: string; type: string; at: string; actor: { name: string; isSelf: boolean }; person?: { name: string };
    count?: number; photoIds?: string[]; [field: string]: unknown };
  const read = async (identity = ada, query = ""): Promise<{ items: Entry[]; cursor: string | null; latest: string }> => {
    const response = await send(identity, "GET", "a", "activity", { query });
    assert.equal(response.status, 200, JSON.stringify(response.jsonBody));
    return response.jsonBody;
  };
  const change = (identity: typeof ada, method: string, params: object, body: unknown, etag: string) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { albumId: "a", ...params }, headers: new Headers({ "If-Match": etag }),
      url: "http://localhost/api/albums/a", text: async () => JSON.stringify(body),
    });
  assert.deepEqual(await read(), { items: [], cursor: null, latest: "" });

  // The photos of one upload are published by separate requests, some of them repeated.
  const batch = crypto.randomUUID();
  const uploads = await Promise.all([0, 1, 2, 3, 4].map((index) => upload(bob, "a", batch, index)));
  assert.deepEqual(uploads.map(({ status }) => status), [201, 201, 201, 201, 201]);
  assert.ok([200, 201].includes((await upload(bob, "a", batch, 0)).status));
  const ids: string[] = uploads.map(({ jsonBody }) => jsonBody.id);
  const [uploaded, ...none] = (await read()).items;
  assert.equal(none.length, 0);
  assert.deepEqual([uploaded!.type, uploaded!.actor.name, uploaded!.actor.isSelf, uploaded!.count, uploaded!.photoIds],
    ["photos-added", "Bob", false, 5, ids.slice(0, 4)]);
  assert.ok(Math.abs(Date.parse(uploaded!.at) - Date.now()) < 60_000);
  assert.equal((await read(bob)).items[0]!.actor.isSelf, true);

  // Neither a repeated request nor one that changes nothing adds an entry.
  for (const id of [ids[0]!, ids[0]!, ids[1]!]) assert.equal((await call(ada, "DELETE", "a", id)).status, 200);
  const restore = (recordId: string) => send(ada, "POST", "a", "bin", { recordId, variant: "restore" });
  for (let i = 0; i < 2; i++) assert.equal((await restore(ids[1]!)).status, 201);
  for (const date of ["", "2024-05-01", "2024-05-01"]) {
    const body = { title: "Trip", description: "", location: "", date };
    assert.equal((await change(ada, "PATCH", {}, body, (await album("a")).etag)).status, 200);
  }
  const added = (await send(ada, "POST", "a", "users", { body: { name: "Caz", email: "carol@example.com", role: "Reader" } })).jsonBody;
  assert.deepEqual([added.pending, Math.abs(Date.parse(added.addedAt) - Date.now()) < 60_000], [true, true]);
  const person = { resource: "users", recordId: added.id };
  const same = await change(ada, "PATCH", person, { role: "Reader" }, added.etag);
  assert.equal((await change(ada, "PATCH", person, { role: "Contributor" }, same.jsonBody.etag)).status, 200);
  // The first sign-in joins, even when the app sends several requests at once.
  const first = await Promise.all([call(carol, "GET", "a"), call(carol, "GET", "a", ""), send(carol, "GET", "a", "users")]);
  assert.ok(first.some(({ status }) => status === 200) && first.every(({ status }) => [200, 412].includes(status)));
  const joined = (await send(ada, "GET", "a", "users")).jsonBody.items.find(({ id }: { id: string }) => id === added.id);
  assert.deepEqual([joined.pending, joined.addedAt], [false, added.addedAt]);
  assert.equal((await change(ada, "DELETE", person, undefined, joined.etag)).status, 204);
  const invited = (await send(ada, "POST", "a", "users", { body: { name: "dora@example.com", email: "dora@example.com", role: "Reader" } })).jsonBody;
  assert.equal((await change(ada, "DELETE", { ...person, recordId: invited.id }, undefined, invited.etag)).status, 204);

  const { items, latest } = await read();
  assert.deepEqual(items.map(({ type, actor, person: about, count, photoIds, id: _, at: __, ...rest }) =>
    [type, actor.name, about?.name, count, photoIds, rest]), [
    ["member-removed", "Ada", "", undefined, undefined, { invited: true }],
    ["member-added", "Ada", "", undefined, undefined, { role: "Reader" }],
    ["member-removed", "Ada", "Caz", undefined, undefined, { invited: false }],
    ["member-joined", "Caz", undefined, undefined, undefined, {}],
    ["member-role", "Ada", "Caz", undefined, undefined, { role: "Contributor", previousRole: "Reader" }],
    ["member-added", "Ada", "Caz", undefined, undefined, { role: "Reader" }],
    ["album-date", "Ada", undefined, undefined, undefined, { date: "2024-05-01" }],
    ["album-renamed", "Ada", undefined, undefined, undefined, { title: "Trip", previousTitle: "a" }],
    ["photos-restored", "Ada", undefined, 1, [ids[1]], {}],
    ["photos-binned", "Ada", undefined, 2, [ids[1]], {}],
    ["photos-added", "Bob", undefined, 5, ids.slice(1), {}],
  ], "a photo in the recycle bin counts, but is not shown");
  assert.equal(latest, items[0]!.at);
  const times = items.map(({ at }) => at);
  assert.deepEqual(times, [...times].sort().reverse());
  const entries = (await rows()).filter(({ rowKey }: { rowKey?: string }) => rowKey?.startsWith("e!"));
  for (const text of [JSON.stringify(items), JSON.stringify(entries)]) assert.doesNotMatch(text, /@/);
  assert.doesNotMatch(JSON.stringify(items), /user_/, "account IDs stay in the API");

  const pages = [await read(ada, "?limit=8")];
  pages.push(await read(ada, `?limit=8&cursor=${encodeURIComponent(pages[0]!.cursor!)}`));
  assert.deepEqual(pages.flatMap((page) => page.items.map(({ type }) => type)), items.map(({ type }) => type));

  for (const identity of [outsider, carol]) {
    for (const method of ["GET", "PUT"]) {
      const denied = await send(identity, method, "a", "activity", { body: { seen: latest } });
      assert.equal(denied.status, 403);
      assert.equal(denied.jsonBody.items, undefined);
    }
  }
  const outside = (await call(outsider, "GET", "a")).jsonBody;
  assert.deepEqual(outside, { id: "a", title: "Trip", role: null });
});

test("people can be added without a name, and adding them again changes their role", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, call, send, upload } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"]]);
  await addAlbum("b", [[ada, "Admin"]]);
  await addAlbum("c", [[ada, "Admin"]]);
  type Listed = { id: string; name: string; email: string; role: string; pending: boolean; etag: string };
  const add = (albumId: string, body: unknown, identity = ada) => send(identity, "POST", albumId, "users", { body });
  const listed = async (albumId: string, email: string) => ((await send(ada, "GET", albumId, "users")).jsonBody.items as Listed[])
    .find((member) => member.email === email)!;
  const email = "carol@example.com";
  const stored = (albumId: string) => table.getEntity(partitionKey, memberKey(albumId, email));

  // Without a name, clients get the email address, because older ones expect a name.
  const invited = await add("a", { email, role: "Contributor" });
  assert.deepEqual([invited.status, invited.jsonBody.name, invited.jsonBody.pending], [201, email, true]);
  assert.equal((await stored("a")).name, "");
  assert.equal((await add("a", { name: " ", email: "dora@example.com", role: "Reader" })).jsonBody.name, "dora@example.com");
  assert.equal((await add("c", { email, role: "Reader" })).status, 201);
  assert.equal((await add("a", { name: 1, email: "eva@example.com", role: "Reader" })).jsonBody.field, "name");
  assert.equal((await add("b", { name: "Aunt Caz", email, role: "Reader" })).jsonBody.name, "Aunt Caz");

  // Adding somebody again gives them the new role, also a lower one, and keeps their membership and name.
  const before = await listed("a", email);
  const roleChanges = async (albumId: string) => ((await send(ada, "GET", albumId, "activity")).jsonBody.items as
    { type: string; role?: string; previousRole?: string }[]).map(({ type, role, previousRole }) => [type, role, previousRole]);
  const activity = await roleChanges("a");
  const known = await add("a", { email, role: "Contributor" });
  assert.deepEqual([known.status, known.jsonBody.code, known.jsonBody.field], [409, "already_member", "email"]);
  assert.deepEqual(await listed("a", email), before);
  const raised = await add("a", { name: "Caz", email: "CAROL@example.com", role: "Admin" });
  assert.deepEqual([raised.status, raised.jsonBody.id, raised.jsonBody.previousRole], [201, before.id, "Contributor"]);
  const lowered = await add("a", { name: " ", email, role: "Reader" });
  assert.deepEqual([lowered.status, lowered.jsonBody.previousRole], [201, "Admin"]);
  assert.deepEqual(await listed("a", email), { ...before, name: "Caz", role: "Reader", etag: lowered.jsonBody.etag });
  assert.deepEqual(await roleChanges("a"), [["member-role", "Reader", "Admin"], ["member-role", "Admin", "Contributor"], ...activity]);
  const renamed = await add("a", { name: "Carol C.", email, role: "Reader" });
  assert.deepEqual([renamed.status, renamed.jsonBody.name, renamed.jsonBody.previousRole], [201, "Carol C.", "Reader"]);
  assert.equal((await roleChanges("a")).length, activity.length + 2, "a new name is not a new role");
  const together = await Promise.all(["Reader", "Admin"].map((role) => add("b", { email: "eva@example.com", role })));
  assert.deepEqual(together.map(({ status }) => status), [201, 201]);
  const last = together.find(({ jsonBody }) => jsonBody.previousRole)!.jsonBody;
  const evas = ((await send(ada, "GET", "b", "users")).jsonBody.items as Listed[]).filter((member) => member.email === "eva@example.com");
  assert.deepEqual(evas.map(({ role }) => role), [last.role], "the later role applies, and there is one membership");

  // Every album checks the role of whoever adds people, and nobody adds themselves.
  assert.equal((await add("a", { email: "fay@example.com", role: "Reader" }, bob)).status, 403);
  assert.equal((await add("a", { email, role: "Admin" }, bob)).status, 403);
  assert.equal((await add("b", { email: "fay@example.com", role: "Reader" }, bob)).status, 403);
  assert.equal((await add("b", { email: ada.emails[0], role: "Reader" })).jsonBody.field, "email");
  const own = await add("b", { email: ada.emails[0], role: "Reader" }, { ...ada, emails: ["ada@new.example.com"] });
  assert.deepEqual([own.status, own.jsonBody.field], [400, "email"], "also not after the email address of the account changed");

  // The account names people at their first sign-in, unless an Admin did.
  for (const albumId of ["a", "b", "c"]) assert.equal((await call(carol, "GET", albumId, "")).status, 200);
  assert.deepEqual([(await listed("c", email)).name, (await listed("c", email)).pending], ["Carol", false]);
  assert.equal((await listed("a", email)).name, "Carol C.");
  assert.equal((await listed("b", email)).name, "Aunt Caz");
  assert.equal((await add("a", { email, role: "Contributor" })).jsonBody.pending, false, "who signed in stays signed in");
  assert.equal((await stored("a")).subject, carol.subject);

  // An account without a name is known by its email address, but only while it is a member.
  const dora = { subject: "user_dora", name: "dora@example.com", emails: ["dora@example.com"] };
  assert.equal((await call(dora, "GET", "a", "")).status, 200);
  assert.equal((await table.getEntity(partitionKey, memberKey("a", dora.emails[0]!))).name, "");
  await table.updateEntity({ partitionKey, rowKey: memberKey("a", dora.emails[0]!), role: "Contributor" }, "Merge");
  const id = (await upload(dora, "a", crypto.randomUUID())).jsonBody.id;
  const uploader = async () => (await call(ada, "GET", "a", id)).jsonBody.uploader;
  assert.equal((await uploader()).name, "dora@example.com");
  await table.deleteEntity(partitionKey, memberKey("a", dora.emails[0]!));
  assert.equal(await uploader(), null);
});

test("new activity is remembered per person, and never counts what they did themselves", { timeout: 60_000 }, async (t) => {
  const { table, addAlbum, call, send, upload, sweep, media, rows } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"]]);
  const news = async (identity: typeof ada) => {
    const [listed] = (await createGalleryApi({ table, media, authenticate: async () => identity })({
      method: "GET", params: {}, headers: new Headers(), url: "http://localhost/api/albums",
    })).jsonBody.items;
    assert.equal((await call(identity, "GET", "a")).jsonBody.newActivity, listed.newActivity);
    return listed.newActivity;
  };
  const see = async (identity: typeof ada, seen?: unknown) => send(identity, "PUT", "a", "activity",
    { body: { seen: seen ?? (await send(identity, "GET", "a", "activity")).jsonBody.latest } });
  assert.deepEqual([await news(ada), await news(bob)], [false, false]);

  const batch = crypto.randomUUID();
  await upload(bob, "a", batch, 0);
  assert.deepEqual([await news(ada), await news(bob)], [true, false]);
  assert.equal((await see(ada)).jsonBody.newActivity, false);
  assert.deepEqual([await news(ada), await news(bob)], [false, false]);
  await upload(bob, "a", batch, 1);
  assert.equal(await news(ada), true, "more photos of the same upload are new again");

  // An own action must not hide that somebody else did something before it.
  const photo = (await upload(ada, "a", crypto.randomUUID())).jsonBody.id;
  assert.deepEqual([await news(ada), await news(bob)], [true, true]);
  const { latest } = (await send(ada, "GET", "a", "activity")).jsonBody;
  await call(bob, "DELETE", "a", (await call(ada, "GET", "a", "")).jsonBody.items.find(({ id }: { id: string }) => id !== photo).id);
  assert.equal((await see(ada, latest)).jsonBody.newActivity, true, "what happened after the list was read stays new");
  assert.equal((await see(ada, "2999-01-01T00:00:00.000Z")).jsonBody.newActivity, false);
  await see(ada, "2020-01-01T00:00:00.000Z");
  assert.equal(await news(ada), false, "an older time does not bring the mark back");
  await call(ada, "DELETE", "a", photo);
  assert.deepEqual([await news(ada), await news(bob)], [false, true]);
  for (const seen of ["yesterday", 5, "2020-01-01"]) assert.equal((await see(ada, seen)).status, 400);

  // Nothing from before they joined is news to new members.
  await send(ada, "POST", "a", "users", { body: { name: "Carol", email: carol.emails[0], role: "Reader" } });
  assert.deepEqual([await news(carol), await news(ada)], [false, true]);

  const seenRows = async () => (await rows()).filter(({ rowKey }: { rowKey?: string }) => rowKey?.startsWith("s!"));
  await see(carol);
  assert.ok((await seenRows()).every((row: object) => !/@|user_/.test(JSON.stringify(row))));
  const before = (await seenRows()).length;
  await table.deleteEntity(partitionKey, memberKey("a", carol.emails[0]!));
  await sweep(table, media);
  assert.equal((await seenRows()).length, before - 1, "nothing is remembered for people who left");
  await sweep(table, media, Date.now() + 91 * 86_400_000);
  assert.deepEqual((await send(ada, "GET", "a", "activity")).jsonBody.items, []);
  assert.ok(!(await rows()).some(({ rowKey }: { rowKey?: string }) => rowKey?.startsWith("e!")));
});

test("activity forgets photos and albums that are deleted for good, and never stops an action", { timeout: 60_000 }, async (t) => {
  const { table, media, addAlbum, call, send, upload, sweep, rows } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"]]);
  await addAlbum("b", [[ada, "Admin"], [bob, "Contributor"]]);
  // A membership from before this feature has no date, and its owner has not signed in.
  await table.createEntity({ partitionKey, rowKey: memberKey("a", carol.emails[0]!), kind: "membership", id: "old", name: "Carol",
    subject: "", email: carol.emails[0], albumId: "a", role: "Reader" });
  const older = (await send(ada, "GET", "a", "users")).jsonBody.items.find(({ id }: { id: string }) => id === "old");
  assert.deepEqual([older.pending, older.addedAt], [true, ""]);

  const entries = async (albumId = "a") => (await send(ada, "GET", albumId, "activity")).jsonBody.items
    .map(({ type, count }: { type: string; count?: number }) => [type, count]);
  const mentions = async (id: string) => (await rows()).filter((row: { rowKey?: string }) =>
    row.rowKey?.startsWith("e!a!") && JSON.stringify(row).includes(id.slice(0, 12))).length;
  const batch = crypto.randomUUID();
  const ids = [(await upload(bob, "a", batch, 0)).jsonBody.id, (await upload(bob, "a", batch, 1)).jsonBody.id];
  await upload(bob, "b", crypto.randomUUID());
  await call(ada, "DELETE", "a", ids[0]);
  await call(ada, "DELETE", "a", ids[1]);
  assert.deepEqual(await entries(), [["photos-binned", 2], ["photos-added", 2]]);
  assert.equal((await send(ada, "DELETE", "a", "bin", { recordId: ids[0] })).status, 200);
  assert.deepEqual(await entries(), [["photos-binned", 1], ["photos-added", 1]]);
  await sweep(table, media, Date.now() + 31 * 86_400_000);
  assert.deepEqual(await entries(), [], "the recycle bin was emptied");
  assert.equal(await mentions(ids[1]), 0);

  const working = table.submitTransaction.bind(table);
  table.submitTransaction = async (actions: [string, { rowKey: string }][]) => {
    if (actions.some(([, { rowKey }]) => rowKey.startsWith("e!"))) throw Object.assign(new Error("No room"), { statusCode: 500 });
    return working(actions);
  };
  const next = await upload(bob, "a", crypto.randomUUID());
  assert.equal(next.status, 201);
  assert.equal((await call(ada, "DELETE", "a", next.jsonBody.id)).status, 200);
  assert.equal((await send(ada, "POST", "a", "bin", { recordId: next.jsonBody.id, variant: "restore" })).status, 201);
  assert.equal((await send(ada, "POST", "a", "users", { body: { name: "Dora", email: "dora@example.com", role: "Reader" } })).status, 201);
  assert.equal((await call(carol, "GET", "a")).status, 200);
  assert.deepEqual(await entries(), []);
  table.submitTransaction = working;

  await call(ada, "DELETE", "a", next.jsonBody.id);
  await send(bob, "PUT", "a", "activity", { body: { seen: (await send(bob, "GET", "a", "activity")).jsonBody.latest } });
  assert.equal((await call(ada, "DELETE", "a", undefined, (await call(ada, "GET", "a")).jsonBody.etag)).status, 204);
  assert.ok(!(await rows()).some(({ rowKey = "", albumId }: { rowKey?: string; albumId?: string }) => /^[es]!/.test(rowKey) && albumId === "a"));
  assert.deepEqual(await entries("b"), [["photos-added", 1]]);
});
test("deleting a chosen cover returns the album to an automatic cover", { timeout: 60_000 }, async (t) => {
  const { addAlbum, call, upload, choose, album } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"]]);
  const cover = async () => { const { coverPhotoId, coverPosition } = await album("a"); return [coverPhotoId, coverPosition]; };
  const batch = crypto.randomUUID();
  const [second, third, fourth] = [
    (await upload(bob, "a", batch, 1)).jsonBody.id, (await upload(bob, "a", batch, 2)).jsonBody.id,
    (await upload(bob, "a", batch, 3)).jsonBody.id];

  assert.equal((await choose(ada, "a", third)).status, 200);
  assert.equal((await call(bob, "DELETE", "a", fourth)).jsonBody.album.coverPhotoId, third);
  assert.deepEqual(await cover(), [third, ""], "deleting another photo keeps the choice");
  assert.equal((await call(bob, "DELETE", "a", third)).jsonBody.album.coverPhotoId, second);
  assert.deepEqual(await cover(), [second, second.slice(0, 21)]);
  assert.equal((await choose(ada, "a", third)).status, 404, "a deleted photo cannot be chosen");
  const first = (await upload(bob, "a", batch, 0)).jsonBody.id;
  assert.deepEqual(await cover(), [first, first.slice(0, 21)], "the cover is automatic again");

  // Whichever request wins, a photo chosen while being deleted must not stay the cover.
  const [chosen, deleted] = await Promise.all([choose(ada, "a", second), call(bob, "DELETE", "a", second)]);
  assert.ok([200, 404].includes(chosen.status), JSON.stringify(chosen.jsonBody));
  assert.equal(deleted.status, 200);
  assert.deepEqual(await cover(), [first, first.slice(0, 21)]);

  assert.equal((await choose(ada, "a", first)).status, 200);
  assert.equal((await call(ada, "DELETE", "a", first)).jsonBody.album.coverPhotoId, null);
  assert.deepEqual(await cover(), ["", ""], "no photos remain");
  const next = (await upload(bob, "a", crypto.randomUUID())).jsonBody.id;
  assert.deepEqual(await cover(), [next, next.slice(0, 21)]);
});

test("album deletion is Admin-only, removes only that album and resumes interrupted cleanup", { timeout: 60_000 }, async (t) => {
  const { table, media, sweep, addAlbum, call, upload, album, rows, blobCount } = await deletionGallery(t);
  await addAlbum("a", [[ada, "Admin"], [bob, "Contributor"], [carol, "Reader"]]);
  await addAlbum("b", [[ada, "Admin"], [outsider, "Admin"]]);
  for (const index of [0, 1]) assert.equal((await upload(bob, "a", "11111111-1111-4111-8111-111111111111", index)).status, 201);
  const kept = (await upload(ada, "b", crypto.randomUUID())).jsonBody.id;
  const etag = (await album("a")).etag;
  for (const identity of [bob, carol, outsider]) assert.equal((await call(identity, "DELETE", "a", undefined, etag)).status, 403);
  assert.equal((await call(ada, "DELETE", "a")).status, 428);
  const binned = (await upload(bob, "a", crypto.randomUUID())).jsonBody.id;
  assert.equal((await call(bob, "DELETE", "a", binned)).status, 200);
  assert.equal((await call(ada, "DELETE", "a", undefined, etag)).status, 412, "an upload since loading needs a new confirmation");

  // An upload that is still storing files when the album goes must not survive it.
  const write = media.write;
  let deleting: Promise<{ status: number; jsonBody: { cleanupPending: boolean } }> | undefined;
  const remove = media.remove;
  let failures = 0;
  media.write = async (...args: unknown[]) => {
    await write(...args);
    if (deleting) return;
    media.remove = async () => { failures++; throw new Error("Storage offline"); };
    deleting = call(ada, "DELETE", "a", undefined, (await album("a")).etag);
    await deleting;
    media.remove = remove;
  };
  const late = await upload(bob, "a", crypto.randomUUID());
  media.write = write;
  // Bob's only album is gone, so either denial is correct; publishing is not.
  assert.ok([403, 404].includes(late.status), JSON.stringify(late));
  const result = await deleting!;
  assert.equal(result.status, 200);
  assert.deepEqual(result.jsonBody, { cleanupPending: true });
  assert.equal(failures, 3);
  assert.equal((await call(ada, "GET", "a")).status, 404);
  assert.equal((await call(ada, "PATCH", "a", undefined, "*")).status, 404);
  const lost = await call(bob, "GET", "b");
  assert.equal(lost.jsonBody.code, "no_membership");

  await sweep(table, media);
  const left = await rows();
  // Match whole key parts: album b's random batch ID can also start with "a".
  assert.deepEqual(left.filter((row) => row.albumId === "a" || /!a(!|$)/.test(String(row.rowKey))), []);
  assert.equal(await blobCount(), 3);
  assert.equal((await call(ada, "GET", "b", kept)).status, 200);

  const last = await call(ada, "DELETE", "b", undefined, (await album("b")).etag);
  assert.equal(last.status, 409);
  assert.equal(last.jsonBody.code, "last_album");
  await addAlbum("c", [[ada, "Admin"]]);
  const [b, c] = [(await album("b")).etag, (await album("c")).etag];
  const race = await Promise.all([call(ada, "DELETE", "b", undefined, b), call(ada, "DELETE", "c", undefined, c)]);
  assert.equal(race.filter(({ status }) => status === 204).length, 1, JSON.stringify(race));
  assert.equal((await rows()).filter((row) => row.kind === "album").length, 1);
});

test("cloud links delegate HTTPS read access to one blob and renew the signing key before expiry", async (t) => {
  const { BlobServiceClient } = require("@azure/storage-blob");
  const service = new BlobServiceClient("https://example.blob.core.windows.net");
  const now = Date.now();
  const issue = t.mock.method(service, "getUserDelegationKey", async (from: Date, to: Date) => ({
    signedObjectId: "test-identity", signedTenantId: "test-tenant", signedStartsOn: from, signedExpiresOn: to,
    signedService: "b", signedVersion: "2023-11-03", value: Buffer.alloc(32).toString("base64"),
  }));
  const media = require("./media").mediaStore(service);
  for (const variant of ["original", "preview", "thumbnail"]) {
    const url = new URL((await media.link("album/photo", variant)).url);
    assert.equal(url.pathname, `/photos/album/photo/${variant}`);
    assert.equal(url.searchParams.get("skoid"), "test-identity");
    assert.equal(url.searchParams.get("spr"), "https");
    assert.equal(url.searchParams.get("sp"), "r");
    assert.equal(url.searchParams.get("sr"), "b");
  }
  assert.equal(issue.mock.callCount(), 1);
  t.mock.method(Date, "now", () => now + 59 * 60_000);
  await media.link("album/photo", "preview");
  assert.equal(issue.mock.callCount(), 2);
});

test("HEIC preserves properties and applies container or EXIF orientation once, even after a failed decode", async () => {
  const { processPhoto } = require("./photos");
  const sharp = require("sharp");
  const corrupt = Buffer.from(heic);
  corrupt.fill(0, corrupt.indexOf("mdat") + 4);
  const exifOnly = Buffer.from(heic);
  exifOnly.write("free", exifOnly.indexOf("irot"));
  const [, ...photos] = await Promise.all([
    assert.rejects(processPhoto(corrupt), { status: 400, message: /Cannot decode/ }),
    processPhoto(heic), processPhoto(exifOnly),
  ]);
  for (const photo of photos) {
    assert.equal(photo.metadata.contentType, "image/heic");
    assert.deepEqual(JSON.parse(photo.metadata.properties), [
      ["Date taken", "2020-01-02 03:04"], ["Camera", "Acme Test"], ["Location", "0.00000, 0.00000"],
    ]);
    for (const [bytes, height] of [[photo.preview, 640], [photo.thumbnail, 512]] as const) {
      const info = await sharp(bytes).metadata();
      assert.deepEqual([info.format, info.width, info.height, info.exif], ["webp", height / 2, height, undefined]);
      const pixels = await sharp(bytes).raw().toBuffer();
      assert.ok(pixels[0] > 230 && pixels[2] < 20, "red at top");
      assert.ok(pixels.at(-3) < 20 && pixels.at(-1) > 230, "blue at bottom");
    }
  }
});

test("HEIC rejects over-limit headers, sequences and unsupported HEIF codecs", async () => {
  const { processPhoto } = require("./photos");
  const oversized = Buffer.from(heic);
  const dimensions = oversized.indexOf("ispe") + 8;
  oversized.writeUInt32BE(10000, dimensions);
  oversized.writeUInt32BE(5001, dimensions + 4);
  await assert.rejects(processPhoto(oversized), { status: 413, message: /50 megapixels/ });
  const sequence = Buffer.from(heic);
  sequence.write("msf1", sequence.indexOf("miaf"));
  await assert.rejects(processPhoto(sequence), { status: 415, message: /sequence/ });
  const avif = await require("sharp")({ create: { width: 10, height: 8, channels: 3, background: "blue" } }).avif().toBuffer();
  await assert.rejects(processPhoto(avif), { status: 415 });
});

test("image validation uses decoded content, enforces limits and never enlarges small photos", async () => {
  const { processPhoto } = require("./photos");
  const sharp = require("sharp");
  const image = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "green" } });
  for (const format of ["jpeg", "png", "webp"]) {
    const input = await image(12, 9).toFormat(format).toBuffer();
    const photo = await processPhoto(input);
    assert.equal(photo.metadata.contentType, `image/${format}`);
    for (const bytes of [photo.thumbnail, photo.preview]) {
      const info = await sharp(bytes).metadata();
      assert.deepEqual([info.width, info.height], [12, 9]);
    }
  }
  await assert.rejects(processPhoto(Buffer.from("not a jpg")), { status: 400 });
  await assert.rejects(processPhoto(await image(10, 10).gif().toBuffer()), { status: 415 });
  await assert.rejects(processPhoto(Buffer.alloc(25_000_001)), { status: 413 });
  const exact = Buffer.alloc(25_000_000);
  (await image(10000, 5000).jpeg().toBuffer()).copy(exact);
  assert.equal((await processPhoto(exact)).metadata.size, exact.length);
  await assert.rejects(processPhoto(await image(10000, 5001).jpeg().toBuffer()), { status: 413 });
});

test("EXIF is read with or without its prefix, and unreadable EXIF does not reject a decodable photo", async (t) => {
  const { processPhoto } = require("./photos");
  const sharp = require("sharp");
  const encode = (format: string): Promise<Buffer> => sharp({ create: { width: 12, height: 9, channels: 3, background: "green" } })
    .withExif({ IFD0: { Make: "Acme" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "1/1 30/1 0/1" } })
    .withMetadata({ orientation: 6 }).toFormat(format).toBuffer();
  const jpeg = await encode("jpeg");
  const prefixed: Buffer = (await sharp(jpeg).metadata()).exif;
  assert.deepEqual(prefixed.subarray(0, 6), exifPrefix);
  const webp = await encode("webp");
  const raw = webpWithExif(webp, prefixed.subarray(6));
  assert.equal((await sharp(raw).metadata()).exif.toString("latin1", 0, 4), "II*\0");
  const warn = t.mock.method(console, "warn", () => {});
  for (const [name, input] of Object.entries({
    jpeg, "raw WebP": raw, "prefixed WebP": webpWithExif(webp, prefixed), png: await encode("png"),
  })) {
    const photo = await processPhoto(input);
    assert.deepEqual(JSON.parse(photo.metadata.properties), [["Camera", "Acme"], ["Location", "51.50000, 1.50000"]], name);
    for (const bytes of [photo.thumbnail, photo.preview]) {
      const info = await sharp(bytes).metadata();
      assert.deepEqual([info.format, info.width, info.height, info.exif, info.orientation], ["webp", 9, 12, undefined, undefined], name);
    }
  }
  assert.equal(warn.mock.callCount(), 0);
  const unreadable = await processPhoto(webpWithExif(webp, Buffer.from("not TIFF data")));
  assert.equal(unreadable.metadata.properties, "[]");
  assert.equal(warn.mock.callCount(), 1);
  await assert.rejects(processPhoto(raw.subarray(0, 40)), { status: 400, message: /Cannot decode/ });
});

test("verifies real signed JWTs, expected issuer/origin and verified Clerk identities", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = {
    CLERK_JWT_KEY: publicKey.export({ format: "pem", type: "spki" }).toString(),
    CLERK_ISSUER: "https://clerk.example.com",
  };
  const token = (changes = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({
      iss: env.CLERK_ISSUER, azp: "http://localhost:3000", sub: "user_ada", sid: "sess_test",
      iat: now, nbf: now - 1, exp: now + 60, ...changes,
    })).toString("base64url");
    return `${header}.${payload}.${sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url")}`;
  };
  let user = {
    firstName: "Ada", lastName: "", primaryEmailAddressId: "primary",
    emailAddresses: [
      { id: "unverified", emailAddress: "fake@example.com", verification: { status: "unverified" } },
      { id: "primary", emailAddress: "ADA@example.com", verification: { status: "verified" } },
    ],
  };
  const auth = createAuthentication(env, ["http://localhost:3000"], { users: { getUser: async () => user } });
  const request = (jwt?: string) => ({ headers: new Headers(jwt ? { Authorization: `Bearer ${jwt}` } : {}) });
  assert.deepEqual((await auth(request(token()))).emails, ["ada@example.com"]);
  for (const jwt of [undefined, "invalid", `${token()}bad`, token({ exp: 1 }), token({ iss: "https://other.example.com" }), token({ azp: "https://other.example.com" })]) {
    await assert.rejects(auth(request(jwt)), (error: { status?: number }) => error.status === 401);
  }
  const native = createAuthentication({ ...env, CLERK_ALLOW_NATIVE: "true" }, ["http://localhost:3000"], { users: { getUser: async () => user } });
  for (const jwt of [token(), token({ azp: undefined })]) assert.equal((await native(request(jwt))).subject, "user_ada");
  await assert.rejects(auth(request(token({ azp: undefined }))), (error: { status?: number }) => error.status === 401);
  for (const changes of [{ azp: "https://other.example.com" }, { azp: "" }, { azp: null }, { exp: 1 }, { iss: "https://other.example.com" }, { sid: undefined }]) {
    await assert.rejects(native(request(token({ azp: undefined, ...changes }))), (error: { status?: number }) => error.status === 401, JSON.stringify(changes));
  }
  user = { ...user, emailAddresses: [] };
  for (const verify of [auth, native]) await assert.rejects(verify(request(token())), (error: { status?: number }) => error.status === 403);
});

test("a photo may arrive minutes after its token has expired, as long as the person is signed in", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = {
    CLERK_JWT_KEY: publicKey.export({ format: "pem", type: "spki" }).toString(), CLERK_ISSUER: "https://clerk.example.com",
  };
  let status = "active";
  let banned = false;
  const asked: string[] = [];
  const auth = createAuthentication(env, ["http://localhost:3000"], {
    users: { getUser: async () => ({ banned, emailAddresses: [{ emailAddress: "ada@example.com", verification: { status: "verified" } }] }) },
    sessions: { getSession: async (id: string) => { asked.push(id); return { status }; } },
  });
  /** What the check says to a request that arrives some seconds after its token has expired. */
  const send = async (seconds: number, method = "POST", params: object = { albumId: "a", resource: "photos" }) => {
    const exp = Math.floor(Date.now() / 1000) - seconds;
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const text = `${part({ alg: "RS256", typ: "JWT", kid: "test" })}.${part({
      iss: env.CLERK_ISSUER, azp: "http://localhost:3000", sub: "user_ada", sid: "sess_test", iat: exp - 60, nbf: exp - 70, exp,
    })}`;
    const jwt = `${text}.${sign("RSA-SHA256", Buffer.from(text), privateKey).toString("base64url")}`;
    return auth({ method, params, headers: new Headers({ Authorization: `Bearer ${jwt}` }) })
      .then(({ subject }: { subject: string }) => subject, (error: { status?: number }) => error.status);
  };
  assert.equal(await send(-30), "user_ada");
  assert.deepEqual(asked, []);
  assert.equal(await send(170), "user_ada");
  assert.deepEqual(asked, ["sess_test"]);
  assert.equal(await send(190), 401);
  for (const [method, params] of [
    ["GET", { albumId: "a", resource: "photos" }], ["PATCH", { albumId: "a", resource: "photos" }],
    ["DELETE", { albumId: "a", resource: "photos", recordId: "p" }], ["POST", { albumId: "a", resource: "bulk" }], ["POST", {}],
  ] as const) assert.equal(await send(30, method, params), 401, JSON.stringify([method, params]));
  banned = true;
  assert.equal(await send(30), 403);
  banned = false;
  status = "ended";
  assert.equal(await send(30), 401);
});

test("authentication outages and missing sessions fail explicitly without exposing secrets", async () => {
  const logs: unknown[] = [];
  const context = { error: (...args: unknown[]) => logs.push(args) };
  const { ApiError } = require("./gallery");
  const unauthenticated = createGalleryApi({ table: {}, authenticate: async () => { throw new ApiError(401, "Sign in."); } });
  assert.equal((await unauthenticated({}, context)).status, 401);
  const unavailable = createGalleryApi({ table: {}, authenticate: async () => { throw new Error("sensitive SDK details"); } });
  const result = await unavailable({}, context);
  assert.equal(result.status, 503);
  assert.equal(result.headers["Cache-Control"], "no-store");
  assert.doesNotMatch(JSON.stringify([result, logs]), /sensitive/);
  assert.equal(logs.length, 1);
});

test("fails closed for wrong-environment storage and authentication configuration", () => {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = {
    GALLERY_ENVIRONMENT: "local",
    CLERK_SECRET_KEY: "sk_test_example", CLERK_JWT_KEY: publicKey.export({ format: "pem", type: "spki" }).toString(), CLERK_ISSUER: "https://clerk.example.com",
    CLERK_AUTHORIZED_PARTIES: "http://localhost:3000",
  };
  assert.equal(configuration(env).mode, "local");
  assert.throws(() => configuration({ ...env, GALLERY_ENVIRONMENT: "production" }));
  assert.throws(() => configuration({ ...env, WEBSITE_SITE_NAME: "cloud" }));
  assert.throws(() => configuration({ ...env, CLERK_AUTHORIZED_PARTIES: "*" }));
  assert.throws(() => configuration({ ...env, CLERK_AUTHORIZED_PARTIES: "https://*.example.com" }));
  assert.throws(() => configuration({ ...env, CLERK_SECRET_KEY: "sk_live_wrong" }));
  assert.throws(() => configuration({ ...env, CLERK_ALLOW_NATIVE: "1" }), /CLERK_ALLOW_NATIVE/);
  const cloud = {
    ...env, GALLERY_ENVIRONMENT: "development", GALLERY_STORAGE_ACCOUNT: "testaccount",
    CLERK_AUTHORIZED_PARTIES: "https://preview.example.com",
  };
  assert.throws(() => configuration(cloud), /policy/);
  assert.equal(configuration({ ...cloud, GALLERY_POLICY_APPROVED: "true" }).mode, "development");
  const { galleryTable } = require("./storage");
  assert.throws(() => galleryTable(cloud), /managed identity/);
  const settings = { ...cloud, GALLERY_IDENTITY_CLIENT_ID: "00000000-0000-0000-0000-000000000001" };
  assert.equal(galleryTable(settings).tableName, "Mpga2Development");
  assert.equal(galleryTable({ ...settings, GALLERY_ENVIRONMENT: "production" }).tableName, "Mpga2Production");
  const { parameters } = require("../infra/gallery-parameters.cjs");
  const input = { ...settings, GALLERY_POLICY_APPROVED: "true", GROUP: "dev", APP_NAME: "dev-api",
    PRINCIPAL: "principal", ISSUER: env.CLERK_ISSUER, ORIGINS: "https://preview.example.com" };
  assert.deepEqual(parameters(input).origins.value, [input.ORIGINS]);
  for (const [value, allowed] of [[undefined, false], ["", false], ["false", false], ["true", true]]) {
    assert.equal(parameters({ ...input, CLERK_ALLOW_NATIVE: value }).allowNative.value, allowed);
    assert.equal(parameters({ ...input, GALLERY_PHOTO_SEARCH: value }).photoSearch.value, allowed);
  }
  assert.equal(parameters(input).globalAdminEmail.value, "");
  assert.equal(parameters({ ...input, GALLERY_GLOBAL_ADMIN_EMAIL: "a@example.com" }).globalAdminEmail.value, "a@example.com");
  assert.throws(() => parameters({ ...input, GALLERY_ENVIRONMENT: "production", RESET_CONFIRMATION: "RESET DEVELOPMENT" }), /confirmed/);
});
