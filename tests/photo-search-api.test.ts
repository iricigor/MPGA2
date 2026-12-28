import assert from "node:assert/strict";
import { createRequire } from "node:module";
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
