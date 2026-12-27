import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const release = readFileSync(new URL("../.github/workflows/android-release.yml", import.meta.url), "utf8");
const development = readFileSync(new URL("../.github/workflows/android-development.yml", import.meta.url), "utf8");
const publication = readFileSync(new URL("../.github/workflows/android-publish.yml", import.meta.url), "utf8");

function guard(workflow: string, step?: string): string {
  const source = step ? workflow.slice(workflow.indexOf(`- name: ${step}`)) : workflow;
  const script = source.match(/        run: \|\r?\n((?:          .*\r?\n)+)/)?.[1];
  assert.ok(script, "The workflow job must contain an explicit script.");
  return script.replace(/^          /gm, "");
}

test("both APK workflows override the retired Android tools package default", () => {
  for (const workflow of [development, release]) {
    assert.match(workflow, /- uses: android-actions\/setup-android@v4\r?\n        with:\r?\n          packages: platform-tools\r?\n/);
    assert.match(workflow, /run: sdkmanager "platforms;android-37\.2" "build-tools;36\.0\.0"/);
  }
});

test("production APK automation accepts only main pushes and manual runs", () => {
  const mock = `gh() { printf '%s' '0.1.0'; }\n`;
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/tags/v1.0.0", "refs/pull/1/merge"]) {
    for (const event of ["push", "workflow_dispatch", "pull_request", "workflow_run"]) {
      const result = spawnSync("bash", ["-c", mock + guard(release)], {
        encoding: "utf8",
        env: {
          ...process.env, GITHUB_REF: ref, GITHUB_EVENT_NAME: event, GITHUB_RUN_NUMBER: "2",
          GH_REPO: "iricigor/MPGA2", GITHUB_OUTPUT: "/dev/null",
        },
      });
      assert.ifError(result.error);
      assert.equal(result.status, ref === "refs/heads/main" && ["push", "workflow_dispatch"].includes(event) ? 0 : 1,
        result.stdout + result.stderr);
    }
  }
});

test("production signing stays main-only and automatic for Android-related changes", () => {
  assert.match(release, /on:\r?\n  push:\r?\n    branches: \[main\]\r?\n    paths:\r?\n      - android\/\*\*/);
  for (const path of [".github/workflows/android-release.yml", ".github/workflows/android-publish.yml",
    "tests/android-workflows.test.ts", "scripts/prepare-android-update.mjs", "tests/android-update.test.ts"]) {
    assert.ok(release.includes(`      - ${path}\n`) || release.includes(`      - ${path}\r\n`));
  }
  assert.match(release, /  workflow_dispatch:/);
  assert.match(release, /concurrency:\r?\n  group: android-production-release\r?\n  cancel-in-progress: false/);
  assert.doesNotMatch(release, /pull_request:|pull_request_target:|workflow_run:|id-token:|inputs\./);
  assert.doesNotMatch(release.slice(0, release.indexOf("  publish-release:")), /contents: write|gh release/);
  assert.match(release, /signed-apk:\r?\n    needs: prepare-release\r?\n    if: github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\)/);
  assert.match(release, /environment: android-release/);
  const build = release.slice(release.indexOf("- name: Build unsigned"), release.indexOf("- name: Sign APK"));
  assert.doesNotMatch(build, /secrets\./);
  assert.match(build, /vars\.CLERK_PRODUCTION_PUBLISHABLE_KEY/);
  assert.match(build, /vars\.GALLEB_RELEASE_API_ORIGIN/);
  assert.match(build, /GALLEB_RELEASE_VERSION_CODE: \$\{\{ needs\.prepare-release\.outputs\.version_code \}\}/);
  assert.match(build, /GALLEB_RELEASE_VERSION_NAME: \$\{\{ needs\.prepare-release\.outputs\.version_name \}\}/);
  assert.match(build, /:app:assembleRelease :app:testDebugUnitTest :app:lintRelease/);
  assert.match(build, /--no-configuration-cache/);
  assert.match(release, /apksigner" verify/);
  assert.match(release, /if: always\(\)/);
  assert.match(release, /if-no-files-found: error/);
});

test("version allocation stays increasing and rejects retries, superseded runs and API failures", () => {
  const mock = `gh() { printf '%s' "$EXISTING_VERSIONS"; return "$API_STATUS"; }\n`;
  for (const [run, existing, apiStatus, expected] of [
    ["2", "0.1.0", "0", "version_code=3\nversion_name=0.1.1"],
    ["12", "0.1.0\n0.1.9", "0", "version_code=13\nversion_name=0.1.11"],
    ["2147483646", "0.1.0", "0", "version_code=2147483647\nversion_name=0.1.2147483645"],
    ["2", "0.1.1", "0", ""], ["2", "0.1.10", "0", ""], ["2", "0.2.0", "0", ""],
    ["3", "0.1.0\n0.1.1 3", "0", "version_code=4\nversion_name=0.1.2"],
    ["3", "0.1.0 9", "0", ""], ["3", "0.1.2 4", "0", ""],
    ["3", "0.1.0 999999999999999999999", "0", ""],
    ["2", "0.1.0", "1", ""], ["0", "", "0", ""], ["2147483647", "", "0", ""],
    ["999999999999", "", "0", ""], ["2; echo unsafe", "", "0", ""], ["", "", "0", ""],
  ]) {
    const result = spawnSync("bash", ["-c", mock + guard(release)], {
      encoding: "utf8",
      env: {
        ...process.env, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "push",
        GITHUB_RUN_NUMBER: run, GITHUB_OUTPUT: "/dev/null", GH_REPO: "iricigor/MPGA2",
        EXISTING_VERSIONS: existing, API_STATUS: apiStatus,
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected ? 0 : 1, `${run}, ${existing}: ${result.stdout}${result.stderr}`);
    if (expected) assert.equal(result.stdout.trim().replaceAll("\r\n", "\n"), expected);
  }
});

test("stable publication uses this run's signed APK and happens only after successful upload", () => {
  const job = release.slice(release.indexOf("  publish-release:"));
  assert.match(job, /needs: \[prepare-release, signed-apk\]/);
  assert.match(job, /if: github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\)/);
  assert.match(job, /permissions:\r?\n      contents: write\r?\n      actions: read/);
  assert.match(job, /uses: actions\/download-artifact@v8\r?\n        with:\r?\n          name: galleb-signed-apk\r?\n          path: release/);
  assert.match(job, /node scripts\/prepare-android-update\.mjs release\/galleb-release\.apk release\/badging\.txt release\/galleb-update\.json/);
  assert.match(job, /apksigner" verify release\/galleb-release\.apk/);
  assert.match(job, /test "\$\(jq -er '\.versionCode' release\/galleb-update\.json\)" == "\$VERSION_CODE"/);
  assert.doesNotMatch(job, /secrets\.|run-id:|repository:|--clobber/);

  const script = guard(job, "Publish GitHub Release with signed APK");
  const mock = `gh() {
    if [[ "$1" == "api" ]]; then
      printf '%s' "$EXISTING_REF"
      return "$API_STATUS"
    fi
    printf '%s\\n' "$@"
    if [[ "$1" == "release" && "$2" == "create" ]]; then
      return "$CREATE_STATUS"
    fi
    return 0
  }\n`;
  for (const [existingRef, apiStatus, createStatus] of [
    ["", "0", "0"], ["refs/tags/android-v0.1.0-2", "0", "0"], ["", "1", "0"], ["", "0", "1"],
  ]) {
    const result = spawnSync("bash", ["-c", mock + script], {
      encoding: "utf8",
      env: {
        ...process.env, GH_REPO: "iricigor/MPGA2", GITHUB_SHA: "a".repeat(40),
        VERSION_CODE: "2", VERSION_NAME: "0.1.0", EXISTING_REF: existingRef, API_STATUS: apiStatus, CREATE_STATUS: createStatus,
      },
    });
    assert.ifError(result.error);
    const success = existingRef === "" && apiStatus === "0" && createStatus === "0";
    assert.equal(result.status, success ? 0 : 1, result.stdout + result.stderr);
    if (success) {
      const args = result.stdout.trim().split(/\r?\n/);
      assert.deepEqual(args.slice(0, 5), ["release", "create", "android-v0.1.0-2", "release/galleb-release.apk", "release/galleb-update.json"]);
      assert.equal(args[args.indexOf("--target") + 1], "a".repeat(40));
      assert.ok(args.includes("--draft"));
      assert.ok(args.includes("--latest=false"));
      assert.deepEqual(args.slice(args.indexOf("edit") - 1), [
        "release", "edit", "android-v0.1.0-2", "--repo", "iricigor/MPGA2", "--draft=false", "--latest",
      ]);
    } else {
      assert.doesNotMatch(result.stdout, /^edit$/m);
      if (createStatus === "0") assert.doesNotMatch(result.stdout, /^create$/m);
    }
  }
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
  assert.match(publication, /group: android-production-release/);
  assert.match(publication, /\(\.event == "workflow_dispatch" or \.event == "push"\)/);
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
