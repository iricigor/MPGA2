import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { azurite } from "./azurite.ts";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const {
  bytesPerFingerprint, fingerprintKey, fingerprintVersion, listFingerprints, messageFrom, packFingerprint, photoSearchQueue, registerPhotoSearch, saveFingerprint, scoreAt,
} = require("./photo-search");

const loaded = (name: string) => Object.keys(require.cache).some((file) => file.replaceAll("\\", "/").includes(name));

function registered(env: Record<string, string>) {
  const triggers: unknown[] = [];
  registerPhotoSearch({
    http: (name: string) => triggers.push(name),
    storageQueue: (name: string, { queueName, connection }: { queueName: string; connection: string }) =>
      triggers.push([name, queueName, connection]),
  }, env);
  return triggers;
}

test("photo search does nothing unless its setting is on", () => {
  for (const value of ["", "false", "1", "TRUE"]) {
    assert.deepEqual(registered({ GALLERY_ENVIRONMENT: "development", GALLERY_PHOTO_SEARCH: value }), []);
  }
  assert.equal(photoSearchQueue({}), undefined);
  assert.equal(loaded("/onnxruntime-node/") || loaded("/storage-queue/"), false);
});

test("with the setting on, only the queue is added and the model waits for its first use", () => {
  assert.deepEqual(registered({ GALLERY_PHOTO_SEARCH: "true" }), [["photoSearch", "photo-search", "AzureWebJobsStorage"]]);
  assert.equal(loaded("/onnxruntime-node/"), false);
});

test("fingerprints are listed per album, and only those of the current version", { timeout: 60_000 }, async (t) => {
  const { TableClient } = require("@azure/data-tables");
  const table = TableClient.fromConnectionString(await azurite(t, "table"), "Gallery", { allowInsecureConnection: true });
  await table.createTable();
  const axis = (at: number) => Float32Array.from({ length: 768 }, (_, index) => index === at ? 1 : 0);
  await saveFingerprint(table, "a", "one", axis(1));
  await saveFingerprint(table, "a", "one", axis(2));
  await saveFingerprint(table, "a", "two", axis(3));
  await saveFingerprint(table, "ab", "other", axis(4));
  await table.createEntity({ partitionKey: "gallery", rowKey: fingerprintKey("a", "old"), kind: "fingerprint", version: fingerprintVersion - 1, data: Buffer.alloc(1) });
  await table.createEntity({ partitionKey: "gallery", rowKey: fingerprintKey("a", "failed"), kind: "fingerprint-failed", version: fingerprintVersion });
  const found = [];
  for await (const { photoId, data } of listFingerprints(table, "a")) {
    assert.equal(data.length, bytesPerFingerprint);
    found.push([photoId, scoreAt(data, 0, axis(2))]);
  }
  assert.deepEqual(found, [["one", 1], ["two", 0]]);
});

test("the queue accepts only messages of its own form", () => {
  assert.deepEqual(messageFrom({ version: 1, albumId: "a-1", photoId: "b_2" }), { albumId: "a-1", photoId: "b_2" });
  assert.deepEqual(messageFrom({ version: 1, albumId: "a-1" }), { albumId: "a-1", photoId: undefined });
  for (const value of [undefined, "a", { version: 2, albumId: "a", photoId: "b" }, { version: 1, photoId: "b" },
    { version: 1, albumId: "a!b", photoId: "b" }, { version: 1, albumId: "a", photoId: "" }]) {
    assert.throws(() => messageFrom(value), /Unexpected/);
  }
});

test("a packed fingerprint keeps its score at any position", () => {
  const unit = (seed: number) => {
    const values = Float32Array.from({ length: 768 }, (_, index) => Math.sin(seed * (index + 1)));
    const length = Math.hypot(...values);
    return values.map((value) => value / length);
  };
  const [first, second, query] = [unit(1), unit(2.5), unit(1.01)];
  const data = Buffer.concat([packFingerprint(first), packFingerprint(second)]);
  assert.equal(data.length, 2 * bytesPerFingerprint);
  for (const [index, fingerprint] of [first, second].entries()) {
    const exact = fingerprint.reduce((sum, value, at) => sum + value * query[at], 0);
    assert.ok(Math.abs(scoreAt(data, index * bytesPerFingerprint, query) - exact) < 0.001);
  }
  assert.ok(Math.abs(scoreAt(packFingerprint(Float32Array.from({ length: 768 }, (_, index) => index ? 0 : -1)), 0,
    Float32Array.from({ length: 768 }, (_, index) => index ? 0 : 1)) + 1) < 0.001);
});

test("the reduced tokenizer joins parts by rank and knows bytes and special words", () => {
  const { packTokenizer, readTokenizer } = require("./photo-search-tokenizer");
  const parts = ["<pad>", "<eos>", "<0xC3>", "<0xA9>", "a", "b", "c", "\u2581", "bc", "ab", "\u2581a", "abc"];
  const numbersOf = readTokenizer(packTokenizer({
    model: {
      vocab: Object.fromEntries(parts.map((part, id) => [part, id])),
      merges: [["b", "c"], "a b", ["\u2581", "a"], ["a", "bc"]],
    },
    added_tokens: [{ content: "<pad>", id: 0 }, { content: "<eos>", id: 1 }],
  }));
  const names = (text: string) => numbersOf(text).map((id: number) => parts[id]);
  assert.deepEqual(names("ab"), ["ab", "<eos>"]);
  assert.deepEqual(names("abc"), ["abc", "<eos>"]);
  assert.deepEqual(names("c abc"), ["c", "\u2581a", "bc", "<eos>"]);
  assert.deepEqual(names("a\u00e9<pad>b"), ["a", "<0xC3>", "<0xA9>", "<pad>", "b", "<eos>"]);
});
test("a model file is copied to the disk in parts, checked and used again", async (t) => {
  const { model, modelFile } = require("./photo-search-model");
  const blobs = require("@azure/storage-blob");
  const data = randomBytes(20_000_001);
  let stored = data;
  let downloads = 0;
  t.mock.method(blobs.BlobServiceClient.prototype, "getContainerClient", () => ({
    getBlobClient: () => ({
      downloadToBuffer: async (start: number, count: number) => {
        downloads += 1;
        return stored.subarray(start, start + count);
      },
    }),
  }));
  const folder = await mkdtemp(path.join(os.tmpdir(), "galleb-model-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  t.mock.method(os, "tmpdir", () => folder);
  const file = { name: "part.onnx", size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  const env = {
    GALLERY_ENVIRONMENT: "development", GALLERY_STORAGE_ACCOUNT: "gallery", AzureWebJobsStorage__accountName: "host",
    GALLERY_IDENTITY_CLIENT_ID: "00000000-0000-0000-0000-000000000000",
  };

  stored = Buffer.from(data);
  stored[17_000_000] ^= 1;
  await assert.rejects(modelFile(file, env), /unexpected content/);
  assert.equal((await readdir(path.join(folder, model.name))).includes(file.name), false);

  stored = data;
  const place = await modelFile(file, env);
  assert.ok(data.equals(await readFile(place)));
  assert.equal(downloads, 6);
  assert.equal(await modelFile(file, env), place);
  assert.equal(downloads, 6);
});
