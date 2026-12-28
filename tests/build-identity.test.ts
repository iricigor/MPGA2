import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildIdentity } from "../src/build-identity.ts";

const now = new Date("2026-12-28T10:00:00Z");
const deployed = {
  GALLEB_BUILD_ENVIRONMENT: "production",
  GALLEB_BUILD_COMMIT: "0123456789abcdef0123456789abcdef01234567",
  GALLEB_BUILD_RUN: "42",
  GALLEB_BUILD_RUN_URL: "https://github.com/iricigor/MPGA2/actions/runs/123",
};

test("a deployed build carries its own commit and run, and nothing else from the environment", () => {
  const identity = buildIdentity({ ...deployed, SECRET_TOKEN: "hidden" }, "1.0.0", now);
  assert.deepEqual(identity, {
    version: "1.0.0", environment: "production", builtAt: "2026-12-28T10:00:00.000Z",
    commit: deployed.GALLEB_BUILD_COMMIT, run: "42", runUrl: deployed.GALLEB_BUILD_RUN_URL,
  });
  const preview = buildIdentity({ ...deployed, GALLEB_BUILD_ENVIRONMENT: "preview", GALLEB_BUILD_PULL_REQUEST: "7" }, "1.0.0", now);
  assert.deepEqual([preview.environment, preview.pullRequest], ["preview", "7"]);
});

test("a local build says so, even with parts of a deployment identity", () => {
  assert.deepEqual(buildIdentity({ ...deployed, GALLEB_BUILD_ENVIRONMENT: undefined }, "1.0.0", now),
    { version: "1.0.0", environment: "development", builtAt: now.toISOString() });
});

test("a deployment that cannot be traced is not built", () => {
  for (const change of [
    { GALLEB_BUILD_ENVIRONMENT: "staging" }, { GALLEB_BUILD_COMMIT: "main" }, { GALLEB_BUILD_RUN: "" },
    { GALLEB_BUILD_RUN_URL: "https://example.com/actions/runs/1" },
  ]) assert.throws(() => buildIdentity({ ...deployed, ...change }, "1.0.0", now), Error, JSON.stringify(change));
});

test("the deployment workflow identifies both the preview and the production build", () => {
  const workflow = readFileSync(new URL("../.github/workflows/deploy-azure-static-web-app.yml", import.meta.url), "utf8");
  for (const name of Object.keys(deployed)) assert.equal(workflow.split(`${name}:`).length - 1, 2, name);
});
