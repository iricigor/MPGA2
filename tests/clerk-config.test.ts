import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { validateClerkPublishableKey } from "../src/clerk-config.ts";

const testKey = `pk_test_${btoa("example.clerk.accounts.dev$")}`;
const liveKey = `pk_live_${btoa("clerk.example.com$")}`;

test("selects development by default independently of Vite build mode", () => {
  assert.equal(validateClerkPublishableKey(testKey, undefined), testKey);
  assert.equal(validateClerkPublishableKey(testKey, "development"), testKey);
  assert.throws(() => validateClerkPublishableKey(liveKey, undefined), /pk_test_/);
});

test("requires the matching key class for each explicit environment", () => {
  assert.equal(validateClerkPublishableKey(liveKey, "production"), liveKey);
  assert.throws(
    () => validateClerkPublishableKey(testKey, "production"),
    /pk_live_/,
  );
  assert.throws(
    () => validateClerkPublishableKey(liveKey, "development"),
    /pk_test_/,
  );
  assert.throws(
    () => validateClerkPublishableKey(testKey, "preview"),
    /VITE_CLERK_ENVIRONMENT/,
  );
  assert.throws(
    () => validateClerkPublishableKey(testKey, ""),
    /VITE_CLERK_ENVIRONMENT/,
  );
});

test("rejects missing keys and malformed encoded hostnames without echoing keys", () => {
  for (const environment of ["development", "production"]) {
    const prefix = environment === "production" ? "pk_live_" : "pk_test_";
    for (const value of [undefined, ""]) {
      assert.throws(
        () => validateClerkPublishableKey(value, environment),
        /is missing/,
      );
    }
    for (const payload of [
      "", "***", "a", btoa("example.com"), btoa("https://example.com$"),
      btoa("example..com$"), btoa("-example.com$"), btoa("example.com/$"),
      btoa("localhost$"), btoa(`${"a".repeat(64)}.com$`),
    ]) {
      const key = prefix + payload;
      assert.throws(
        () => validateClerkPublishableKey(key, environment),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes("is malformed") &&
          !error.message.includes(key),
      );
    }
  }
});

test("Vite rejects invalid deployment configuration before emitting a bundle", () => {
  for (const [environment, key, expected] of [
    ["development", testKey, "VITE_GALLERY_API_ORIGIN"],
    ["production", liveKey, "VITE_GALLERY_API_ORIGIN"],
    ["production", "", "is missing"],
    ["development", "", "is missing"],
    ["production", testKey, "pk_live_"],
    ["development", liveKey, "pk_test_"],
    ["production", "pk_live_invalid", "is malformed"],
    ["development", "pk_test_invalid", "is malformed"],
    ["invalid", testKey, "VITE_CLERK_ENVIRONMENT"],
  ]) {
    const result = spawnSync(
      process.execPath,
      ["node_modules/vite/bin/vite.js", "build"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          VITE_CLERK_ENVIRONMENT: environment,
          VITE_CLERK_PUBLISHABLE_KEY: key,
          VITE_GALLERY_API_ORIGIN: "",
        },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(result.stderr.includes(expected), result.stderr);
    assert.ok(!result.stdout.includes("built in"), result.stdout);
    if (key) {
      assert.ok(!result.stderr.includes(key), result.stderr);
    }
  }
});
