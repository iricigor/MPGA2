import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync, sign } from "node:crypto";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { TableClient } = require("@azure/data-tables");
const { createGalleryApi, partitionKey, albumKey, memberKey, photoPrefix } = require("./gallery");
const { configuration, createAuthentication } = require("./gallery-runtime");
const ada = { subject: "user_ada", name: "Ada", emails: ["ada@example.com"] };
const bob = { subject: "user_bob", name: "Bob", emails: ["bob@example.com"] };
const carol = { subject: "user_carol", name: "Carol", emails: ["carol@example.com"] };
const outsider = { subject: "user_outsider", name: "Outsider", emails: ["outsider@example.com"] };

test("Table APIs preserve access, transactions, pagination and ready-only metadata in Azurite", { timeout: 60_000 }, async (t) => {
  const socket = createServer();
  await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  const key = Buffer.alloc(32, 7).toString("base64");
  const emulator = spawn(process.execPath, [
    fileURLToPath(new URL("../api/node_modules/azurite/dist/src/table/main.js", import.meta.url)),
    "--tableHost", "127.0.0.1", "--tablePort", String(port), "--inMemoryPersistence", "--silent", "--skipApiVersionCheck",
  ], { env: { ...process.env, AZURITE_ACCOUNTS: `local:${key}` }, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  emulator.stdout.on("data", (data) => { logs += data; });
  emulator.stderr.on("data", (data) => { logs += data; });
  t.after(async () => {
    if (emulator.exitCode === null) {
      const exited = new Promise<void>((resolve) => emulator.once("exit", () => resolve()));
      emulator.kill();
      await exited;
    }
  });
  const connection = `DefaultEndpointsProtocol=http;AccountName=local;AccountKey=${key};TableEndpoint=http://127.0.0.1:${port}/local;`;
  const table = TableClient.fromConnectionString(connection, "Mpga2LocalTest", {
    allowInsecureConnection: true, retryOptions: { maxRetries: 0 },
  });
  let started = false;
  for (let attempt = 0; attempt < 300; attempt++) {
    if (emulator.exitCode !== null) assert.fail(logs);
    try { await table.createTable(); started = true; break; }
    catch (error) {
      if (!(error instanceof Error)) throw error;
      if (!error.message.includes("ECONNREFUSED")) throw error;
      await delay(100);
    }
  }
  assert.ok(started, logs);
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
  assert.equal(initial.length, 3);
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
  assert.equal(await seedDeployment({ ...devEnv, RESET_CONFIRMATION: "RESET DEVELOPMENT" }, () => dev), true);
  const remaining = [];
  for await (const row of dev.listEntities()) remaining.push(row.kind);
  assert.deepEqual(remaining.sort(), ["album", "bootstrap", "membership"]);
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
  user = { ...user, emailAddresses: [] };
  await assert.rejects(auth(request(token())), (error: { status?: number }) => error.status === 403);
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
  const { parameters } = require("../scripts/gallery-parameters.cjs");
  const input = { ...settings, GALLERY_POLICY_APPROVED: "true", GROUP: "dev", APP_NAME: "dev-api",
    PRINCIPAL: "principal", ISSUER: env.CLERK_ISSUER, ORIGINS: "https://preview.example.com" };
  assert.deepEqual(parameters(input).origins.value, [input.ORIGINS]);
  assert.throws(() => parameters({ ...input, GALLERY_ENVIRONMENT: "production", RESET_CONFIRMATION: "RESET DEVELOPMENT" }), /confirmed/);
});
