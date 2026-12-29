import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { noEdit, sourceArea, type PhotoEdit } from "../api/edit-math.mjs";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const sharp = require("sharp");
const { TableClient } = require("@azure/data-tables");
const { BlobServiceClient } = require("@azure/storage-blob");
const { createGalleryApi, albumKey, memberKey, partitionKey, photoKey } = require("./gallery");
const { mediaStore } = require("./media");
const { renderEdit } = require("./edits");
const { processPhoto, sweep } = require("./photos");

const person = (name: string) => ({ subject: `user_${name.toLowerCase()}`, name, emails: [`${name.toLowerCase()}@example.com`] });
const [ada, bob, carol, dora] = ["Ada", "Bob", "Carol", "Dora"].map(person);
type Person = typeof ada;
const lighter: PhotoEdit = { ...noEdit, brightness: 30 };
const cropped: PhotoEdit = { ...noEdit, turns: 1, crop: { x: 0, y: 0.5, width: 1, height: 0.5 } };

/** A picture in which every place has another color, so that a wrong turn or crop shows. */
function picture(width: number, height: number) {
  const pixels = Buffer.alloc(width * height * 3);
  for (let at = 0, y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixels[at++] = x * 255 / width;
    pixels[at++] = y * 255 / height;
    pixels[at++] = ((x >> 4) + (y >> 4)) % 2 ? 200 : 40;
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } });
}

/** The largest and the average difference between two pictures of the same size. */
async function difference(first: Buffer, second: Buffer) {
  const [a, b] = await Promise.all([first, second].map((file) => sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  assert.deepEqual([a.info.width, a.info.height], [b.info.width, b.info.height]);
  let [most, sum] = [0, 0];
  for (const [at, value] of a.data.entries()) {
    const step = Math.abs(value - b.data[at]);
    most = Math.max(most, step);
    sum += step;
  }
  return { most, average: sum / a.data.length };
}

/** Ada manages album "a", in which Bob contributes and Carol reads. Ada and Bob also use album "b". */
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
  for (const [albumId, identity, role] of [["a", ada, "Admin"], ["a", bob, "Contributor"], ["a", carol, "Reader"], ["b", ada, "Admin"], ["b", bob, "Contributor"], ["b", dora, "Admin"]] as const) {
    await table.createEntity({ partitionKey, rowKey: memberKey(albumId, identity.emails[0]), kind: "membership", id: `${albumId}-${identity.name}`,
      subject: identity.subject, name: identity.name, email: identity.emails[0], albumId, role });
  }
  type Options = { recordId?: string; variant?: string; body?: unknown; etag?: string };
  const send = async (identity: Person, method: string, albumId: string, resource?: string, { recordId, variant, body, etag }: Options = {}) =>
    createGalleryApi({ table, media, authenticate: async () => identity })({
      method, params: { albumId, resource, recordId, variant }, headers: new Headers(etag ? { "If-Match": etag } : {}),
      url: `http://localhost/api/albums/${albumId}/${resource}`, text: async () => JSON.stringify(body),
    }, { error: () => {} });
  const upload = async (identity: Person, file: Buffer, albumId = "a") => {
    const result = await createGalleryApi({ table, media, authenticate: async () => identity })({
      method: "POST", params: { albumId, resource: "photos" }, headers: new Headers({ "X-Photo-Name": "photo.jpg" }),
      url: `http://localhost/api/albums/${albumId}/photos?batch=${crypto.randomUUID()}&index=0`, arrayBuffer: async () => file,
    });
    assert.equal(result.status, 201, JSON.stringify(result.jsonBody));
    return result.jsonBody.id as string;
  };
  const edit = (identity: Person, recordId: string, version: number, steps: unknown, albumId = "a") =>
    send(identity, "PUT", albumId, "photos", { recordId, variant: "edit", body: { version, edit: steps } });
  const photo = async (id: string, albumId = "a", identity = ada) =>
    (await send(identity, "GET", albumId, "photos")).jsonBody.items.find((item: { id: string }) => item.id === id);
  const file = async (recordId: string, variant: string, albumId = "a", resource = "photos") => {
    const { status, jsonBody } = await send(ada, "GET", albumId, resource, { recordId, variant });
    assert.equal(status, 200, JSON.stringify(jsonBody));
    return Buffer.from(await (await fetch(jsonBody.url)).arrayBuffer());
  };
  const rows = async (pattern = /^v!/) => {
    const found = [];
    for await (const row of table.listEntities()) if (pattern.test(row.rowKey)) found.push(row);
    return found;
  };
  const files = async (prefix = "") => {
    const found: string[] = [];
    for await (const { name } of media.files()) if (name.startsWith(prefix)) found.push(name);
    return found.sort();
  };
  return { table, media, send, upload, edit, photo, file, rows, files };
}

/** Later than any link that was handed out today: the hourly cleanup finds everything that was left behind. */
const later = () => Date.now() + 2 * 3600_000;

test("an edit is for everybody, builds on the original and can be reverted without a trace", { timeout: 60_000 }, async (t) => {
  const { table, media, upload, edit, photo, file, rows, files, send } = await gallery(t);
  // The camera stored this portrait lying down.
  const original = await picture(320, 200).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
  const id = await upload(bob, original);
  const [before, preview, thumbnail, stored] = [await photo(id), await file(id, "preview"), await file(id, "thumbnail"), await files()];
  assert.deepEqual([before.edit, before.editVersion, before.shownWidth], [null, 0, undefined]);
  assert.deepEqual(await file(id, "unedited"), preview);

  const first = await edit(bob, id, 0, cropped);
  assert.equal(first.status, 200, JSON.stringify(first.jsonBody));
  assert.deepEqual([first.jsonBody.album.editPhotos, first.jsonBody.album.coverVersion], [true, 1]);
  const seen = await photo(id, "a", carol);
  assert.deepEqual(first.jsonBody.photo, await photo(id, "a", bob));
  assert.deepEqual([seen.edit, seen.editVersion, seen.shownWidth, seen.shownHeight], [cropped, 1, 320, 100]);
  assert.deepEqual([seen.width, seen.height, seen.uploadedAt, seen.capturedAt], [before.width, before.height, before.uploadedAt, before.capturedAt]);
  const expected = await sharp(await sharp(original).autoOrient().rotate(90).png().toBuffer()).extract({ left: 0, top: 100, width: 320, height: 100 }).webp({ quality: 85 }).toBuffer();
  assert.equal((await difference(await file(id, "preview"), expected)).most, 0);
  assert.notDeepEqual(await file(id, "thumbnail"), thumbnail);
  assert.deepEqual([await file(id, "unedited"), await file(id, "original")], [preview, original]);
  assert.deepEqual(await rows(), [], "a first edit replaces nothing");
  const link = (await send(carol, "GET", "a", "photos", { recordId: id, variant: "preview" })).jsonBody.url;

  // The second edit starts from the original again, not from the first one.
  assert.equal((await edit(ada, id, 1, lighter)).status, 200);
  const twice = await file(id, "preview");
  assert.equal((await difference(twice, (await renderEdit(original, lighter)).preview)).most, 0);
  assert.equal((await fetch(link)).status, 200, "a link that somebody has just received still works");
  await sweep(table, media, later());
  assert.equal((await fetch(link)).status, 404);
  assert.equal((await files()).length, stored.length + 2);
  assert.deepEqual(await rows(), []);

  // Steps without effect are the same as none.
  const reverted = await edit(bob, id, 2, noEdit);
  assert.equal(reverted.status, 200, JSON.stringify(reverted.jsonBody));
  assert.deepEqual([reverted.jsonBody.photo.edit, reverted.jsonBody.photo.editVersion, reverted.jsonBody.album.coverVersion], [null, 3, 3]);
  assert.deepEqual(await photo(id), { ...before, editVersion: 3 });
  assert.deepEqual([await file(id, "preview"), await file(id, "thumbnail"), await file(id, "original")], [preview, thumbnail, original]);
  await sweep(table, media, later());
  assert.deepEqual([await files(), await rows()], [stored, []]);
});

test("only people with the right to do so edit, and nobody overwrites what they have not seen", { timeout: 60_000 }, async (t) => {
  const { upload, edit, photo, send, files, rows } = await gallery(t);
  const file = await picture(40, 30).jpeg().toBuffer();
  const [adas, bobs] = [await upload(ada, file), await upload(bob, file)];
  assert.equal((await edit(carol, bobs, 0, lighter)).status, 403);
  assert.equal((await edit(bob, adas, 0, lighter)).status, 403);
  assert.equal((await edit(dora, adas, 0, lighter)).status, 403, "not a member");
  assert.equal((await edit(ada, adas, 0, lighter, "b")).status, 404, "another album");
  for (const steps of [undefined, "none", [], {}, { ...lighter, angle: 46 }, { ...lighter, angle: 1.5 }, { ...lighter, turns: 4 }, { ...lighter, contrast: "3" },
    { ...lighter, sepia: 1 }, { ...lighter, crop: { x: 0.5, y: 0, width: 0.6, height: 1 } }, { ...lighter, crop: { x: 0, y: 0, width: 0.01, height: 1 } }, { ...lighter, crop: null }]) {
    assert.equal((await edit(ada, bobs, 0, steps)).status, 400, JSON.stringify(steps));
  }
  assert.equal((await edit(ada, bobs, -1, lighter)).status, 400);

  assert.equal((await edit(ada, bobs, 0, lighter)).status, 200);
  assert.equal((await edit(ada, bobs, 0, lighter)).jsonBody.photo.editVersion, 1, "a repeated request after a lost response");
  const refused = await edit(bob, bobs, 0, cropped);
  assert.deepEqual([refused.status, refused.jsonBody.code], [412, "photo_edited"]);
  assert.equal((await edit(bob, bobs, 0, null)).status, 412);
  assert.deepEqual((await photo(bobs)).edit, lighter);

  const stored = await files();
  const [one, two] = await Promise.all([edit(ada, bobs, 1, cropped), edit(bob, bobs, 1, { ...cropped, turns: 3 })]);
  assert.deepEqual([one.status, two.status].sort(), [200, 412]);
  assert.equal((await files()).length, stored.length + 2, "the files of the refused edit are gone");
  assert.deepEqual((await rows()).map(({ state }) => state), ["replaced"]);
  await send(bob, "DELETE", "a", "photos", { recordId: bobs });
  assert.equal((await edit(bob, bobs, 2, lighter)).status, 404, "in the bin");
});

test("editing a cover resets only its framing and invalidates an open adjustment without changing the original", { timeout: 60_000 }, async (t) => {
  const { upload, send, edit, file } = await gallery(t);
  const original = await picture(200, 320).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const cover = await upload(ada, original);
  const other = await upload(ada, original);
  const snapshot = () => send(ada, "GET", "a", "cover-framing").then(({ jsonBody }) => jsonBody);
  const save = (base: { photoId: string; editVersion: number; etag: string }, focus: unknown) =>
    send(ada, "PUT", "a", "cover-framing", { etag: base.etag,
      body: { photoId: base.photoId, editVersion: base.editVersion, focus } });
  assert.equal((await save(await snapshot(), { x: 0.1, y: 0.2 })).status, 200);
  await edit(ada, other, 0, lighter);
  assert.deepEqual((await snapshot()).framing, { x: 0.1, y: 0.2, mode: "manual" });
  const stale = await snapshot();
  await edit(ada, cover, 0, cropped);
  assert.equal((await save(stale, { x: 1, y: 1 })).status, 412);
  assert.deepEqual((await snapshot()).framing, { x: 0.5, y: 0.5, mode: "automatic" });
  assert.deepEqual(await file(cover, "original"), original);
  assert.equal((await save(await snapshot(), { x: 1, y: 0 })).status, 200);
  await edit(ada, cover, 1, null);
  assert.deepEqual((await snapshot()).framing, { x: 0.5, y: 0.5, mode: "automatic" });
});

test("a save that fails leaves the old picture and no files", { timeout: 60_000 }, async (t) => {
  t.mock.method(console, "error", () => {});
  const { table, media, upload, edit, photo, file, files, rows } = await gallery(t);
  const id = await upload(ada, await picture(40, 30).jpeg().toBuffer());
  await edit(ada, id, 0, lighter);
  const [before, preview, stored] = [await photo(id), await file(id, "preview"), await files()];
  const unchanged = async () => {
    assert.deepEqual([await photo(id), await file(id, "preview")], [before, preview]);
  };
  const { read, write, remove } = media;
  media.read = async () => Buffer.from("not a photo");
  assert.equal((await edit(ada, id, 1, cropped)).status, 503);
  Object.assign(media, { read, write: (prefix: string, variant: string, ...rest: unknown[]) =>
    variant === "thumbnail" ? Promise.reject(new Error("Storage offline")) : write(prefix, variant, ...rest) });
  assert.equal((await edit(ada, id, 1, cropped)).status, 503);
  await unchanged();
  assert.deepEqual([await files(), await rows()], [stored, []]);

  // When even cleaning up fails, the hourly cleanup does it.
  media.remove = async () => { throw new Error("Storage offline"); };
  assert.equal((await edit(ada, id, 1, cropped)).status, 503);
  Object.assign(media, { write, remove });
  assert.deepEqual([(await files()).length, (await rows()).length], [stored.length + 1, 1]);
  await unchanged();
  await sweep(table, media, later());
  assert.deepEqual([await files(), await rows()], [stored, []]);

  // The save was stored, but the answer of the storage got lost.
  const submit = table.submitTransaction.bind(table);
  table.submitTransaction = async (actions: unknown) => {
    table.submitTransaction = submit;
    await submit(actions);
    throw Object.assign(new Error("Precondition failed"), { statusCode: 412 });
  };
  assert.equal((await edit(ada, id, 1, cropped)).jsonBody.photo.editVersion, 2);
  assert.equal((await sharp(await file(id, "preview")).metadata()).width, 30);
  await sweep(table, media, later());
  assert.deepEqual([(await files()).length, await rows()], [stored.length, []]);
});

test("an edit moves along and goes to the bin with its photo, and is deleted with it", { timeout: 60_000 }, async (t) => {
  const { table, media, send, upload, edit, photo, file, files, rows } = await gallery(t);
  const original = await picture(80, 40).jpeg().toBuffer();
  const [id, stays, last] = [await upload(ada, original), await upload(ada, original), await upload(ada, original)];
  await edit(ada, id, 0, lighter);
  await edit(ada, id, 1, cropped);
  const [before, edited, unedited] = [await photo(id), await file(id, "preview"), await file(id, "unedited")];
  assert.equal((await rows()).length, 1);

  const moved = await send(ada, "POST", "a", "move", { body: { photoIds: [id], targetAlbumId: "b" } });
  const { newId } = moved.jsonBody.items[0];
  const after = await photo(newId, "b");
  assert.deepEqual([after.edit, after.editVersion, after.shownWidth, after.shownHeight], [before.edit, before.editVersion, before.shownWidth, before.shownHeight]);
  assert.deepEqual([await file(newId, "preview", "b"), await file(newId, "unedited", "b"), await file(newId, "original", "b")], [edited, unedited, original]);
  assert.equal((await files("b/")).length, 5);
  assert.deepEqual([(await files(`a/${id}/`)), await rows()], [[], []]);
  assert.equal((await edit(ada, newId, 2, null, "b")).status, 200);
  assert.deepEqual(await file(newId, "preview", "b"), unedited);

  // In the bin it looks as it did in the album, also after it comes back.
  await edit(ada, stays, 0, lighter);
  await edit(ada, stays, 1, cropped);
  await send(ada, "DELETE", "a", "photos", { recordId: stays });
  assert.deepEqual(await file(stays, "preview", "a", "bin"), edited);
  assert.equal((await send(ada, "POST", "a", "bin", { recordId: stays, variant: "restore" })).status, 201);
  assert.deepEqual((await photo(stays))?.edit, cropped);
  await send(ada, "DELETE", "a", "photos", { recordId: stays });
  await send(ada, "DELETE", "a", "bin", { recordId: stays });
  assert.deepEqual([await files(`a/${stays}/`), (await rows()).filter(({ photoId }) => photoId === stays)], [[], []]);

  await edit(ada, last, 0, lighter);
  await edit(ada, last, 1, cropped);
  const { etag } = (await send(ada, "GET", "a")).jsonBody;
  const removal = await createGalleryApi({ table, media, authenticate: async () => ada })({
    method: "DELETE", params: { albumId: "a" }, headers: new Headers({ "If-Match": etag }), url: "http://localhost/api/albums/a", text: async () => "",
  });
  assert.equal(removal.status, 204, "nothing is left to clean up");
  await sweep(table, media, later());
  assert.deepEqual([await files("a/"), await rows(/^v!a!/)], [[], []]);
});

test("faces stay where they are in the photo and are shown where they are in the picture", { timeout: 60_000 }, async (t) => {
  const { table, send, upload, edit, rows } = await gallery(t);
  const id = await upload(bob, await picture(200, 100).jpeg().toBuffer());
  const face = { x: 0.1, y: 0.2, width: 0.1, height: 0.2 };
  const tag = (name: string, area?: unknown, editVersion?: number, requestId = crypto.randomUUID()) =>
    send(bob, "POST", "a", "face-tags", { recordId: id, body: { name, area, requestId, ...(editVersion === undefined ? {} : { editVersion }) } });
  const tags = async () => (await send(carol, "GET", "a", "face-tags", { recordId: id })).jsonBody.items
    .map(({ person, area, hidden }: any) => [person.name, area, ...(hidden ? ["hidden"] : [])]);
  const faces = async () => (await send(carol, "GET", "a", "faces")).jsonBody.items.map((item: any) => [item.name, item.photoCount, item.face?.area ?? null]);
  await tag("Nora", face);
  const stored = async () => (await rows(/^t!/)).map(({ x, y, width, height }) => ({ x, y, width, height }));

  // A quarter turn to the right, and then only the lower half of it.
  await edit(bob, id, 0, { ...cropped, crop: { x: 0, y: 0, width: 1, height: 0.5 } });
  assert.deepEqual(await tags(), [["Nora", { x: 0.6, y: 0.2, width: 0.2, height: 0.2 }]]);
  assert.deepEqual(await faces(), [["Nora", 1, { x: 0.6, y: 0.2, width: 0.2, height: 0.2 }]]);
  const auto = (await send(ada, "GET", "a", "cover-framing")).jsonBody.automatic;
  assert.ok(Math.abs(auto.x - 0.7) < 0.00001 && Math.abs(auto.y - 0.3) < 0.00001,
    "automatic framing uses the confirmed face in the edited orientation");
  const [person] = (await send(carol, "GET", "a", "faces")).jsonBody.items;
  assert.equal(person.face.editVersion, 1, "clients load the version of the picture that the area belongs to");
  assert.deepEqual(await stored(), [face]);

  // Faces that are marked on the edited picture are stored for the unedited one.
  const drawn = { x: 0.1, y: 0.5, width: 0.2, height: 0.2 };
  assert.equal((await tag("Luka", drawn, 1)).status, 201);
  assert.equal((await tag("Luka", drawn, 1)).jsonBody.items.length, 2, "the same face twice");
  assert.deepEqual((await tags()).find(([name]: string[]) => name === "Luka"), ["Luka", drawn]);
  const lukas = sourceArea({ width: 200, height: 100 }, { ...cropped, crop: { x: 0, y: 0, width: 1, height: 0.5 } }, drawn);
  assert.deepEqual((await stored()).find(({ x }) => x !== face.x), lukas);
  const refused = await tag("Ema", drawn, 0);
  assert.deepEqual([refused.status, refused.jsonBody.code], [412, "photo_edited"]);
  assert.equal((await tag("Ema", undefined, 0)).status, 201, "a name without a face fits every version");

  // A new name for a box that did not move leaves the box alone; a box that moved is converted.
  const items = (await send(bob, "GET", "a", "face-tags", { recordId: id })).jsonBody.items;
  const nora = items.find((item: any) => item.person.name === "Nora");
  const change = (body: unknown) => send(bob, "PATCH", "a", "face-tags", { recordId: id, variant: nora.id, body });
  assert.equal((await change({ name: "Nora S.", area: nora.area, editVersion: 0 })).status, 200);
  assert.ok((await stored()).some((area) => JSON.stringify(area) === JSON.stringify(face)));
  assert.equal((await change({ area: { ...nora.area, y: 0.1 }, editVersion: 0 })).status, 412);
  assert.equal((await change({ area: { ...nora.area, y: 0.1 }, editVersion: 1 })).status, 200);
  assert.ok((await stored()).some((area) => JSON.stringify(area) === JSON.stringify({ ...face, x: 0.05 })));

  // Cropped out, but not forgotten.
  await edit(bob, id, 1, cropped);
  assert.deepEqual((await tags()).toSorted(), [["Ema", null], ["Luka", null, "hidden"], ["Nora S.", null, "hidden"]]);
  assert.deepEqual((await send(ada, "GET", "a", "cover-framing")).jsonBody.automatic, { x: 0.5, y: 0.5, mode: "automatic" });
  assert.deepEqual((await faces()).map(([name, count, area]: any) => [name, count, area]).toSorted(), [["Ema", 1, null], ["Luka", 1, null], ["Nora S.", 1, null]]);
  await edit(bob, id, 2, null);
  assert.deepEqual((await tags()).toSorted(), [["Ema", null], ["Luka", lukas], ["Nora S.", { ...face, x: 0.05 }]]);
  assert.ok(await table.getEntity(partitionKey, photoKey("a", id)));
});

test("every camera orientation is edited as it is seen", async () => {
  for (let orientation = 1; orientation <= 8; orientation++) {
    const file = await picture(300, 200).withMetadata({ orientation }).jpeg({ quality: 95 }).toBuffer();
    const upright = await sharp(file).autoOrient().png().toBuffer();
    const { width, height } = await sharp(upright).metadata();
    const same = await renderEdit(file, noEdit);
    assert.deepEqual(same.upright, { width, height });
    assert.equal((await difference(same.preview, (await processPhoto(file)).preview)).most, 0, `orientation ${orientation}`);

    const { preview, size } = await renderEdit(file, { ...noEdit, angle: 10 });
    const turned = sharp(await sharp(upright).rotate(10, { background: "red" }).png().toBuffer());
    const around = await turned.metadata();
    const expected = await turned.extract({ left: Math.round((around.width - size.width) / 2), top: Math.round((around.height - size.height) / 2), ...size }).webp({ quality: 85 }).toBuffer();
    assert.ok((await difference(preview, expected)).average < 5, `orientation ${orientation}: straightened, and without empty corners`);
  }
});

test("a HEIC photo and one of 50 megapixels are edited from the original", { timeout: 60_000 }, async () => {
  const heic = await readFile(new URL("synthetic.heic", import.meta.url));
  assert.equal((await difference((await renderEdit(heic, noEdit)).preview, (await processPhoto(heic)).preview)).most, 0);

  const large = await sharp({ create: { width: 8660, height: 5770, channels: 3, background: "#456" } }).withMetadata({ orientation: 8 }).jpeg().toBuffer();
  const { upright, size, preview } = await renderEdit(large, { ...noEdit, turns: 3, angle: -30, contrast: 20 });
  assert.deepEqual([upright, Math.max(size.width, size.height)], [{ width: 5770, height: 8660 }, 2048]);
  assert.deepEqual((({ width, height }) => ({ width, height }))(await sharp(preview).metadata()), size);
  // A small part of it comes in its full detail, not from the preview.
  assert.deepEqual((await renderEdit(large, { ...noEdit, crop: { x: 0.5, y: 0.5, width: 0.2, height: 0.2 } })).size, { width: 1154, height: 1732 });
});
