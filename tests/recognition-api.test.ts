import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createRequire } from "node:module";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { TableClient } = require("@azure/data-tables");
const { createGalleryApi, partitionKey, albumKey, batchKey, memberKey, photoKey } = require("./gallery");
const { sweep } = require("./photos");
const { version } = require("./recognition");

const ada = { subject: "user_ada", name: "Ada", emails: ["ada@example.com"] };
const bob = { subject: "user_bob", name: "Bob", emails: ["bob@example.com"] };
const carol = { subject: "user_carol", name: "Carol", emails: ["carol@example.com"] };
const outsider = { subject: "user_outsider", name: "Outsider", emails: ["outsider@example.com"] };
type Identity = typeof ada;
type Area = { x: number; y: number; width: number; height: number };
type Options = { recordId?: string; variant?: string; body?: unknown; albumId?: string; store?: unknown; query?: string; etag?: string };
const batches = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
/** Ada uploaded the first and the last photo, Bob the second one. */
const photoIds = batches.map((batch, index) => `${String(index + 1).padStart(12, "0")}000000000-${batch}`);
const [photo, bobs, third] = photoIds;
const left: Area = { x: 0.1, y: 0.2, width: 0.2, height: 0.3 };
const right: Area = { x: 0.6, y: 0.2, width: 0.2, height: 0.3 };

/** Face data as devices calculate it: 128 numbers whose largest one is 127. */
function data(seed: number, largest = 127) {
  const numbers = Int8Array.from({ length: 128 }, (_, index) => (index * 7 * seed) % 100);
  numbers[seed % 128] = largest;
  return Buffer.from(numbers.buffer).toString("base64");
}

async function gallery(t: TestContext) {
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "Gallery", { allowInsecureConnection: true });
  await table.createTable();
  const media = { remove: async (_prefix: string) => {}, copy: async () => {} };
  const members: [string, Identity, string][] = [["a", ada, "Admin"], ["a", bob, "Contributor"], ["a", carol, "Reader"], ["b", outsider, "Admin"], ["b", ada, "Admin"]];
  for (const id of ["a", "b"]) {
    await table.createEntity({ partitionKey, rowKey: albumKey(id), id, kind: "album", title: id, photoCount: 3, coverPhotoId: "", revision: 0 });
  }
  for (const [albumId, { subject, name, emails: [email] }, role] of members) {
    await table.createEntity({ partitionKey, rowKey: memberKey(albumId, email), kind: "membership", id: `${albumId}-${name}`, albumId, subject, name, email, role });
  }
  for (const [index, id] of photoIds.entries()) {
    const { subject } = index === 1 ? bob : ada;
    await table.createEntity({ partitionKey, rowKey: batchKey("a", batches[index]), kind: "batch", subject });
    for (const albumId of ["a", "b"]) {
      await table.createEntity({ partitionKey, rowKey: photoKey(albumId, id), albumId, id, kind: "photo", state: "ready",
        name: "photo.jpg", blobPrefix: `${albumId}/${id}/x`, uploadedBy: subject, uploaderName: "Someone" });
    }
  }
  const send = async (identity: Identity, method: string, resource: string, { recordId, variant, body, albumId = "a", store = table, query = "", etag }: Options = {}) =>
    createGalleryApi({ table: store, media, authenticate: async () => identity })({
      method, params: { albumId, resource, recordId, variant }, headers: new Headers(etag ? { "if-match": etag } : {}),
      url: `http://localhost/api/albums/${albumId}/${resource}${query}`, text: async () => JSON.stringify(body),
    });
  const turn = (enabled: boolean, options: Options = {}, identity = ada) =>
    send(identity, "PUT", "recognition", { body: enabled ? { enabled, version } : { enabled }, ...options });
  const scan = (identity: Identity, recordId: string, faces: unknown, options: Options & { version?: string } = {}) =>
    send(identity, "PUT", "recognition", { recordId, body: { version: options.version ?? version, faces }, ...options });
  const read = async (identity = ada, albumId = "a") => (await send(identity, "GET", "recognition", { albumId })).jsonBody;
  /** The faces of a photo as `name or - (rejected names)`, from left to right. */
  const faces = async (recordId: string) => {
    const { items, people } = await read();
    const name = (id: string | null) => people.find((person: any) => person.id === id)?.name ?? "-";
    return (items.find(({ photoId }: any) => photoId === recordId)?.faces ?? []).sort((a: any, b: any) => a.area.x - b.area.x)
      .map((face: any) => name(face.personId) + (face.rejected.length ? ` (${face.rejected.map(name)})` : ""));
  };
  const refs = async (recordId: string) => (await read()).items.find(({ photoId }: any) => photoId === recordId).faces
    .sort((a: any, b: any) => a.area.x - b.area.x).map(({ id }: any) => ({ photoId: recordId, id }));
  const name = (identity: Identity, value: string, faces: unknown, options: Options = {}) =>
    send(identity, "POST", "recognition", { variant: "names", body: { name: value, faces }, ...options });
  const tags = async (recordId: string) => (await send(carol, "GET", "face-tags", { recordId })).jsonBody.items;
  const tag = (identity: Identity, recordId: string, name: string, area?: Area) =>
    send(identity, "POST", "face-tags", { recordId, body: { name, area, requestId: crypto.randomUUID() } });
  const rows = async (pattern = /^d!/) => {
    const found = [];
    for await (const row of table.listEntities()) if (pattern.test(row.rowKey)) found.push(row);
    return found;
  };
  return { table, media, send, turn, scan, read, faces, refs, name, tags, tag, rows };
}

test("an Admin turns recognition on, and only those who may correct it get face data", { timeout: 60_000 }, async (t) => {
  const { table, send, turn, scan, read, rows } = await gallery(t);
  const describe = async (identity: Identity, albumId = "a") => (await send(identity, "GET", "", { albumId })).jsonBody.recognition;
  assert.deepEqual(await describe(carol), { version, on: false }, "off by default");
  for (const [method, options] of [["GET", {}], ["GET", { variant: "pending" }]] as const) {
    assert.equal((await send(ada, method, "recognition", options)).jsonBody.code, "recognition_off");
  }
  assert.equal((await scan(ada, photo, [])).jsonBody.code, "recognition_off");

  for (const identity of [bob, carol, outsider]) assert.equal((await turn(true, {}, identity)).status, 403);
  assert.equal((await turn(true, { body: { enabled: true, version: "yunet-2023mar.sface-2021dec.1" } })).status, 409);
  assert.equal((await turn(true, { body: { enabled: true } })).jsonBody.code, "recognition_version");
  assert.deepEqual(await rows(), []);

  const answer = await turn(true);
  assert.deepEqual([answer.status, answer.jsonBody.album.recognition, answer.jsonBody.cleanupPending], [200, { version, on: true }, false]);
  assert.equal((await turn(true)).status, 200, "a repeated request changes nothing");
  assert.deepEqual([await describe(carol), await describe(outsider, "b")], [{ version, on: true }, { version, on: false }]);
  assert.equal(await describe(outsider), undefined, "outsiders learn nothing");

  // Contributors scan what they uploaded, and read everything to recognize the people in it.
  const pending = async (identity: Identity) => (await send(identity, "GET", "recognition", { variant: "pending" })).jsonBody;
  assert.deepEqual(await pending(ada), { items: photoIds, canScan: true });
  assert.deepEqual(await pending(bob), { items: [bobs], canScan: true });
  assert.equal((await scan(ada, photo, [{ area: left, data: data(1) }])).status, 200);
  assert.equal((await scan(bob, bobs, [])).status, 200);
  assert.equal((await scan(bob, third, [])).status, 403);
  assert.deepEqual((await read(bob)).items.map(({ photoId, faces }: any) => [photoId, faces.length]), [[photo, 1], [bobs, 0]]);
  assert.deepEqual((await pending(ada)).items, [third]);
  assert.deepEqual(await pending(bob), { items: [], canScan: true }, "everything Bob may scan is done");
  const row = await table.getEntity(partitionKey, memberKey("a", "carol@example.com"));
  await table.updateEntity({ ...row, role: "Contributor" });
  assert.deepEqual(await pending(carol), { items: [], canScan: false }, "Carol has not added anything yet");
  await table.updateEntity({ ...row, role: "Reader" });

  const [{ faces: [face] }] = (await read()).items;
  assert.deepEqual(face, { id: face.id, area: left, data: data(1), personId: null, rejected: [] });
  const before = await rows();
  const attempts = [
    ["GET", {}], ["GET", { variant: "pending" }], ["PUT", { body: { enabled: false } }],
    ["PUT", { recordId: photo, body: { version, faces: [] } }],
    ["POST", { variant: "names", body: { name: "Nora", faces: [{ photoId: photo, id: face.id }] } }],
    ["POST", { variant: "rejections", body: { personId: crypto.randomUUID(), faces: [{ photoId: photo, id: face.id }] } }],
  ] as const;
  for (const identity of [carol, outsider]) {
    for (const [method, options] of attempts) {
      const answer = await send(identity, method, "recognition", options);
      assert.equal(answer.status, 403);
      assert.doesNotMatch(JSON.stringify(answer.jsonBody), new RegExp(face.data.slice(0, 20).replaceAll("+", "\\+")));
    }
  }
  assert.deepEqual(await rows(), before);
  assert.doesNotMatch(JSON.stringify(before), /user_|@/, "nothing links a face to an account");
});

test("scans of other versions are refused and never read", { timeout: 60_000 }, async (t) => {
  const { table, send, turn, scan, read, name, refs, faces, rows } = await gallery(t);
  await turn(true);
  const old = "yunet-2023mar.sface-2021dec.0";
  const refused = await scan(ada, photo, [{ area: left, data: data(1) }], { version: old });
  assert.deepEqual([refused.status, refused.jsonBody.code], [409, "recognition_version"]);
  for (const faces of [
    undefined, [{}], [null], [{ area: left }], [{ area: left, data: "AAAA" }], [{ area: left, data: data(1, 90) }],
    [{ area: { ...left, x: 0.9 }, data: data(1) }], [{ area: left, data: data(1), name: "Nora" }],
    Array.from({ length: 91 }, () => ({ area: left, data: data(1) })),
  ]) assert.equal((await scan(ada, photo, faces)).status, 400);
  assert.equal((await rows()).length, 1);

  await scan(ada, photo, [{ area: left, data: data(1) }, { area: right, data: data(2) }]);
  assert.equal((await scan(ada, photo, [])).jsonBody.faces.length, 2, "a scanned photo is not scanned again");
  await name(ada, "Nora", [(await refs(photo))[0]]);
  const { people: [{ id: personId }] } = await read();
  await send(ada, "POST", "recognition", { variant: "rejections", body: { personId, faces: [(await refs(photo))[1]] } });

  // As if these rows had been written before an update of the models.
  for (const { rowKey } of (await rows()).filter(({ kind }) => kind !== "recognition")) {
    await table.updateEntity({ partitionKey, rowKey, version: old }, "Merge");
  }
  assert.deepEqual((await read()).items, []);
  assert.deepEqual((await send(ada, "GET", "recognition", { variant: "pending" })).jsonBody.items, photoIds);
  const again = await scan(ada, photo, [{ area: right, data: data(4) }, { area: left, data: data(3) }]);
  assert.equal(again.status, 200);
  assert.deepEqual(await faces(photo), ["Nora", "- (Nora)"], "names and rejections survive the new scan");
  assert.deepEqual([...new Set((await rows()).filter(({ kind }) => kind !== "recognition").map((row) => row.version))], [version]);
  assert.equal((await rows()).length, 4);
});

test("faces are named, rejected and corrected without touching names given by hand", { timeout: 60_000 }, async (t) => {
  const { send, turn, scan, faces, refs, name, tag, tags, rows, read } = await gallery(t);
  await turn(true);
  await scan(ada, photo, [{ area: left, data: data(1) }, { area: right, data: data(2) }]);
  await scan(bob, bobs, [{ area: left, data: data(1) }]);
  await tag(ada, photo, "Luka", { ...right, y: 0.15, height: 0.4 });
  await tag(bob, bobs, "Nora");
  assert.deepEqual(await faces(photo), ["-", "Luka"], "an area drawn by hand names the face it covers");

  // One name for a group of faces: a free one, one with a name, and one in a photo of somebody else.
  const all = [...await refs(photo), ...await refs(bobs)];
  const named = await name(bob, " nora ", all);
  assert.equal(named.status, 201);
  assert.deepEqual(named.jsonBody.items.map(({ status, reason }: any) => reason ?? status), ["named", "taken", "named"]);
  assert.equal(named.jsonBody.person.name, "Nora");
  assert.deepEqual([await faces(photo), await faces(bobs)], [["Nora", "Luka"], ["Nora"]]);
  assert.deepEqual((await tags(photo)).map(({ person, area }: any) => [person.name, area.x]), [["Luka", right.x], ["Nora", left.x]]);
  assert.deepEqual((await tags(bobs)).map(({ area }: any) => area), [left], "a mention gets the area instead of a second tag");
  assert.deepEqual((await rows(/^t!/)).map(({ source, state }) => `${source} ${state}`).sort(), ["manual confirmed", "manual confirmed", "recognition confirmed"]);
  assert.deepEqual((await name(ada, "Nora", all)).jsonBody.items.map(({ status }: any) => status), ["named", "skipped", "named"], "a repeated request");
  assert.equal((await rows(/^t!/)).length, 3);

  await scan(ada, third, [{ area: left, data: data(1) }]);
  const [face] = await refs(third);
  assert.equal((await name(ada, "Mira", [{ photoId: third, id: crypto.randomUUID() }])).jsonBody.items[0].reason, "gone");
  assert.deepEqual((await read()).people.map((person: any) => person.name).sort(), ["Luka", "Nora"], "a name nobody got is not added");
  const nora = (await read()).people.find((person: any) => person.name === "Nora").id;
  const reject = (identity: Identity, faces: unknown, personId = nora) =>
    send(identity, "POST", "recognition", { variant: "rejections", body: { personId, faces } });
  assert.equal((await reject(carol, [face])).status, 403);
  assert.deepEqual(await faces(third), ["-"]);
  assert.equal((await reject(bob, [face])).jsonBody.items[0].status, "rejected", "Contributors correct the photos of others, too");
  await reject(ada, [face]);
  assert.deepEqual(await faces(third), ["- (Nora)"]);
  assert.equal((await reject(ada, [face], crypto.randomUUID())).status, 404);
  assert.equal((await reject(ada, [])).status, 400);
  assert.equal((await reject(ada, [face, face])).status, 400);
  assert.equal((await name(ada, "", [face])).status, 400);

  // Whoever removes or changes a name must not get it suggested again. Merged people stay the same person.
  const tagOf = async (recordId: string, person: string) => (await tags(recordId)).find((item: any) => item.person.name === person).id;
  await send(ada, "DELETE", "face-tags", { recordId: photo, variant: await tagOf(photo, "Nora") });
  await send(ada, "PATCH", "face-tags", { recordId: photo, variant: await tagOf(photo, "Luka"), body: { name: "Tom" } });
  assert.deepEqual(await faces(photo), ["- (Nora)", "Tom"], "nobody is called Luka any more");
  await send(ada, "PATCH", "face-tags", { recordId: photo, variant: await tagOf(photo, "Tom"), body: { name: "Nora" } });
  await tag(ada, photo, "Tom");
  assert.deepEqual(await faces(photo), ["- (Nora)", "Nora"]);
  const { id: into } = (await tag(ada, third, "Ida")).jsonBody.items[0].person;
  await send(ada, "POST", "faces", { recordId: nora, variant: "merge", body: { into } });
  assert.deepEqual([await faces(photo), await faces(third)], [["- (Ida)", "Ida"], ["- (Ida)"]]);
});

test("faces follow an edited photo without a new scan, and return to their places after a revert", { timeout: 60_000 }, async (t) => {
  const { table, send, turn, scan, read, refs, name, tags, rows } = await gallery(t);
  await turn(true);
  await scan(ada, photo, [{ area: left, data: data(1) }, { area: right, data: data(2) }]);
  const [first, second] = await refs(photo);
  const edited = (edit: object | null, editVersion: number) => table.updateEntity({ partitionKey, rowKey: photoKey("a", photo),
    edit: edit ? JSON.stringify(edit) : "", editVersion, uprightWidth: 1600, uprightHeight: 1200 }, "Merge");
  const areas = async () => {
    const [{ editVersion, faces }] = (await read()).items;
    const area = (id: string) => faces.find((face: any) => face.id === id).area;
    return { editVersion, first: area(first.id), second: area(second.id) };
  };
  assert.deepEqual(await areas(), { editVersion: 0, first: left, second: right });

  // Turned to the right, the top right quarter shows only the first face.
  await edited({ turns: 1, angle: 0, brightness: 0, contrast: 0, saturation: 0, crop: { x: 0.5, y: 0, width: 0.5, height: 0.5 } }, 1);
  const shown = { x: 0, y: 0.2, width: 0.6, height: 0.4 };
  assert.deepEqual(await areas(), { editVersion: 1, first: shown, second: null });
  assert.deepEqual((await send(ada, "GET", "recognition", { variant: "pending" })).jsonBody.items.includes(photo), false);
  const { editVersion, faces } = (await scan(ada, photo, [])).jsonBody;
  assert.deepEqual([editVersion, faces.map(({ area }: any) => area?.x).sort()], [1, [0, undefined]], "a repeated scan answers with the same places");

  await name(ada, "Nora", [first, second]);
  assert.deepEqual((await rows(/^t!/)).map(({ x, y, width, height }) => ({ x, y, width, height })).sort((a, b) => a.x - b.x), [left, right]);
  assert.deepEqual((await tags(photo)).map(({ area }: any) => area), [shown]);
  assert.deepEqual((await read()).items[0].faces.map(({ personId }: any) => Boolean(personId)), [true, true]);

  // A name given by hand on the edited picture belongs to the same face.
  const [{ id }] = await tags(photo);
  await send(ada, "DELETE", "face-tags", { recordId: photo, variant: id });
  await send(ada, "POST", "face-tags", { recordId: photo, body: { name: "Ida", area: shown, requestId: crypto.randomUUID(), editVersion: 1 } });
  await edited(null, 2);
  assert.deepEqual(await areas(), { editVersion: 2, first: left, second: right });
  const { items: [item], people } = await read();
  const face = item.faces.find((candidate: any) => candidate.id === first.id);
  const names = (ids: string[]) => ids.map((personId) => people.find((person: any) => person.id === personId).name);
  assert.deepEqual([names([face.personId]), names(face.rejected)], [["Ida"], ["Nora"]]);
});

test("face data goes with its person, photo, album and when recognition is turned off", { timeout: 60_000 }, async (t) => {
  const { table, media, send, turn, scan, read, faces, refs, name, tag, rows } = await gallery(t);
  const inAlbum = async (albumId: string) => (await rows(new RegExp(`^d!!?${albumId}(!|$)`))).length;
  for (const albumId of ["a", "b"]) {
    await turn(true, { albumId });
    for (const recordId of photoIds) await scan(ada, recordId, [{ area: left, data: data(1) }, { area: right, data: data(2) }], { albumId });
  }
  assert.deepEqual([await inAlbum("a"), await inAlbum("b")], [10, 10]);

  // A person: only the faces with this name.
  await name(ada, "Nora", [(await refs(photo))[0], (await refs(bobs))[0]]);
  await tag(ada, bobs, "Luka", right);
  const nora = (await read()).people.find((person: any) => person.name === "Nora").id;
  await send(ada, "DELETE", "faces", { recordId: nora });
  assert.deepEqual([await faces(photo), await faces(bobs), await faces(third)], [["-"], ["Luka"], ["-", "-"]]);
  assert.deepEqual((await send(ada, "GET", "recognition", { variant: "pending" })).jsonBody.items, [], "the deleted faces are not found again");

  // The recycle bin keeps the data of a photo, permanent deletion does not.
  await send(ada, "DELETE", "photos", { recordId: bobs });
  assert.deepEqual((await read()).items.map(({ photoId }: any) => photoId), [photo, third], "nobody reads it from the bin");
  assert.equal(await inAlbum("a"), 8);
  await send(ada, "DELETE", "bin", { recordId: bobs });
  assert.equal(await inAlbum("a"), 6);

  // A photo that moves leaves its face data behind.
  const moved = await send(ada, "POST", "move", { body: { photoIds: [third], targetAlbumId: "b" } });
  assert.equal(moved.status, 201, JSON.stringify(moved.jsonBody));
  assert.equal(await inAlbum("a"), 3);

  // An interrupted deletion of a person is finished by the hourly cleanup.
  await name(ada, "Mira", [(await refs(photo))[0]]);
  const { people: [{ id: mira }] } = await read();
  const failing = new Proxy(table, { get: (target, key) => key === "deleteEntity" ? async () => { throw new Error("offline"); }
    : typeof target[key] === "function" ? target[key].bind(target) : target[key] });
  assert.equal((await send(ada, "DELETE", "faces", { recordId: mira, store: failing })).jsonBody.cleanupPending, true);
  assert.equal(await inAlbum("a"), 3);
  await sweep(table, media);
  assert.deepEqual([await inAlbum("a"), (await rows(/^[nt]!/)).filter(({ albumId }) => albumId === "a").length], [2, 0]);

  // Turned off: the data goes and the confirmed names stay.
  await tag(ada, photo, "Ida", left);
  const answer = await turn(false);
  assert.deepEqual([answer.jsonBody.cleanupPending, answer.jsonBody.album.recognition.on], [false, false]);
  assert.deepEqual([await inAlbum("a"), await inAlbum("b") >= 10], [0, true]);
  assert.deepEqual((await send(carol, "GET", "faces")).jsonBody.items.map((person: any) => person.name), ["Ida"]);
  assert.equal((await turn(false)).status, 200);
  await turn(true);
  assert.deepEqual((await read()).items, [], "turning it on again starts from nothing");

  const { etag } = await table.getEntity(partitionKey, albumKey("b"));
  assert.equal((await send(ada, "DELETE", "", { albumId: "b", etag })).status, 204);
  assert.deepEqual([await inAlbum("a"), await inAlbum("b")], [1, 0]);
});

test("an interrupted removal blocks scans until the cleanup has finished it", { timeout: 60_000 }, async (t) => {
  const { table, media, turn, scan, rows, read } = await gallery(t);
  await turn(true);
  await scan(ada, photo, [{ area: left, data: data(1) }]);
  // A scan that passed its checks before the removal began.
  let interrupted = false;
  const late = new Proxy(table, { get: (target, key) => key === "submitTransaction" ? async (changes: unknown[]) => {
    if (!interrupted) { interrupted = true; await turn(false); }
    return target.submitTransaction(changes);
  } : typeof target[key] === "function" ? target[key].bind(target) : target[key] });
  assert.equal((await scan(ada, third, [{ area: left, data: data(1) }], { store: late })).jsonBody.code, "recognition_off");
  assert.deepEqual(await rows(), []);

  await turn(true);
  await scan(ada, photo, [{ area: left, data: data(1) }]);
  const remove = (name: string) => new Proxy(table, { get: (target, key) => key === "deleteEntity" ||
    (key === "submitTransaction") ? async (changes: any) => {
      if (key === "submitTransaction" && !changes.some(([kind]: [string]) => kind === "delete")) return target.submitTransaction(changes);
      throw new Error(name);
    } : typeof target[key] === "function" ? target[key].bind(target) : target[key] });
  const answer = await turn(false, { store: remove("offline") });
  assert.deepEqual([answer.jsonBody.cleanupPending, answer.jsonBody.album.recognition.on], [true, false]);
  assert.equal((await rows()).length, 3);
  assert.equal((await scan(ada, third, [])).jsonBody.code, "recognition_off");
  await sweep(table, media);
  assert.deepEqual(await rows(), []);

  // Face data whose photo no longer exists goes with the cleanup too, for example after a lost response.
  await turn(true);
  await scan(ada, photo, [{ area: left, data: data(1) }]);
  await scan(ada, third, [{ area: left, data: data(1) }]);
  await table.deleteEntity(partitionKey, photoKey("a", third));
  await sweep(table, media);
  assert.deepEqual((await rows()).map(({ photoId }) => photoId).filter(Boolean), [photo, photo]);
  assert.equal((await read()).items.length, 1);
});

test("a removal that is still running spares an album that was turned on again", { timeout: 60_000 }, async (t) => {
  const { table, turn, scan, read, rows } = await gallery(t);
  for (const step of ["submitTransaction", "deleteEntity"]) {
    await turn(true);
    // Without faces, a scan has only the row that the same photo gets again after the next scan.
    await scan(ada, photo, []);
    let overtaken = false;
    const slow = new Proxy(table, { get: (target, key) => key === step ? async (...values: any[]) => {
      if (!overtaken && (key === "deleteEntity" || values[0].some(([kind]: [string]) => kind === "delete"))) {
        overtaken = true;
        await turn(false);
        assert.equal((await turn(true)).status, 200);
        assert.equal((await scan(ada, photo, [])).status, 200);
      }
      return target[key](...values);
    } : typeof target[key] === "function" ? target[key].bind(target) : target[key] });
    const answer = await turn(false, { store: slow });
    assert.deepEqual([overtaken, answer.jsonBody.album.recognition.on], [true, true], step);
    assert.deepEqual((await read()).items.map(({ photoId }: any) => photoId), [photo], step);
    assert.equal((await scan(ada, third, [])).status, 200, step);
    assert.deepEqual([(await turn(false)).jsonBody.album.recognition.on, await rows()], [false, []], step);
  }
});

test("large albums are read in parts that never split a photo", { timeout: 60_000 }, async (t) => {
  const { table, send, turn } = await gallery(t);
  await turn(true);
  const ids = Array.from({ length: 25 }, (_, index) => `${String(index + 10).padStart(12, "0")}000000000-${crypto.randomUUID()}`);
  await Promise.all(ids.map(async (id) => {
    await table.createEntity({ partitionKey, rowKey: photoKey("a", id), albumId: "a", id, kind: "photo", state: "ready", uploadedBy: ada.subject });
    await table.submitTransaction(Array.from({ length: 80 }, (_, index) => {
      const face = crypto.randomUUID();
      const row = { partitionKey, albumId: "a", photoId: id, version };
      return ["create", index ? { ...row, rowKey: `d!a!${id}!${face}`, kind: "face-data", id: face, ...left, data: data(1) }
        : { ...row, rowKey: `d!a!${id}!scan`, kind: "face-scan" }];
    }));
  }));
  const found: [string, number][] = [];
  let after = "";
  let parts = 0;
  do {
    const { items, next } = (await send(ada, "GET", "recognition", { query: after ? `?after=${after}` : "" })).jsonBody;
    found.push(...items.map(({ photoId, faces }: any) => [photoId, faces.length]));
    after = next;
    parts++;
  } while (after);
  assert.deepEqual(found, ids.map((id) => [id, 79]));
  assert.ok(parts > 1);
  const answer = await turn(false);
  assert.equal(answer.jsonBody.album.recognition.on, false);
});

test("a face remembers that it is not somebody of another album, for those who may see that person", { timeout: 60_000 }, async (t) => {
  const { table, media, send, turn, scan, read, refs, tag, rows } = await gallery(t);
  await turn(true);
  await scan(ada, photo, [{ area: left, data: data(1) }]);
  await send(ada, "POST", "face-tags", { albumId: "b", recordId: photo, body: { name: "Mia", requestId: crypto.randomUUID() } });
  await tag(ada, bobs, "Nora");
  const [{ id: mia }] = (await send(ada, "GET", "faces", { albumId: "b" })).jsonBody.items;
  const faces = await refs(photo);
  const reject = (identity: Identity, body: object) => send(identity, "POST", "recognition", { variant: "rejections", body: { faces, ...body } });
  const refused = await reject(bob, { albumId: "b", personId: mia });
  assert.equal(refused.status, 403);
  assert.deepEqual((await reject(bob, { albumId: "nowhere", personId: mia })).jsonBody, refused.jsonBody);
  assert.equal((await reject(ada, { albumId: "b", personId: crypto.randomUUID() })).status, 404);
  assert.equal((await reject(ada, { albumId: "b", personId: mia })).status, 201);
  const rejected = async (identity: Identity) => (await read(identity)).items[0].faces[0].rejected;
  assert.deepEqual(await rejected(ada), [mia]);
  assert.deepEqual(await rejected(bob), [], "Bob cannot open the other album");
  await reject(ada, { albumId: "a", personId: (await read()).people[0].id });
  assert.equal((await rejected(ada)).length, 2);
  await send(ada, "DELETE", "faces", { albumId: "b", recordId: mia });
  assert.equal((await rejected(ada)).length, 1);
  await sweep(table, media, Date.now());
  assert.equal((await rows(/^d!a!.*!(?!scan)/)).length, 1);
});