import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/deploy-azure-static-web-app.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("Static Web Apps artifact and comment actions use Node.js 24 releases", () => {
  assert.match(workflow, /uses: actions\/upload-artifact@v7\b/);
  assert.match(workflow, /uses: actions\/download-artifact@v8\b/);
  const commentActions = [...workflow.matchAll(/uses: actions\/github-script@(\S+)/g)];
  assert.equal(commentActions.length, 4);
  for (const action of commentActions) assert.equal(action[1], "v9");
  assert.doesNotMatch(workflow, /uses: actions\/(?:upload-artifact|download-artifact)@v4\b/);
});

test("both Azure uploads keep main branch selection without an undeclared input", () => {
  for (const name of ["Deploy PR preview", "Deploy production site"]) {
    const step = workflow.slice(workflow.indexOf(`      - name: ${name}\n`)).split(/\r?\n      - /)[0];
    assert.match(step, /uses: Azure\/static-web-apps-deploy@v1/);
    assert.match(step, /        env:\r?\n          INPUT_PRODUCTION_BRANCH: main\r?\n        with:/);
    assert.match(step, /          action: upload/);
    assert.match(step, /          app_location: \.swa-deploy/);
    assert.match(step, /          skip_app_build: true/);
  }
  assert.doesNotMatch(workflow, /^\s+production_branch:/m);
  assert.match(workflow, /github\.event_name == 'pull_request' &&\s+github\.event\.action != 'closed' &&\s+github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /!cancelled\(\) && github\.ref == 'refs\/heads\/main' &&\s+needs\.build-production\.result == 'success'/);
});

test("production artifacts still include the full site and download to the upload directory", () => {
  assert.match(workflow, /uses: actions\/upload-artifact@v7\r?\n        with:\r?\n          name: production-site\r?\n          path: dist\/\r?\n          include-hidden-files: true\r?\n          if-no-files-found: error\r?\n          overwrite: true\r?\n          retention-days: 7/);
  assert.match(workflow, /uses: actions\/download-artifact@v8\r?\n        with:\r?\n          name: production-site\r?\n          path: \.swa-deploy/);
});
