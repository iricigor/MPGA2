import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const release = readFileSync(new URL("../.github/workflows/android-release.yml", import.meta.url), "utf8");
const development = readFileSync(new URL("../.github/workflows/android-development.yml", import.meta.url), "utf8");
const publication = readFileSync(new URL("../.github/workflows/android-publish.yml", import.meta.url), "utf8");

function guard(workflow: string): string {
  const script = workflow.match(/        run: \|\r?\n((?:          .*\r?\n)+)/)?.[1];
  assert.ok(script, "Manual dispatch must have an explicit validation script before checkout.");
  return script.replace(/^          /gm, "");
}

test("both APK workflows override the retired Android tools package default", () => {
  for (const workflow of [development, release]) {
    assert.match(workflow, /- uses: android-actions\/setup-android@v4\r?\n        with:\r?\n          packages: platform-tools\r?\n/);
    assert.match(workflow, /run: sdkmanager "platforms;android-37\.2" "build-tools;36\.0\.0"/);
  }
});

test("production APK dispatch requires main and Native API approval, not completed phone tests", () => {
  assert.match(release, /description: Maintainer explicitly approved live production Native API enablement/);
  assert.doesNotMatch(release, /release\/device gates/);
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/tags/v1.0.0", "refs/pull/1/merge"]) {
    for (const approved of ["true", "false", ""]) {
      const result = spawnSync("bash", ["-c", guard(release)], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_REF: ref, PRODUCTION_APPROVED: approved },
      });
      assert.ifError(result.error);
      assert.equal(result.status, ref === "refs/heads/main" && approved === "true" ? 0 : 1,
        result.stdout + result.stderr);
    }
  }
});

test("production signing stays behind the validated manual main-only protected job", () => {
  assert.match(release, /on:\r?\n  workflow_dispatch:/);
  assert.doesNotMatch(release, /pull_request|push:|id-token:|contents: write|gh release/);
  assert.match(release, /signed-apk:\r?\n    needs: validate-dispatch\r?\n    if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && inputs\.production_approved/);
  assert.match(release, /environment: android-release/);
  const build = release.slice(release.indexOf("- name: Build unsigned"), release.indexOf("- name: Sign APK"));
  assert.doesNotMatch(build, /secrets\./);
  assert.match(build, /vars\.CLERK_PRODUCTION_PUBLISHABLE_KEY/);
  assert.match(build, /vars\.GALLEB_RELEASE_API_ORIGIN/);
  assert.match(release, /apksigner" verify/);
  assert.match(release, /if: always\(\)/);
  assert.match(release, /if-no-files-found: error/);
});

test("development artifact requires main without any production approval or signing secrets", () => {
  assert.match(development, /on:\r?\n  workflow_dispatch:/);
  assert.match(development, /if: github\.event_name == 'workflow_dispatch'/);
  assert.doesNotMatch(development, /secrets\.|environment:|PRODUCTION|production_approved|enableProductionRelease|pull_request|push:|gh release/);
  assert.match(development, /vars\.CLERK_DEVELOPMENT_PUBLISHABLE_KEY/);
  assert.match(development, /vars\.GALLERY_DEVELOPMENT_API_ORIGIN/);
  assert.match(development, /-PrequireDevelopmentSettings=true :app:assembleDebug :app:testDebugUnitTest :app:lintDebug/);
  assert.match(development, /path: android\/app\/build\/outputs\/apk\/debug\/app-debug\.apk/);
  assert.match(development, /if-no-files-found: error/);
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/tags/v1.0.0", "refs/pull/1/merge"]) {
    const result = spawnSync("bash", ["-c", guard(development)], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_REF: ref },
    });
    assert.ifError(result.error);
    assert.equal(result.status, ref === "refs/heads/main" ? 0 : 1, result.stdout + result.stderr);
  }
});

test("publishing updates requires separate main-only approval and a numeric signed run ID", () => {
  for (const [ref, approved, run] of [
    ["refs/heads/main", "true", "1234"],
    ["refs/heads/feature", "true", "1234"],
    ["refs/tags/v1", "true", "1234"],
    ["refs/heads/main", "false", "1234"],
    ["refs/heads/main", "true", ""],
    ["refs/heads/main", "true", "123; echo unsafe"],
  ]) {
    const result = spawnSync("bash", ["-c", guard(publication)], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_REF: ref, APPROVED: approved, RUN_ID: run },
    });
    assert.ifError(result.error);
    assert.equal(result.status, ref === "refs/heads/main" && approved === "true" && run === "1234" ? 0 : 1,
      result.stdout + result.stderr);
  }
});

test("publication uses a protected signed artifact and stages both assets before going live", () => {
  assert.match(publication, /publish:\r?\n    needs: validate-dispatch\r?\n    runs-on: ubuntu-latest\r?\n    environment: android-release/);
  assert.match(publication, /\.path == "\.github\/workflows\/android-release\.yml"/);
  assert.match(publication, /\.head_branch == "main"/);
  assert.match(publication, /\.head_repository.full_name == \$repo/);
  assert.match(publication, /\.conclusion == "success"/);
  assert.match(publication, /--name galleb-signed-apk/);
  assert.match(publication, /apksigner" verify/);
  assert.match(publication, /code <= previous/);
  assert.match(publication, /gh api --paginate --slurp .* \| jq 'add'/);
  assert.doesNotMatch(publication, /--slurp.*--jq/);
  assert.match(publication, /gh release create "\$tag" .*galleb-release\.apk" "\$metadata"/);
  assert.ok(publication.indexOf("--draft --title") < publication.indexOf('gh release edit "$tag" --draft=false --latest'));
  assert.doesNotMatch(publication, /secrets\.|pull_request:|push:|sign --ks/);
});
