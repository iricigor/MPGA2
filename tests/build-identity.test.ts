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
  const production = buildIdentity({ ...deployed, GALLEB_BUILD_PULL_REQUEST: "7" }, "1.0.0", now);
  assert.deepEqual([production.environment, production.pullRequest], ["production", "7"]);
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
  assert.equal(workflow.split("GALLEB_BUILD_PULL_REQUEST:").length - 1, 2);
  assert.match(workflow, /GALLEB_BUILD_PULL_REQUEST: \$\{\{ github\.event\.pull_request\.number \}\}/);
  assert.match(workflow, /GALLEB_BUILD_PULL_REQUEST: \$\{\{ steps\.pull-request\.outputs\.number \}\}/);
});

type AssociatedPr = { number: number; merged_at: string | null; merge_commit_sha: string; base: { ref: string } };

async function productionPullRequest(prs: AssociatedPr[], failure?: Error): Promise<number | string> {
  const workflow = readFileSync(new URL("../.github/workflows/deploy-azure-static-web-app.yml", import.meta.url), "utf8");
  const step = workflow.slice(workflow.indexOf("- name: Identify production pull request"));
  const script = step.match(/          script: \|\r?\n((?:            .*\r?\n)+)/)?.[1];
  assert.ok(script, "Production must resolve its PR before building.");
  assert.ok(workflow.indexOf("- name: Identify production pull request") < workflow.indexOf("- name: Check existing API and build production site"));
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const route = () => {};
  let output: number | string | undefined;
  await new AsyncFunction("github", "context", "core", script)({
    rest: { repos: { listPullRequestsAssociatedWithCommit: route } },
    paginate: async (method: unknown, parameters: object) => {
      assert.equal(method, route);
      assert.deepEqual(parameters, {
        owner: "iricigor", repo: "MPGA2", commit_sha: deployed.GALLEB_BUILD_COMMIT, per_page: 100,
      });
      if (failure) throw failure;
      return prs;
    },
  }, {
    repo: { owner: "iricigor", repo: "MPGA2" }, sha: deployed.GALLEB_BUILD_COMMIT,
  }, {
    setOutput: (name: string, value: number | string) => {
      assert.equal(name, "number");
      output = value;
    },
  });
  assert.notEqual(output, undefined);
  return output!;
}

test("production uses only the merged main PR for the exact built commit", async () => {
  const merged = { number: 7, merged_at: now.toISOString(), merge_commit_sha: deployed.GALLEB_BUILD_COMMIT, base: { ref: "main" } };
  assert.equal(await productionPullRequest([
    { ...merged, number: 1, merged_at: null },
    { ...merged, number: 2, base: { ref: "release" } },
    { ...merged, number: 3, merge_commit_sha: "abcdef0123456789abcdef0123456789abcdef0123" },
    merged,
  ]), 7);
  assert.equal(await productionPullRequest([]), "");
  assert.equal(await productionPullRequest([{ ...merged, merged_at: null }]), "");
  await assert.rejects(productionPullRequest([merged, { ...merged, number: 8 }]), /More than one merged main PR/);
});

test("a failed production PR lookup does not silently build without provenance", async () => {
  await assert.rejects(productionPullRequest([], new Error("GitHub API unavailable")), /GitHub API unavailable/);
});
