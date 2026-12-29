import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { bytesPerFingerprint, messageFrom, packFingerprint, queuePhoto, registerPhotoSearch, scoreAt } = require("./photo-search");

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

test("photo search does nothing unless its setting is on", async () => {
  for (const value of ["", "false", "1", "TRUE"]) {
    assert.deepEqual(registered({ GALLERY_ENVIRONMENT: "development", GALLERY_PHOTO_SEARCH: value }), []);
  }
  await queuePhoto("album", "photo", {});
  assert.equal(loaded("/onnxruntime-node/") || loaded("/storage-queue/") || loaded("photo-search-measure"), false);
});

test("production never gets the measurement endpoint", () => {
  assert.deepEqual(registered({ GALLERY_ENVIRONMENT: "production", GALLERY_PHOTO_SEARCH: "true" }),
    [["photoSearch", "photo-search", "AzureWebJobsStorage"]]);
  assert.equal(loaded("/onnxruntime-node/") || loaded("photo-search-measure"), false);
});

test("the queue accepts only messages of its own form", () => {
  assert.deepEqual(messageFrom({ version: 1, albumId: "a-1", photoId: "b_2" }), { albumId: "a-1", photoId: "b_2" });
  for (const value of [undefined, "a", { version: 2, albumId: "a", photoId: "b" }, { version: 1, albumId: "a" },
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
