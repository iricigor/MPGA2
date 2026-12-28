import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { GalleryApiError } from "../src/gallery-api.ts";
import { createPacker, zipName, zipNames, zipParts, ZipWriteError } from "../src/photo-zip.ts";
import type { Photo } from "../src/store.ts";
import { crc32, createZip, distinctNames, safeName } from "../src/zip.ts";

const bytesOf = (text: string) => new TextEncoder().encode(text);

/** Reads a ZIP from its end, as unpacking tools do. */
function unpack(zip: Uint8Array): { name: string; data: Uint8Array; utf8: boolean; modified: string }[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  const files = [];
  let at = view.getUint32(end + 16, true);
  for (let index = 0; index < view.getUint16(end + 10, true); index++) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
    const local = view.getUint32(at + 42, true);
    assert.equal(view.getUint32(local, true), 0x04034b50);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = zip.slice(start, start + size);
    assert.equal(view.getUint32(at + 16, true), crc32(data));
    const [time, day] = [view.getUint16(at + 12, true), view.getUint16(at + 14, true)];
    files.push({
      name, data, utf8: (view.getUint16(at + 8, true) & 0x0800) !== 0,
      modified: `${(day >> 9) + 1980}-${(day >> 5) & 15}-${day & 31} ${time >> 11}:${(time >> 5) & 63}`,
    });
    at += 46 + nameLength + view.getUint16(at + 30, true);
  }
  return files;
}

function sink() {
  const parts: Uint8Array[] = [];
  return { write: async (data: Uint8Array) => { parts.push(data.slice()); }, bytes: () => new Uint8Array(Buffer.concat(parts)) };
}

const photo = (id: string, content: string, more: Partial<Photo> = {}): Photo => ({
  id, name: `${id}.jpg`, url: "", size: bytesOf(content).length,
  digest: createHash("sha256").update(content).digest("hex"), media: async () => `https://photos.test/${id}`, ...more,
});

test("knows the usual checksum", () => {
  assert.equal(crc32(bytesOf("123456789")), 0xcbf43926);
});

test("cleans names so that nothing leaves the folder", () => {
  assert.equal(safeName("../../etc/passwd"), "_.._etc_passwd");
  assert.equal(safeName("C:\\Windows\\a.jpg"), "C__Windows_a.jpg");
  assert.equal(safeName(" .hidden. "), "hidden");
  assert.equal(safeName("..."), "photo");
  assert.equal(safeName("CON.jpg"), "_CON.jpg");
  assert.equal(safeName("a\u202egpj.exe"), "a_gpj.exe");
  assert.equal(safeName("Š\u030cuma Đorđe.jpg"), "Š\u030cuma Đorđe.jpg".normalize("NFC"));
  assert.ok(bytesOf(safeName(`${"љ".repeat(300)}.jpeg`)).length <= 200);
  assert.ok(safeName(`${"љ".repeat(300)}.jpeg`).endsWith("љ.jpeg"));
});

test("gives files with the same name distinct names", () => {
  assert.deepEqual(distinctNames(["a.jpg", "A.JPG", "b.jpg", "a.jpg", "a (2).jpg", "noend", "noend"]),
    ["a.jpg", "A (3).JPG", "b.jpg", "a (4).jpg", "a (2).jpg", "noend", "noend (2)"]);
});

test("packs unchanged originals with their names and times", async () => {
  const output = sink();
  const photos = [
    photo("one", "first", { name: "Đurđevdan.jpg", captured: "2024-05-06 09:30" }),
    photo("two", "second", { name: "Đurđevdan.jpg", captured: undefined, fileDate: new Date(2020, 1, 3, 4, 5).toISOString() }),
    { ...photo("three", "third"), media: undefined, file: new File(["third"], "three.jpg") },
  ];
  const packer = createPacker({
    names: zipNames(photos), write: output.write, signal: new AbortController().signal,
    get: async (address) => new Response(String(address).endsWith("one") ? "first" : "second"),
  });
  assert.deepEqual(await packer.add(photos), { failed: [], gone: [], message: "" });
  await packer.finish();
  const files = unpack(output.bytes()).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(files.map(({ name, data, utf8 }) => [name, new TextDecoder().decode(data), utf8]), [
    ["three.jpg", "third", true], ["Đurđevdan (2).jpg", "second", true], ["Đurđevdan.jpg", "first", true],
  ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  assert.equal(files.find(({ name }) => name === "Đurđevdan.jpg")!.modified, "2024-5-6 9:30");
  assert.equal(files.find(({ name }) => name === "Đurđevdan (2).jpg")!.modified, "2020-2-3 4:5");
});

test("renews links, skips deleted photos and keeps the ZIP open for a retry", async () => {
  const output = sink();
  const links: string[] = [];
  let broken = true;
  const progress: number[] = [];
  const photos = [
    photo("late", "late", { media: async (_, refresh) => { links.push(`late ${refresh}`); return `https://photos.test/late?${refresh}`; } }),
    photo("gone", "gone", { media: async () => { throw new GalleryApiError(404, "Photo not found."); } }),
    photo("damaged", "damaged"),
    photo("fine", "fine"),
  ];
  const packer = createPacker({
    names: zipNames(photos), write: output.write, signal: new AbortController().signal, pause: 0,
    onProgress: ({ bytes }) => progress.push(bytes),
    get: async (address) => {
      const url = new URL(String(address));
      if (url.search === "?false") return new Response("expired", { status: 403 });
      return new Response(broken && url.pathname === "/damaged" ? "DAMAGED" : url.pathname.slice(1));
    },
  });
  const first = await packer.add(photos);
  assert.deepEqual([first.failed.map(({ id }) => id), first.gone.map(({ id }) => id), first.message],
    [["damaged"], ["gone"], "The photo arrived incomplete."]);
  assert.deepEqual(links, ["late false", "late true"]);
  broken = false;
  assert.deepEqual((await packer.add(first.failed)).failed, []);
  await packer.finish();
  assert.equal(packer.photos, 3);
  assert.equal(progress.at(-1), "late".length + "damaged".length + "fine".length);
  assert.deepEqual(unpack(output.bytes()).map(({ name }) => name).sort(), ["damaged.jpg", "fine.jpg", "late.jpg"]);
});

test("gives up early without a connection, and stops when cancelled or when the disk is full", async () => {
  const photos = Array.from({ length: 30 }, (_, index) => photo(`p${index}`, "x"));
  const names = zipNames(photos);
  let requests = 0;
  const offline = createPacker({
    names, write: sink().write, signal: new AbortController().signal, pause: 0,
    get: async () => { requests++; throw new TypeError("Failed to fetch"); },
  });
  const result = await offline.add(photos);
  assert.deepEqual(result.failed.map(({ id }) => id), photos.map(({ id }) => id));
  assert.equal(result.message, "The connection was lost.");
  assert.ok(requests <= 15, String(requests));

  const cancel = new AbortController();
  let written = 0;
  const cancelled = createPacker({
    names, signal: cancel.signal, get: async () => new Response("x"),
    write: async () => { if (++written === 6) cancel.abort(); },
  });
  await assert.rejects(cancelled.add(photos), { name: "AbortError" });
  assert.ok(written <= 7, String(written));

  const full = createPacker({
    names, signal: new AbortController().signal, get: async () => new Response("x"),
    write: async () => { throw new Error("Disk full"); },
  });
  await assert.rejects(full.add(photos), (error) => error instanceof ZipWriteError && error.message === "Disk full");
});

test("splits large albums into parts", () => {
  const sized = (size?: number) => ({ id: "", name: "", url: "", size });
  assert.deepEqual(zipParts([sized(40), sized(60), sized(1), sized(200), sized(5)], 100).map((part) => part.map(({ size }) => size)),
    [[40, 60], [1], [200], [5]]);
  assert.deepEqual(zipParts([], 100), []);
  assert.equal(zipParts([sized(), sized()], 26 * 1024 * 1024).length, 2);
  assert.equal(zipName("Sea: day 1", "", 1, 1), "Sea_ day 1.zip");
  assert.equal(zipName("Sea", "12 photos", 2, 3), "Sea - 12 photos - part 2 of 3.zip");
});

test("uses ZIP64 records only for large ZIPs", () => {
  const entry = (name: string, size: number) => ({ name, size, crc: 0, modified: new Date(2024, 0, 1) });
  const small = createZip();
  small.add(entry("a", 3));
  assert.equal(small.end().length, 46 + 1 + 22);

  const large = createZip();
  const gigabytes = 3 * 1024 ** 3;
  assert.equal(large.add(entry("a", gigabytes)).length, 31);
  large.add(entry("b", gigabytes));
  large.add(entry("c", gigabytes));
  const end = large.end();
  const view = new DataView(end.buffer);
  const third = 47 * 2;
  assert.equal(view.getUint32(47 + 42, true), 31 + gigabytes);
  assert.equal(view.getUint16(third + 6, true), 45);
  assert.equal(view.getUint32(third + 42, true), 0xffffffff);
  assert.equal(view.getUint16(third + 47, true), 1);
  assert.equal(view.getBigUint64(third + 47 + 4, true), BigInt(2 * (31 + gigabytes)));
  const list = 47 * 3 + 12;
  assert.equal(view.getUint32(list, true), 0x06064b50);
  assert.equal(view.getBigUint64(list + 48, true), BigInt(3 * (31 + gigabytes)));
  assert.equal(view.getUint32(list + 56, true), 0x07064b50);
  assert.equal(view.getBigUint64(list + 64, true), BigInt(3 * (31 + gigabytes) + list));
  assert.equal(view.getUint32(list + 76, true), 0x06054b50);

  const many = createZip();
  for (let index = 0; index < 65_535; index++) many.add(entry("a", 0));
  const manyEnd = many.end();
  const last = new DataView(manyEnd.buffer, manyEnd.length - 22);
  assert.equal(last.getUint16(10, true), 0xffff);
  assert.equal(new DataView(manyEnd.buffer, manyEnd.length - 98).getBigUint64(32, true), 65_535n);
});
