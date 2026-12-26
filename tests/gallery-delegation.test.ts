import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';

test('Gallery RBAC delegation is checked and repaired safely using mocked Azure', (t) => {
  const result = spawnSync('pwsh', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File',
    fileURLToPath(new URL('./gallery-delegation.tests.ps1', import.meta.url)),
  ], { encoding: 'utf8', timeout: 60_000 });
  if (result.error && 'code' in result.error && result.error.code === 'ENOENT') {
    t.skip('PowerShell 7 is required for the offline RBAC delegation checks.');
    return;
  }
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
